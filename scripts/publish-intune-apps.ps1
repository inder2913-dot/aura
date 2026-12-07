<#
  Publishes a starter set of Microsoft Store apps to Intune and makes them
  "Available" to all users, so they show up in the Aura App store.

  Run from the hexaware-aura folder:
      powershell -ExecutionPolicy Bypass -File scripts\publish-intune-apps.ps1

  Sign in as an Intune Administrator (or Global Administrator) when the
  browser opens. Each app ID is checked against the Microsoft Store first;
  any that are not found are skipped. Apps already in Intune are left unchanged.
#>
param(
  # Microsoft Store (new) app IDs. Add or remove as you like.
  # Google Chrome and 7-Zip itself are not in the Microsoft Store (they need Win32 packaging).
  [string[]]$StoreIds = @(
    '9WZDNCRFJ3PZ',   # Company Portal (needed for Aura's "Install" hand-off)
    'XPDP273C0XHQH2', # Adobe Acrobat Reader DC
    '9N8G7TSCL18R',   # NanaZip (open-source 7-Zip-based archiver; 7-Zip itself isn't in the Store)
    '9NZVDKPMR9RD',   # Mozilla Firefox
    'XPDM1ZW6815MQM', # VLC media player
    'XP99J3KP4XZ4VV', # Zoom Workplace
    '9NTXR16HNW1T',   # Power BI Desktop
    '9NBLGGH5R558',   # Microsoft To Do
    '9MSMLRH6LZF3'    # Windows Notepad
  )
)
$ErrorActionPreference = 'Stop'
function Step($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }

# ---- Graph PowerShell sign-in ------------------------------------------------
if (-not (Get-Module -ListAvailable Microsoft.Graph.Authentication)) {
  Step 'Installing the Microsoft Graph PowerShell sign-in module (one time)'
  Install-Module Microsoft.Graph.Authentication -Scope CurrentUser -Force -AllowClobber
}
Import-Module Microsoft.Graph.Authentication

$tenant = $null
$envFile = Join-Path (Resolve-Path (Join-Path $PSScriptRoot '..')) '.env'
if (Test-Path $envFile) {
  $line = Get-Content $envFile | Where-Object { $_ -match '^ENTRA_TENANT_ID=(.+)$' } | Select-Object -First 1
  if ($line) { $tenant = ($line -split '=', 2)[1].Trim() }
}
Step 'Signing in (a browser window opens - use an Intune admin account)'
if ($tenant) { Connect-MgGraph -TenantId $tenant -Scopes 'DeviceManagementApps.ReadWrite.All' -NoWelcome }
else         { Connect-MgGraph -Scopes 'DeviceManagementApps.ReadWrite.All' -NoWelcome }

$apps = 'https://graph.microsoft.com/beta/deviceAppManagement/mobileApps'

# Existing Store apps, so we don't add duplicates.
$existing = @{}
$uri = $apps + '?$filter=isof(''microsoft.graph.winGetApp'')'
while ($uri) {
  $page = Invoke-MgGraphRequest -Method GET -Uri $uri
  foreach ($a in $page.value) { if ($a.packageIdentifier) { $existing[$a.packageIdentifier.ToUpper()] = $a } }
  $uri = $page.'@odata.nextLink'
}

$results = @()
foreach ($id in $StoreIds) {
  $id = $id.ToUpper()
  Step "App $id"

  # 1. Check it exists in the Microsoft Store and get its real name.
  try {
    $m = Invoke-RestMethod "https://storeedgefd.dsx.mp.microsoft.com/v9.0/packageManifests/$id"
    $loc = $m.Data.Versions[0].DefaultLocale
    $name = $loc.PackageName; $publisher = $loc.Publisher
    $desc = if ($loc.ShortDescription) { $loc.ShortDescription } else { $loc.Description }
    if ($desc.Length -gt 900) { $desc = $desc.Substring(0, 900) }
    # Install mode: System when the package only has machine-wide installers (e.g. VLC);
    # a User install of those fails with NoApplicableInstallers ("Not applicable").
    $scopes = @($m.Data.Versions[0].Installers | Where-Object { $_.Architecture -in 'x64', 'x86', 'neutral' -and $_.Scope } | ForEach-Object { $_.Scope.ToLower() })
    $mode = if ($scopes.Count -and -not ($scopes -contains 'user')) { 'system' } else { 'user' }
    Write-Host "  Found in Microsoft Store: $name ($publisher) - installs as: $mode"
  } catch {
    Write-Host "  Not found in the Microsoft Store - skipped." -ForegroundColor Yellow
    $results += [pscustomobject]@{ App = $id; Result = 'Skipped (not in Store)' }; continue
  }

  # 2. Create it in Intune (unless it is already there).
  if ($existing.ContainsKey($id)) {
    # Leave existing apps alone: assigning would replace their current assignments.
    Write-Host "  Already in Intune - left unchanged." -ForegroundColor Yellow
    $results += [pscustomobject]@{ App = $existing[$id].displayName; Result = 'Already in Intune (unchanged)' }; continue
  } else {
    $body = @{
      '@odata.type'     = '#microsoft.graph.winGetApp'
      displayName       = $name
      publisher         = $publisher
      description       = $desc
      packageIdentifier = $id
      installExperience = @{ '@odata.type' = 'microsoft.graph.winGetAppInstallExperience'; runAsAccount = $mode }
    } | ConvertTo-Json -Depth 5
    $created = Invoke-MgGraphRequest -Method POST -Uri $apps -Body $body -ContentType 'application/json'
    $appId = $created.id
    Write-Host "  Created in Intune."
  }

  # 3. Wait until Intune has finished processing it.
  foreach ($i in 1..24) {
    $state = (Invoke-MgGraphRequest -Method GET -Uri "$apps/$appId`?`$select=publishingState").publishingState
    if ($state -eq 'published') { break }
    Start-Sleep -Seconds 5
  }

  # 4. Make it Available to all users.
  $assign = @{
    mobileAppAssignments = @(@{
      '@odata.type' = '#microsoft.graph.mobileAppAssignment'
      intent        = 'available'
      target        = @{ '@odata.type' = '#microsoft.graph.allLicensedUsersAssignmentTarget' }
      settings      = @{ '@odata.type' = '#microsoft.graph.winGetAppAssignmentSettings'; notifications = 'showAll' }
    })
  } | ConvertTo-Json -Depth 6
  try {
    Invoke-MgGraphRequest -Method POST -Uri "$apps/$appId/assign" -Body $assign -ContentType 'application/json' | Out-Null
    Write-Host "  Assigned as Available to all users." -ForegroundColor Green
    $results += [pscustomobject]@{ App = $name; Result = 'Published + Available' }
  } catch {
    Write-Host "  Created, but assignment failed: $($_.Exception.Message)" -ForegroundColor Yellow
    $results += [pscustomobject]@{ App = $name; Result = 'Created, assign failed' }
  }
}

Write-Host "`nSummary" -ForegroundColor Green
$results | Format-Table -AutoSize
Write-Host 'Reload the App store page in Aura. New apps can take a few minutes to appear.'
try { Disconnect-MgGraph -ErrorAction SilentlyContinue | Out-Null } catch {}
