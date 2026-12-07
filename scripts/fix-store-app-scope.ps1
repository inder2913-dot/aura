<#
  Fixes Microsoft Store apps in Intune whose install mode doesn't match what the Store
  package supports, so they install instead of failing with "Not applicable".

  Why: Store apps (new) install either for the signed-in user (User) or for the whole PC
  (System). Some packages, e.g. VLC, only offer a machine-wide installer, so a User install
  fails with NoApplicableInstallers (0x8A150010) and Intune reports the app as "Not applicable".

  Run from the Aura folder:
      powershell -ExecutionPolicy Bypass -File scripts\fix-store-app-scope.ps1
  It reads every Store app in Intune, checks the Store catalog, and for each mismatch:
    1. tries to switch the install mode in place;
    2. if Intune won't allow that, asks you (Y/N) to recreate the app with the right mode:
       same name/details, same assignments (incl. the AURA-Install-* group), the old app is
       deleted, and INTUNE_INSTALL_GROUPS in .env is updated to the new app id.
  Restart Aura afterwards if any app was recreated.
#>
param([switch]$WhatIf)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $root '.env'
function Step($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }

if (-not (Get-Module -ListAvailable Microsoft.Graph.Authentication)) {
  Install-Module Microsoft.Graph.Authentication -Scope CurrentUser -Force -AllowClobber
}
Import-Module Microsoft.Graph.Authentication
$tenant = (Get-Content $envFile | Where-Object { $_ -match '^\s*ENTRA_TENANT_ID\s*=' } | Select-Object -First 1) -replace '^[^=]*=\s*"?([^"\s]+).*$', '$1'
Step 'Signing in (a browser window opens - use an Intune admin account)'
Connect-MgGraph -TenantId $tenant -Scopes 'DeviceManagementApps.ReadWrite.All' -NoWelcome

$AppsUri = 'https://graph.microsoft.com/beta/deviceAppManagement/mobileApps'
function Graph($Method, $Uri, $Body) {
  if ($Body) { return Invoke-MgGraphRequest -Method $Method -Uri $Uri -Body ($Body | ConvertTo-Json -Depth 12) -ContentType 'application/json' }
  Invoke-MgGraphRequest -Method $Method -Uri $Uri
}

# Which install mode the Store package supports, from its x64/x86 installers that state a scope:
# 'system' if they're all machine-wide (e.g. VLC), otherwise 'user' (MSIX packages state none and install per user).
function NeededMode($pkg) {
  $m = Invoke-RestMethod "https://storeedgefd.dsx.mp.microsoft.com/v9.0/packageManifests/$pkg"
  $scopes = @($m.Data.Versions[0].Installers | Where-Object { $_.Architecture -in 'x64', 'x86', 'neutral' -and $_.Scope } | ForEach-Object { $_.Scope.ToLower() })
  if ($scopes.Count -and -not ($scopes -contains 'user')) { return 'system' }
  return 'user'
}

Step 'Checking Store apps in Intune'
$list = @()
$uri = $AppsUri + '?$filter=isof(''microsoft.graph.winGetApp'')'
while ($uri) { $p = Graph GET $uri; $list += $p.value; $uri = $p.'@odata.nextLink' }

$summary = @()
$idMap = @{}   # old app id -> new app id (recreated apps)
foreach ($a in $list) {
  $pkg = $a.packageIdentifier
  $now = "$($a.installExperience.runAsAccount)".ToLower()
  try { $need = NeededMode $pkg } catch { Write-Host "  $($a.displayName): not found in Store catalog - skipped" -ForegroundColor Yellow; continue }
  if ($now -eq $need) { $summary += [pscustomobject]@{ App = $a.displayName; Mode = $now; Result = 'OK' }; continue }

  Write-Host "`n  $($a.displayName): set to '$now', the Store package needs '$need'" -ForegroundColor White
  if ($WhatIf) { $summary += [pscustomobject]@{ App = $a.displayName; Mode = "$now -> $need"; Result = 'Would fix' }; continue }

  # 1. Try changing it in place.
  try {
    Graph PATCH "$AppsUri/$($a.id)" @{ '@odata.type' = '#microsoft.graph.winGetApp'; installExperience = @{ '@odata.type' = 'microsoft.graph.winGetAppInstallExperience'; runAsAccount = $need } } | Out-Null
    $check = Graph GET "$AppsUri/$($a.id)"
    if ("$($check.installExperience.runAsAccount)".ToLower() -eq $need) {
      Write-Host '    Switched in place.' -ForegroundColor Green
      $summary += [pscustomobject]@{ App = $a.displayName; Mode = "$now -> $need"; Result = 'Fixed' }; continue
    }
  } catch { }

  # 2. Recreate (asks first).
  Write-Host "    Intune doesn't allow changing this on an existing app." -ForegroundColor Yellow
  $ans = Read-Host "    Recreate '$($a.displayName)' with '$need' install, same assignments, and delete the old one? (Y/N)"
  if ($ans -notmatch '^[Yy]') { $summary += [pscustomobject]@{ App = $a.displayName; Mode = $now; Result = 'Left as is' }; continue }

  $assign = @(Graph GET "$AppsUri/$($a.id)/assignments").value
  $new = Graph POST $AppsUri @{
    '@odata.type'     = '#microsoft.graph.winGetApp'
    displayName       = $a.displayName
    publisher         = $a.publisher
    description       = $a.description
    packageIdentifier = $pkg
    installExperience = @{ '@odata.type' = 'microsoft.graph.winGetAppInstallExperience'; runAsAccount = $need }
  }
  foreach ($i in 1..24) { if ((Graph GET "$AppsUri/$($new.id)?`$select=publishingState").publishingState -eq 'published') { break }; Start-Sleep 5 }
  $list2 = foreach ($c in $assign) {
    $x = @{ '@odata.type' = '#microsoft.graph.mobileAppAssignment'; intent = $c.intent; target = $c.target }
    if ($c.settings) { $x.settings = $c.settings }
    $x
  }
  if ($list2) { Graph POST "$AppsUri/$($new.id)/assign" @{ mobileAppAssignments = @($list2) } | Out-Null }
  Graph DELETE "$AppsUri/$($a.id)" | Out-Null
  $idMap[$a.id] = $new.id
  Write-Host "    Recreated with '$need' install ($(@($list2).Count) assignment(s) copied); old app deleted." -ForegroundColor Green
  $summary += [pscustomobject]@{ App = $a.displayName; Mode = "$now -> $need"; Result = 'Recreated' }
}

# Point Aura's install groups at the new app ids.
if ($idMap.Count) {
  Step 'Updating INTUNE_INSTALL_GROUPS in .env'
  $text = [System.IO.File]::ReadAllText($envFile)
  foreach ($k in $idMap.Keys) { $text = $text.Replace($k, $idMap[$k]) }
  [System.IO.File]::WriteAllText($envFile, $text)
  Write-Host "  Updated. Restart Aura (Ctrl+C in the npm run dev window, then npm run dev)." -ForegroundColor Yellow
}

Write-Host "`nSummary" -ForegroundColor Green
$summary | Format-Table -AutoSize
try { Disconnect-MgGraph -ErrorAction SilentlyContinue | Out-Null } catch {}
