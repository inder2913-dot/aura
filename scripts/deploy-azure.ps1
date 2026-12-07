<#
  Deploys Hexaware Aura to Azure App Service (Linux, Node) and registers its web address
  for Entra sign-in.

  Run from the Aura folder in Windows PowerShell:
      .\scripts\deploy-azure.ps1
  Re-run it any time to push a new version (it updates what already exists).

  What it does
    1. Signs in to Azure CLI (az) if needed, in the tenant from .env.
    2. Creates (or reuses) resource group, App Service plan and web app.
    3. Copies the settings from your local .env into the web app's App settings.
       Secrets go straight from this PC to Azure: they are not printed.
    4. Packs the source (no node_modules, .env, dist or data) and deploys it.
       Azure installs packages and runs "npm run build" itself.
    5. Adds https://<app>.azurewebsites.net as a sign-in (SPA redirect) address on
       Aura's Entra app registration, keeping the existing ones.
    6. Waits for the site to answer and prints its address.

  Needs: Azure CLI (az), rights to create resources in the subscription, and rights to
  edit Aura's app registration (Application Administrator or owner of the app).
#>
param(
  [string]$AppName = 'hexaware-aura-ngx',          # becomes https://<AppName>.azurewebsites.net (must be globally unique)
  [string]$ResourceGroup = 'rg-hexaware-aura',
  [string]$Location = 'centralindia',
  [string]$Sku = 'F1',                             # F1 = Free. B1 = Basic (always on).
  [string]$Subscription = ''                       # optional: subscription name or id
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

function Step($t) { Write-Host "`n== $t" -ForegroundColor Cyan }
function Invoke-AzCli {
  # Runs az, stops on failure, returns parsed JSON when there is output.
  $out = & az.cmd @args 2>&1
  if ($LASTEXITCODE -ne 0) { throw "az $($args -join ' ') failed:`n$out" }
  $text = ($out | Where-Object { $_ -is [string] }) -join "`n"
  if ($text.Trim().StartsWith('{') -or $text.Trim().StartsWith('[')) { return $text | ConvertFrom-Json }
  return $text
}

if (-not (Get-Command az -ErrorAction SilentlyContinue)) {
  throw 'Azure CLI (az) is not installed. Install it: winget install -e --id Microsoft.AzureCLI  (then open a new PowerShell window)'
}

# ---- Read .env ---------------------------------------------------------------
Step 'Reading settings from .env'
if (-not (Test-Path '.env')) { throw 'No .env file in this folder.' }
$envVars = [ordered]@{}
foreach ($line in Get-Content '.env') {
  $l = $line.Trim()
  if (-not $l -or $l.StartsWith('#') -or $l -notmatch '=') { continue }
  $i = $l.IndexOf('=')
  $k = $l.Substring(0, $i).Trim()
  $v = $l.Substring($i + 1).Trim()
  if (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'"))) { $v = $v.Substring(1, $v.Length - 2) }
  $envVars[$k] = $v
}
# Only meaningful on a local PC, never in Azure:
foreach ($k in 'PORT', 'RESCUE_CALLING_CARD_PATH', 'AURA_DATA_DIR') { $envVars.Remove($k) }
$tenant = $envVars['ENTRA_TENANT_ID']
$clientId = $envVars['ENTRA_CLIENT_ID']
if (-not $tenant -or -not $clientId) { throw '.env needs ENTRA_TENANT_ID and ENTRA_CLIENT_ID.' }
Write-Host "  $($envVars.Count) settings found (values not shown)."

# ---- Azure sign-in -------------------------------------------------------------
Step 'Signing in to Azure'
$acct = $null
try { $acct = Invoke-AzCli account show --output json } catch { }
if (-not $acct -or $acct.tenantId -ne $tenant) {
  Write-Host "  Opening Azure sign-in for tenant $tenant ..."
  & az.cmd login --tenant $tenant --output none
  if ($LASTEXITCODE -ne 0) { throw 'Azure sign-in failed.' }
}
if ($Subscription) { Invoke-AzCli account set --subscription $Subscription | Out-Null }
$acct = Invoke-AzCli account show --output json
Write-Host "  Subscription: $($acct.name) ($($acct.id))"

# ---- Resources -----------------------------------------------------------------
Step "Creating resource group $ResourceGroup ($Location)"
Invoke-AzCli group create --name $ResourceGroup --location $Location --output none | Out-Null

$plan = "$AppName-plan"
Step "Creating App Service plan $plan ($Sku, Linux)"
$existingPlan = $null
try { $existingPlan = Invoke-AzCli appservice plan show --name $plan --resource-group $ResourceGroup --output json } catch { }
if (-not $existingPlan) {
  Invoke-AzCli appservice plan create --name $plan --resource-group $ResourceGroup --location $Location --sku $Sku --is-linux --output none | Out-Null
} else { Write-Host '  Plan already exists - reusing it.' }

Step "Creating web app $AppName"
$app = $null
try { $app = Invoke-AzCli webapp show --name $AppName --resource-group $ResourceGroup --output json } catch { }
if (-not $app) {
  $runtimes = (Invoke-AzCli webapp list-runtimes --os-type linux --output json) -join ' '
  $runtime = 'NODE:22-lts'
  if ($runtimes -notmatch 'NODE:22-lts') { $runtime = 'NODE:20-lts' }
  Invoke-AzCli webapp create --name $AppName --resource-group $ResourceGroup --plan $plan --runtime $runtime --output none | Out-Null
  Write-Host "  Runtime: $runtime"
} else { Write-Host '  Web app already exists - updating it.' }

Invoke-AzCli webapp update --name $AppName --resource-group $ResourceGroup --https-only true --output none | Out-Null
Invoke-AzCli webapp config set --name $AppName --resource-group $ResourceGroup --startup-file 'npm start' --ftps-state Disabled --output none | Out-Null

# ---- App settings (from .env) ------------------------------------------------------
Step 'Copying settings to Azure (App settings)'
$settings = @()
foreach ($k in $envVars.Keys) { $settings += @{ name = $k; value = $envVars[$k]; slotSetting = $false } }
$settings += @{ name = 'SCM_DO_BUILD_DURING_DEPLOYMENT'; value = 'true'; slotSetting = $false } # Azure runs npm install + npm run build
$settings += @{ name = 'AURA_DATA_DIR'; value = '/home/data/aura'; slotSetting = $false }       # persistent storage on App Service
$settingsFile = Join-Path $env:TEMP "aura-settings-$([guid]::NewGuid()).json"
try {
  # NODE_ENV is deliberately not set to production: the build on Azure needs devDependencies (vite).
  ConvertTo-Json -InputObject @($settings) -Depth 3 | Set-Content -Path $settingsFile -Encoding UTF8
  Invoke-AzCli webapp config appsettings set --name $AppName --resource-group $ResourceGroup --settings "@$settingsFile" --output none | Out-Null
} finally { Remove-Item $settingsFile -Force -ErrorAction SilentlyContinue }
Write-Host "  $($settings.Count) settings applied."

# ---- Package and deploy ------------------------------------------------------------
Step 'Packing the source'
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
$zip = Join-Path $env:TEMP "aura-deploy-$(Get-Date -Format yyyyMMddHHmmss).zip"
$include = @('package.json', 'package-lock.json', 'index.html', 'vite.config.js', 'public', 'src', 'server')
$fs = [System.IO.File]::Open($zip, 'Create')
$archive = New-Object System.IO.Compression.ZipArchive($fs, [System.IO.Compression.ZipArchiveMode]::Create)
$count = 0
try {
  foreach ($item in $include) {
    if (-not (Test-Path $item)) { continue }
    $files = if ((Get-Item $item).PSIsContainer) { Get-ChildItem $item -Recurse -File } else { Get-Item $item }
    foreach ($f in $files) {
      # Forward slashes, so Linux unpacks folders correctly.
      $rel = $f.FullName.Substring($root.Length + 1).Replace('\', '/')
      [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $f.FullName, $rel) | Out-Null
      $count++
    }
  }
} finally { $archive.Dispose(); $fs.Dispose() }
Write-Host "  $count files, $([math]::Round((Get-Item $zip).Length / 1KB)) KB"

Step 'Deploying (Azure installs packages and builds - this takes a few minutes on the Free plan)'
Invoke-AzCli webapp deploy --name $AppName --resource-group $ResourceGroup --src-path $zip --type zip --timeout 1200000 --output none | Out-Null
Remove-Item $zip -Force -ErrorAction SilentlyContinue

# ---- Entra sign-in address ---------------------------------------------------------
$url = "https://$AppName.azurewebsites.net"
Step "Adding $url as an Entra sign-in address"
$reg = Invoke-AzCli rest --method get --url "https://graph.microsoft.com/v1.0/applications(appId='$clientId')?`$select=id,spa" --output json
$uris = @($reg.spa.redirectUris)
if ($uris -contains $url) {
  Write-Host '  Already registered.'
} else {
  $body = @{ spa = @{ redirectUris = @($uris + $url | Where-Object { $_ }) } } | ConvertTo-Json -Depth 4
  $bodyFile = Join-Path $env:TEMP "aura-spa-$([guid]::NewGuid()).json"
  Set-Content -Path $bodyFile -Value $body -Encoding UTF8
  try {
    Invoke-AzCli rest --method patch --url "https://graph.microsoft.com/v1.0/applications/$($reg.id)" --headers 'Content-Type=application/json' --body "@$bodyFile" --output none | Out-Null
  } finally { Remove-Item $bodyFile -Force -ErrorAction SilentlyContinue }
  Write-Host '  Added (existing addresses kept).'
}

# ---- Check it answers -------------------------------------------------------------
Step 'Waiting for Aura to start'
$ok = $false
for ($i = 0; $i -lt 30 -and -not $ok; $i++) {
  try {
    $r = Invoke-WebRequest -Uri "$url/api/config" -UseBasicParsing -TimeoutSec 20
    if ($r.StatusCode -eq 200) { $ok = $true }
  } catch { Start-Sleep -Seconds 10 }
}
if ($ok) {
  Write-Host "`nAura is live: $url" -ForegroundColor Green
} else {
  Write-Host "`nDeployed, but $url isn't answering yet. Check the log with:" -ForegroundColor Yellow
  Write-Host "  az webapp log tail --name $AppName --resource-group $ResourceGroup"
}
