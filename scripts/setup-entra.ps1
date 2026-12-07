<#
  Creates the "Hexaware Aura" Entra app registration and writes its settings
  into .env. Does guide steps 1.1-1.6 (Integration guide, section 1).

  Needs: Azure CLI  ->  winget install -e --id Microsoft.AzureCLI
         An account that can create apps and grant admin consent
         (Global Administrator, or Application Administrator + Privileged Role Administrator).

  Run from the hexaware-aura folder:
      powershell -ExecutionPolicy Bypass -File scripts\setup-entra.ps1
  Optional: -TenantId <id>  -Name "Hexaware Aura"  -RedirectUri http://localhost:5173

  The client secret goes straight into .env and is never printed.
#>
param(
  [string]$TenantId,
  [string]$Name = 'Hexaware Aura',
  [string]$RedirectUri = 'http://localhost:5173'
)
$ErrorActionPreference = 'Stop'

function Invoke-Az {
  $out = & az @args --only-show-errors
  if ($LASTEXITCODE -ne 0) { throw "Azure CLI command failed: az $($args[0..2] -join ' ') ..." }
  return $out
}
function Step($t) { Write-Host "`n==> $t" -ForegroundColor Cyan }

if (-not (Get-Command az -ErrorAction SilentlyContinue)) {
  throw 'Azure CLI not found. Install it with:  winget install -e --id Microsoft.AzureCLI  then open a new PowerShell window.'
}

$root    = Resolve-Path (Join-Path $PSScriptRoot '..')
$envPath = Join-Path $root '.env'
if (-not (Test-Path $envPath)) { Copy-Item (Join-Path $root '.env.example') $envPath }

# ---- Sign in -------------------------------------------------------------
Step 'Signing in to Entra (a browser window opens - sign in as your lab admin)'
if ($TenantId) { Invoke-Az login --tenant $TenantId --allow-no-subscriptions | Out-Null }
else           { Invoke-Az login --allow-no-subscriptions | Out-Null }
$tenantId = Invoke-Az account show --query tenantId -o tsv
Write-Host "Tenant: $tenantId"

$existing = Invoke-Az ad app list --display-name $Name --query '[0].appId' -o tsv
if ($existing) { throw "An app named '$Name' already exists (client ID $existing). Delete it in the Entra portal, or run again with -Name 'Hexaware Aura 2'." }

