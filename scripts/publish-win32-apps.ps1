<#
  Adds Win32 apps to Intune that install through winget, with reliable file-based detection,
  and makes them Available to all users (so they show in Aura's App store).

  Default apps: Google Chrome, Adobe Acrobat Reader (64-bit), 7-Zip.

  Run from the Aura folder in Windows PowerShell, as an Intune admin:
      powershell -ExecutionPolicy Bypass -File scripts\publish-win32-apps.ps1
  Then run scripts\setup-app-installs.ps1 (one-click install/uninstall groups) and restart Aura.
  Apps that already exist in Intune (same name) are skipped.

  How each app works on the PC: Intune runs a small install.ps1 as SYSTEM which calls winget
  ("winget install --id <id> --scope machine --silent"), so the app comes from the official
  source in its latest version - nothing to repackage when vendors update. Uninstall does the
  same with "winget uninstall". Intune decides "installed" by the app's main file existing.
  Needs on the PC: Windows 10 1809+ with App Installer (winget), which current Windows has.
#>
param(
  [object[]]$Apps = @(
    @{ Name = 'Google Chrome'; WingetId = 'Google.Chrome'; Publisher = 'Google LLC'
       Description = 'Fast, secure web browser from Google. Installs the latest version for everyone on this PC.'
       DetectPath = 'C:\Program Files\Google\Chrome\Application'; DetectFile = 'chrome.exe' },
    @{ Name = 'Adobe Acrobat Reader (64-bit)'; WingetId = 'Adobe.Acrobat.Reader.64-bit'; Publisher = 'Adobe'
       Description = 'View, print, sign and comment on PDF files. Installs the latest 64-bit Acrobat Reader for everyone on this PC.'
       DetectPath = 'C:\Program Files\Adobe\Acrobat DC\Acrobat'; DetectFile = 'Acrobat.exe' },
    @{ Name = '7-Zip'; WingetId = '7zip.7zip'; Publisher = 'Igor Pavlov'
       Description = 'Free file archiver: open and create 7z, zip, rar, tar and many other archive formats.'
       DetectPath = 'C:\Program Files\7-Zip'; DetectFile = '7z.exe' }
  )
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$work = Join-Path $env:TEMP "aura-win32-$(Get-Date -Format yyyyMMddHHmmss)"
New-Item -ItemType Directory -Path $work | Out-Null
function Step($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }

# ---- Tools + sign-in ---------------------------------------------------------------------------
$tool = Join-Path $env:LOCALAPPDATA 'HexawareAura\IntuneWinAppUtil.exe'
if (-not (Test-Path $tool)) {
  Step "Downloading Microsoft's Win32 packaging tool (IntuneWinAppUtil.exe)"
  New-Item -ItemType Directory -Force -Path (Split-Path $tool) | Out-Null
  Invoke-WebRequest 'https://raw.githubusercontent.com/microsoft/Microsoft-Win32-Content-Prep-Tool/master/IntuneWinAppUtil.exe' -OutFile $tool -UseBasicParsing
}
if (-not (Get-Module -ListAvailable Microsoft.Graph.Authentication)) {
  Install-Module Microsoft.Graph.Authentication -Scope CurrentUser -Force -AllowClobber
}
Import-Module Microsoft.Graph.Authentication
$tenant = (Get-Content (Join-Path $root '.env') | Where-Object { $_ -match '^\s*ENTRA_TENANT_ID\s*=' } | Select-Object -First 1) -replace '^[^=]*=\s*"?([^"\s]+).*$', '$1'
Step 'Signing in (a browser window opens - use an Intune admin account)'
Connect-MgGraph -TenantId $tenant -Scopes 'DeviceManagementApps.ReadWrite.All' -NoWelcome

$AppsUri = 'https://graph.microsoft.com/beta/deviceAppManagement/mobileApps'
function Graph($Method, $Uri, $Body) {
  if ($Body) { return Invoke-MgGraphRequest -Method $Method -Uri $Uri -Body ($Body | ConvertTo-Json -Depth 12) -ContentType 'application/json' }
  Invoke-MgGraphRequest -Method $Method -Uri $Uri
}
function WaitFile($Uri, $Want) {
  foreach ($i in 1..60) {
    $f = Graph GET $Uri
    if ($f.uploadState -eq $Want) { return $f }
    if ($f.uploadState -match 'Failed|TimedOut') { throw "Intune upload step failed: $($f.uploadState)" }
    Start-Sleep -Seconds 3
  }
  throw "Intune didn't reach '$Want' in time."
}

# ---- The scripts that run on the PC (winget as SYSTEM) -------------------------------------
$installTpl = @'
# Installed by Intune (SYSTEM) for Hexaware Aura. Exit 0 = success.
$id = '__ID__'
$logDir = Join-Path $env:ProgramData 'HexawareAura'; New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir "winget-$id.log"
# winget for SYSTEM: use the newest App Installer folder directly (it isn't on SYSTEM's PATH).
$winget = Get-ChildItem "$env:ProgramFiles\WindowsApps\Microsoft.DesktopAppInstaller_*_x64__8wekyb3d8bbwe\winget.exe" -ErrorAction SilentlyContinue |
  Sort-Object { [version](($_.Directory.Name -split '_')[1]) } | Select-Object -Last 1
if (-not $winget) { "winget (App Installer) not found" | Out-File $log -Append; exit 1 }
& $winget.FullName __VERB__ --id $id --exact --source winget --scope machine --silent --accept-source-agreements --disable-interactivity __EXTRA__ *>> $log
$code = $LASTEXITCODE
"exit code $code" | Out-File $log -Append
# Already installed / not installed count as success for install / uninstall.
if ($code -in @(-1978335189, -1978335212, -1978335135)) { exit 0 }
exit $code
'@

$returnCodes = @(
  @{ returnCode = 0; type = 'success' }, @{ returnCode = 1707; type = 'success' },
  @{ returnCode = 3010; type = 'softReboot' }, @{ returnCode = 1641; type = 'hardReboot' }, @{ returnCode = 1618; type = 'retry' }
)

$existing = @{}
$uri = $AppsUri + '?$filter=isof(''microsoft.graph.win32LobApp'')'
while ($uri) { $p = Graph GET $uri; foreach ($x in $p.value) { $existing[$x.displayName.ToLower()] = $x }; $uri = $p.'@odata.nextLink' }

$summary = @()
foreach ($app in $Apps) {
  Step $app.Name
  $prev = $existing[$app.Name.ToLower()]
  if ($prev -and $prev.committedContentVersion) {
    Write-Host '  Already in Intune - skipped.' -ForegroundColor Yellow
    $summary += [pscustomobject]@{ App = $app.Name; Result = 'Already in Intune (skipped)' }; continue
  }
  try {
    # 1. Package: install.ps1 + uninstall.ps1 -> install.intunewin
    $src = Join-Path $work ($app.WingetId -replace '[^A-Za-z0-9]', '_')
    $out = "$src-out"
    New-Item -ItemType Directory -Path $src, $out | Out-Null
    $installTpl.Replace('__ID__', $app.WingetId).Replace('__VERB__', 'install').Replace('__EXTRA__', '--accept-package-agreements') | Set-Content (Join-Path $src 'install.ps1') -Encoding UTF8
    $installTpl.Replace('__ID__', $app.WingetId).Replace('__VERB__', 'uninstall').Replace('__EXTRA__', '') | Set-Content (Join-Path $src 'uninstall.ps1') -Encoding UTF8
    & $tool -c $src -s 'install.ps1' -o $out -q | Out-Null
    $pkg = Join-Path $out 'install.intunewin'
    if (-not (Test-Path $pkg)) { throw 'Packaging failed (no install.intunewin).' }

    # .intunewin = zip with Metadata\Detection.xml (encryption info) + Contents\IntunePackage.intunewin (encrypted)
    $unz = "$src-unz"; Copy-Item $pkg "$pkg.zip"; Expand-Archive "$pkg.zip" -DestinationPath $unz
    [xml]$det = Get-Content (Join-Path $unz 'IntuneWinPackage\Metadata\Detection.xml')
    $enc = Join-Path $unz 'IntuneWinPackage\Contents\IntunePackage.intunewin'
    $ei = $det.ApplicationInfo.EncryptionInfo
    Write-Host '  Packaged.'

    # 2. App
    $ps = '%SystemRoot%\sysnative\WindowsPowerShell\v1.0\powershell.exe -NoProfile -ExecutionPolicy Bypass -File'
    if ($prev) {
      # Created on an earlier run but its upload didn't finish: upload its content now.
      $created = $prev
      Write-Host '  Found in Intune without content (earlier upload failed) - finishing it.'
    } else {
    $created = Graph POST $AppsUri @{
      '@odata.type'                    = '#microsoft.graph.win32LobApp'
      displayName                      = $app.Name
      description                      = $app.Description
      publisher                        = $app.Publisher
      fileName                         = 'install.intunewin'
      setupFilePath                    = 'install.ps1'
      installCommandLine               = "$ps install.ps1"
      uninstallCommandLine             = "$ps uninstall.ps1"
      applicableArchitectures          = 'x64'
      minimumSupportedWindowsRelease   = '1809'
      installExperience                = @{ '@odata.type' = 'microsoft.graph.win32LobAppInstallExperience'; runAsAccount = 'system'; deviceRestartBehavior = 'suppress' }
      returnCodes                      = $returnCodes
      detectionRules                   = @(@{ '@odata.type' = '#microsoft.graph.win32LobAppFileSystemDetection'; path = $app.DetectPath; fileOrFolderName = $app.DetectFile; check32BitOn64System = $false; detectionType = 'exists' })
      notes                            = "Created by Hexaware Aura (winget id $($app.WingetId))."
    }
    Write-Host '  Created in Intune.'
    }
    $appId = $created.id

    # 3. Upload content: content version -> file -> Azure storage blocks -> commit
    $base = "$AppsUri/$appId/microsoft.graph.win32LobApp/contentVersions"
    $cv = Graph POST $base @{}
    $fileUri = "$base/$($cv.id)/files"
    $file = Graph POST $fileUri @{
      '@odata.type' = '#microsoft.graph.mobileAppContentFile'
      name          = 'install.intunewin'
      size          = [int64]$det.ApplicationInfo.UnencryptedContentSize
      sizeEncrypted = (Get-Item $enc).Length
      isDependency  = $false
    }
    $file = WaitFile "$fileUri/$($file.id)" 'azureStorageUriRequestSuccess'
    $bytes = [System.IO.File]::ReadAllBytes($enc)
    # Upload to the Azure storage link Intune gave us. If storage refuses it (e.g. 403 when the
    # link has expired), ask Intune for a fresh link and try again (up to 3 times).
    for ($try = 1; $try -le 3; $try++) {
      try {
        $chunk = 6MB; $ids = @()
        for ($o = 0; $o -lt $bytes.Length; $o += $chunk) {
          $n = [Math]::Min($chunk, $bytes.Length - $o)
          $blockId = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes(('{0:D6}' -f $ids.Count)))
          $part = New-Object byte[] $n; [Array]::Copy($bytes, $o, $part, 0, $n)
          Invoke-WebRequest -Method Put -Uri "$($file.azureStorageUri)&comp=block&blockid=$([uri]::EscapeDataString($blockId))" -Body $part -Headers @{ 'x-ms-blob-type' = 'BlockBlob' } -UseBasicParsing | Out-Null
          $ids += $blockId
        }
        $xmlList = '<?xml version="1.0" encoding="utf-8"?><BlockList>' + (($ids | ForEach-Object { "<Latest>$_</Latest>" }) -join '') + '</BlockList>'
        Invoke-WebRequest -Method Put -Uri "$($file.azureStorageUri)&comp=blocklist" -Body $xmlList -ContentType 'application/xml' -UseBasicParsing | Out-Null
        break
      } catch {
        if ($try -eq 3) { throw }
        Write-Host "  Upload refused ($($_.Exception.Message)) - getting a fresh upload link and retrying..." -ForegroundColor Yellow
        Graph POST "$fileUri/$($file.id)/renewUpload" @{} | Out-Null
        $file = WaitFile "$fileUri/$($file.id)" 'azureStorageUriRenewalSuccess'
      }
    }
    Graph POST "$fileUri/$($file.id)/commit" @{
      fileEncryptionInfo = @{
        encryptionKey        = $ei.EncryptionKey
        macKey               = $ei.MacKey
        initializationVector = $ei.InitializationVector
        mac                  = $ei.Mac
        profileIdentifier    = 'ProfileVersion1'
        fileDigest           = $ei.FileDigest
        fileDigestAlgorithm  = $ei.FileDigestAlgorithm
      }
    } | Out-Null
    WaitFile "$fileUri/$($file.id)" 'commitFileSuccess' | Out-Null
    Graph PATCH "$AppsUri/$appId" @{ '@odata.type' = '#microsoft.graph.win32LobApp'; committedContentVersion = $cv.id } | Out-Null
    Write-Host '  Uploaded.'

    # 4. Available to all users
    Graph POST "$AppsUri/$appId/assign" @{ mobileAppAssignments = @(@{
      '@odata.type' = '#microsoft.graph.mobileAppAssignment'; intent = 'available'
      target        = @{ '@odata.type' = '#microsoft.graph.allLicensedUsersAssignmentTarget' }
      settings      = @{ '@odata.type' = '#microsoft.graph.win32LobAppAssignmentSettings'; notifications = 'showAll' }
    }) } | Out-Null
    Write-Host '  Available to all users.' -ForegroundColor Green
    $summary += [pscustomobject]@{ App = $app.Name; Result = 'Published + Available' }
  } catch {
    Write-Host "  Failed: $($_.Exception.Message)" -ForegroundColor Red
    $summary += [pscustomobject]@{ App = $app.Name; Result = "Failed: $($_.Exception.Message)" }
  }
}

Write-Host "`nSummary" -ForegroundColor Green
$summary | Format-Table -AutoSize -Wrap
Write-Host 'Next: run scripts\setup-app-installs.ps1 (adds one-click install/uninstall for the new apps), then restart Aura.' -ForegroundColor Yellow
Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
try { Disconnect-MgGraph -ErrorAction SilentlyContinue | Out-Null } catch {}
