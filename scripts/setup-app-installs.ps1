<#
  Sets up one-click installs for Aura's App store (no Company Portal needed).

  Run from the Aura folder in Windows PowerShell, as an Intune + Entra admin:
      powershell -ExecutionPolicy Bypass -File scripts\setup-app-installs.ps1
  Safe to run again (for example after adding new apps): existing groups and
  assignments are reused, nothing is duplicated.

  For every Windows app that is "Available" in Intune (what Aura's App store shows):
    1. Creates a security group "AURA-Install-<app name>" (if it doesn't exist).
    2. Adds a Required assignment of the app to that group, KEEPING the app's existing
       assignments (Intune's assign call replaces the list, so they are sent back too).
  Then:
    3. Gives Aura's app registration the Graph application permissions it needs to put
       a device into those groups (GroupMember.ReadWrite.All, Device.Read.All), with
       admin consent.
    4. Writes INTUNE_INSTALL_GROUPS=<app id>=<group id>;... into .env.
  Restart Aura afterwards (Ctrl+C in the "npm run dev" window, then npm run dev).

  How an install then works: Install in Aura -> Aura adds the user's device to the app's
  group -> asks the device to sync -> Intune installs the app (usually a few minutes).
#>
param(
  [string]$GroupPrefix = 'AURA-Install-',
  [string]$UninstallPrefix = 'AURA-Uninstall-'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $root '.env'
function Step($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }

# ---- .env: tenant + Aura's app id -----------------------------------------------------------
if (-not (Test-Path $envFile)) { throw "No .env in $root" }
$envLines = Get-Content $envFile
function EnvVal($k) { $l = $envLines | Where-Object { $_ -match "^\s*$k\s*=" } | Select-Object -First 1; if ($l) { ($l -split '=', 2)[1].Trim().Trim('"') } }
$tenant = EnvVal 'ENTRA_TENANT_ID'
$clientId = EnvVal 'ENTRA_CLIENT_ID'
if (-not $tenant -or -not $clientId) { throw '.env needs ENTRA_TENANT_ID and ENTRA_CLIENT_ID.' }

# ---- Graph sign-in ---------------------------------------------------------------------------
if (-not (Get-Module -ListAvailable Microsoft.Graph.Authentication)) {
  Step 'Installing the Microsoft Graph PowerShell sign-in module (one time)'
  Install-Module Microsoft.Graph.Authentication -Scope CurrentUser -Force -AllowClobber
}
Import-Module Microsoft.Graph.Authentication
Step 'Signing in (a browser window opens - use an admin account)'
Connect-MgGraph -TenantId $tenant -NoWelcome -Scopes @(
  'DeviceManagementApps.ReadWrite.All',
  'Group.ReadWrite.All',
  'Application.ReadWrite.All',
  'AppRoleAssignment.ReadWrite.All'
)
Write-Host "  Signed in as $((Get-MgContext).Account)"

$GraphBase = 'https://graph.microsoft.com'   # not $G: PowerShell names are case-insensitive and $g is the group below
function Graph($Method, $Uri, $Body) {
  if ($Body) { return Invoke-MgGraphRequest -Method $Method -Uri $Uri -Body ($Body | ConvertTo-Json -Depth 12) -ContentType 'application/json' }
  Invoke-MgGraphRequest -Method $Method -Uri $Uri
}
function All($Uri) { $out = @(); while ($Uri) { $p = Graph GET $Uri; $out += $p.value; $Uri = $p.'@odata.nextLink' }; $out }
function Esc([string]$s) { $s.Replace("'", "''") }

# ---- 1-2. Install group + Required assignment per app ----------------------------------------
Step 'Finding apps that are Available in Intune'
$winTypes = 'win32LobApp', 'winGetApp', 'windowsMicrosoftEdgeApp', 'officeSuiteApp', 'windowsUniversalAppX', 'windowsMobileMSI', 'microsoftStoreForBusinessApp'
$apps = All "$GraphBase/beta/deviceAppManagement/mobileApps?`$filter=isAssigned eq true&`$expand=assignments"
$apps = $apps | Where-Object { $t = $_.'@odata.type'; $winTypes | Where-Object { $t -like "*$_" } } |
  Where-Object { @($_.assignments) | Where-Object { $_.intent -eq 'available' } }
Write-Host "  $(@($apps).Count) app(s) found."

$pairs = [ordered]@{}
$unPairs = [ordered]@{}
$summary = @()
foreach ($a in $apps) {
  $name = $a.displayName
  Write-Host "`n  $name" -ForegroundColor White
  # Group names keep letters, digits, spaces, dots and dashes only (":", "&", "," etc. are dropped),
  # e.g. "Microsoft To Do: Lists, Tasks & Reminders" -> "AURA-Install-Microsoft To Do Lists Tasks Reminders".
  $safe = (($name -replace '[^A-Za-z0-9 .\-]', ' ') -replace '\s+', ' ').Trim()
  $results = @()
  # Two groups per app: install (Required assignment) and uninstall (Uninstall assignment).
  foreach ($kind in @(
      @{ Prefix = $GroupPrefix;   Intent = 'required';  Pairs = $pairs;   Desc = "Aura one-click install: devices in this group get '$name' installed (Required assignment)." },
      @{ Prefix = $UninstallPrefix; Intent = 'uninstall'; Pairs = $unPairs; Desc = "Aura uninstall: devices in this group get '$name' removed (Uninstall assignment)." })) {
    $gName = ($kind.Prefix + $safe)
    if ($gName.Length -gt 120) { $gName = $gName.Substring(0, 120).Trim() }
    $filter = [uri]::EscapeDataString("displayName eq '$(Esc $gName)'")

    # Group (security, assigned membership; devices are added by Aura).
    $g = (Graph GET "$GraphBase/v1.0/groups?`$filter=$filter&`$select=id,displayName").value | Select-Object -First 1
    if (-not $g) {
      $nick = (($kind.Prefix + $name) -replace '[^A-Za-z0-9]', '')
      if ($nick.Length -gt 50) { $nick = $nick.Substring(0, 50) }
      $nick = "$nick$(Get-Random -Maximum 9999)"
      $g = Graph POST "$GraphBase/v1.0/groups" @{ displayName = $gName; description = $kind.Desc; mailEnabled = $false; mailNickname = $nick; securityEnabled = $true }
      Write-Host "    Created group $gName"
      Start-Sleep -Seconds 3
    } else { Write-Host "    Group exists: $gName" }

    # Assignment to that group, keeping every existing assignment (assign replaces the list).
    $current = @(All "$GraphBase/beta/deviceAppManagement/mobileApps/$($a.id)/assignments")
    $has = $current | Where-Object { $_.intent -eq $kind.Intent -and $_.target.groupId -eq $g.id }
    if ($has) {
      Write-Host "    $($kind.Intent) assignment already in place."
      $res = 'Ready (already set up)'
    } else {
      $list = @()
      foreach ($c in $current) {
        $x = @{ '@odata.type' = '#microsoft.graph.mobileAppAssignment'; intent = $c.intent; target = $c.target }
        if ($c.settings) { $x.settings = $c.settings }
        $list += $x
      }
      $new = @{
        '@odata.type' = '#microsoft.graph.mobileAppAssignment'
        intent        = $kind.Intent
        target        = @{ '@odata.type' = '#microsoft.graph.groupAssignmentTarget'; groupId = $g.id }
      }
      if ($a.'@odata.type' -like '*winGetApp') { $new.settings = @{ '@odata.type' = '#microsoft.graph.winGetAppAssignmentSettings'; notifications = 'showAll' } }
      elseif ($a.'@odata.type' -like '*win32LobApp') { $new.settings = @{ '@odata.type' = '#microsoft.graph.win32LobAppAssignmentSettings'; notifications = 'showAll' } }
      $list += $new
      try {
        Graph POST "$GraphBase/beta/deviceAppManagement/mobileApps/$($a.id)/assign" @{ mobileAppAssignments = $list } | Out-Null
        Write-Host "    Added $($kind.Intent) assignment (existing assignments kept)." -ForegroundColor Green
        $res = 'Ready'
      } catch {
        Write-Host "    Couldn't add the $($kind.Intent) assignment: $($_.Exception.Message)" -ForegroundColor Yellow
        $res = 'Assignment failed'
      }
    }
    if ($res -ne 'Assignment failed') { $kind.Pairs[$a.id] = $g.id }
    $results += $res
  }
  $summary += [pscustomobject]@{ App = $name; Install = $results[0]; Uninstall = $results[1] }
}

# ---- 3. Graph application permissions for Aura ---------------------------------------------
Step "Granting Aura's app registration the permissions it needs"
$need = 'GroupMember.ReadWrite.All', 'Device.Read.All'
$graphSp = (Graph GET "$GraphBase/v1.0/servicePrincipals?`$filter=appId eq '00000003-0000-0000-c000-000000000000'&`$select=id,appRoles").value[0]
$auraSp = (Graph GET "$GraphBase/v1.0/servicePrincipals?`$filter=appId eq '$clientId'&`$select=id,displayName").value[0]
$auraApp = (Graph GET "$GraphBase/v1.0/applications?`$filter=appId eq '$clientId'&`$select=id,requiredResourceAccess").value[0]
if (-not $auraSp -or -not $auraApp) { throw "Aura's app registration ($clientId) wasn't found." }
$granted = @(All "$GraphBase/v1.0/servicePrincipals/$($auraSp.id)/appRoleAssignments") | ForEach-Object { $_.appRoleId }

$rra = @($auraApp.requiredResourceAccess)
$graphRra = $rra | Where-Object { $_.resourceAppId -eq '00000003-0000-0000-c000-000000000000' } | Select-Object -First 1
$changedRra = $false
foreach ($perm in $need) {
  $role = $graphSp.appRoles | Where-Object { $_.value -eq $perm -and $_.allowedMemberTypes -contains 'Application' } | Select-Object -First 1
  if (-not $role) { Write-Host "  $perm not found in Microsoft Graph - skipped" -ForegroundColor Yellow; continue }
  # Listed on the app registration (so it shows under API permissions)...
  if (-not $graphRra) { $graphRra = @{ resourceAppId = '00000003-0000-0000-c000-000000000000'; resourceAccess = @() }; $rra += $graphRra }
  if (-not (@($graphRra.resourceAccess) | Where-Object { $_.id -eq $role.id })) {
    $graphRra.resourceAccess = @($graphRra.resourceAccess) + @{ id = $role.id; type = 'Role' }
    $changedRra = $true
  }
  # ...and consented (app role assigned to Aura's service principal).
  if ($granted -contains $role.id) { Write-Host "  $perm - already granted" }
  else {
    Graph POST "$GraphBase/v1.0/servicePrincipals/$($auraSp.id)/appRoleAssignments" @{ principalId = $auraSp.id; resourceId = $graphSp.id; appRoleId = $role.id } | Out-Null
    Write-Host "  $perm - granted (admin consent)" -ForegroundColor Green
  }
}
if ($changedRra) {
  $rraOut = foreach ($r in $rra) { @{ resourceAppId = $r.resourceAppId; resourceAccess = @($r.resourceAccess | ForEach-Object { @{ id = $_.id; type = $_.type } }) } }
  Graph PATCH "$GraphBase/v1.0/applications/$($auraApp.id)" @{ requiredResourceAccess = @($rraOut) } | Out-Null
}

# ---- 4. .env --------------------------------------------------------------------------------
Step 'Writing INTUNE_INSTALL_GROUPS and INTUNE_UNINSTALL_GROUPS to .env'
$values = @{
  'INTUNE_INSTALL_GROUPS'   = ($pairs.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join ';'
  'INTUNE_UNINSTALL_GROUPS' = ($unPairs.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join ';'
}
$lines = [System.Collections.Generic.List[string]]::new()
$done = @{}
foreach ($l in $envLines) {
  $k = ($values.Keys | Where-Object { $l -match "^\s*$_\s*=" } | Select-Object -First 1)
  if ($k) { $lines.Add("$k=$($values[$k])"); $done[$k] = $true } else { $lines.Add($l) }
}
foreach ($k in $values.Keys) { if (-not $done[$k]) { $lines.Add("$k=$($values[$k])") } }
[System.IO.File]::WriteAllText($envFile, ($lines -join "`r`n") + "`r`n")   # UTF-8 without BOM
Write-Host "  $($pairs.Count) app(s) set up for one-click install, $($unPairs.Count) for uninstall."

Write-Host "`nSummary" -ForegroundColor Green
$summary | Format-Table -AutoSize
Write-Host 'Now restart Aura: Ctrl+C in the "npm run dev" window, then run npm run dev again.' -ForegroundColor Yellow
Write-Host '(If you publish through Dev Tunnels, the tunnel window can stay open.)'
try { Disconnect-MgGraph -ErrorAction SilentlyContinue | Out-Null } catch {}