function Patch-App($objectId, $bodyObject) {
  $tmp = [IO.Path]::GetTempFileName()
  try {
    [IO.File]::WriteAllText($tmp, ($bodyObject | ConvertTo-Json -Depth 10))   # UTF-8, no BOM
    Invoke-Az rest --method PATCH --uri "https://graph.microsoft.com/v1.0/applications/$objectId" `
      --headers 'Content-Type=application/json' --body "@$tmp" | Out-Null
  } finally { Remove-Item $tmp -ErrorAction SilentlyContinue }
}

# ---- 1.1 Register the app --------------------------------------------------
Step "Creating app registration '$Name'"
$app   = Invoke-Az ad app create --display-name $Name --sign-in-audience AzureADMyOrg -o json | ConvertFrom-Json
$appId = $app.appId
$objId = $app.id
Write-Host "Client ID: $appId"

# ---- 1.3 SPA redirect URI + expose the access_as_user scope ---------------
Step 'Adding SPA redirect URI and the access_as_user scope'
$scopeId = [guid]::NewGuid().ToString()
Patch-App $objId @{
  identifierUris = @("api://$appId")
  spa            = @{ redirectUris = @($RedirectUri) }
  api            = @{
    requestedAccessTokenVersion = 2
    oauth2PermissionScopes = @(@{
      id = $scopeId; value = 'access_as_user'; type = 'User'; isEnabled = $true
      adminConsentDisplayName = 'Access Hexaware Aura as the signed-in user'
      adminConsentDescription = 'Lets Hexaware Aura act for the signed-in user.'
      userConsentDisplayName  = 'Access Hexaware Aura'
      userConsentDescription  = 'Lets Hexaware Aura act for you.'
    })
  }
}

# ---- 1.5 API permissions ----------------------------------------------------
Step 'Adding Microsoft Graph permissions'
$graphAppId = '00000003-0000-0000-c000-000000000000'
$graphSp    = Invoke-Az ad sp show --id $graphAppId -o json | ConvertFrom-Json
$appPerms = @(
  'User.Read.All', 'GroupMember.Read.All', 'Device.Read.All',
  'DeviceManagementManagedDevices.Read.All', 'DeviceManagementManagedDevices.PrivilegedOperations.All',
  'DeviceManagementApps.Read.All', 'DeviceManagementConfiguration.Read.All', 'DeviceManagementScripts.Read.All'
)
$graphAccess = @()
foreach ($p in $appPerms) {
  $role = $graphSp.appRoles | Where-Object { $_.value -eq $p -and $_.allowedMemberTypes -contains 'Application' }
  if (-not $role) { throw "Graph application permission '$p' not found" }
  $graphAccess += @{ id = $role.id; type = 'Role' }
  Write-Host "  + $p (application)"
}
$userRead = $graphSp.oauth2PermissionScopes | Where-Object { $_.value -eq 'User.Read' }
$graphAccess += @{ id = $userRead.id; type = 'Scope' }
Write-Host '  + User.Read (delegated, sign-in)'
Write-Host '  + access_as_user (delegated, Aura API)'

Patch-App $objId @{
  requiredResourceAccess = @(
    @{ resourceAppId = $graphAppId; resourceAccess = $graphAccess },
    @{ resourceAppId = $appId;      resourceAccess = @(@{ id = $scopeId; type = 'Scope' }) }
  )
}

# ---- Service principal + admin consent ------------------------------------
Step 'Creating the enterprise app and granting admin consent'
Invoke-Az ad sp create --id $appId | Out-Null
$consented = $false
foreach ($i in 1..5) {
  Start-Sleep -Seconds 15   # Entra needs a moment to see the new app everywhere
  & az ad app permission admin-consent --id $appId --only-show-errors 2>$null
  if ($LASTEXITCODE -eq 0) { $consented = $true; break }
  Write-Host "  not ready yet, retrying ($i/5)..."
}

# ---- 1.4 Client secret ------------------------------------------------------
Step 'Creating a client secret (saved to .env, not shown)'
$secret = Invoke-Az ad app credential reset --id $appId --display-name 'aura-lab' --years 1 --append --query password -o tsv

# ---- 1.6 Write .env ---------------------------------------------------------
Step "Updating $envPath"
$values = @{ AUTH_MODE = 'entra'; ENTRA_TENANT_ID = $tenantId; ENTRA_CLIENT_ID = $appId; ENTRA_CLIENT_SECRET = $secret }
$lines = foreach ($line in [IO.File]::ReadAllLines($envPath)) {
  $key = ($line -split '=', 2)[0].Trim()
  if ($values.ContainsKey($key)) { "$key=$($values[$key])"; $values.Remove($key) } else { $line }
}
foreach ($k in $values.Keys) { $lines += "$k=$($values[$k])" }
[IO.File]::WriteAllLines($envPath, $lines)
$secret = $null

# ---- Done -------------------------------------------------------------------
Write-Host "`nDone." -ForegroundColor Green
Write-Host "  Tenant ID : $tenantId"
Write-Host "  Client ID : $appId"
Write-Host "  Portal    : https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationMenuBlade/~/Overview/appId/$appId"
if (-not $consented) {
  Write-Host "`nAdmin consent did not go through automatically." -ForegroundColor Yellow
  Write-Host "Open the portal link above -> API permissions -> 'Grant admin consent for <tenant>'."
}
Write-Host "`nNext: restart 'npm run dev' and open $RedirectUri"
