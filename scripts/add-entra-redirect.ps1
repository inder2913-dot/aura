<#
  Adds a web address (for example the Render URL) as a sign-in (SPA redirect) address on
  Aura's Entra app registration, keeping the ones already there.
  Run from the Aura folder:  powershell -ExecutionPolicy Bypass -File scripts\add-entra-redirect.ps1 -AppUrl https://hexaware-aura.onrender.com
  Needs: Azure CLI signed in (az login) as someone who can edit the app registration.
  Reads only ENTRA_CLIENT_ID from .env (not a secret).
#>
param([Parameter(Mandatory = $true)][string]$AppUrl)
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
$AppUrl = $AppUrl.TrimEnd('/')
if ($AppUrl -notmatch '^https://') { throw 'Use the full https:// address.' }

$clientId = $null
foreach ($line in Get-Content '.env') { if ($line -match '^\s*ENTRA_CLIENT_ID\s*=\s*"?([^"\s]+)') { $clientId = $Matches[1] } }
if (-not $clientId) { throw 'ENTRA_CLIENT_ID not found in .env' }

$objectId = (& az.cmd ad app show --id $clientId --query id --output tsv).Trim()
if (-not $objectId) { throw "App registration $clientId not found. Run 'az login' with the right account." }
$reg = (& az.cmd rest --method get --url "https://graph.microsoft.com/v1.0/applications/$objectId" --output json) -join "`n" | ConvertFrom-Json
$uris = @($reg.spa.redirectUris | Where-Object { $_ })
$want = @($AppUrl, "$AppUrl/")
$missing = @($want | Where-Object { $uris -notcontains $_ })
if (-not $missing.Count) { Write-Host "Already there: $AppUrl" -ForegroundColor Green; return }

$body = @{ spa = @{ redirectUris = @($uris + $missing) } } | ConvertTo-Json -Depth 4
$bodyFile = Join-Path $env:TEMP "aura-spa-$([guid]::NewGuid()).json"
Set-Content -Path $bodyFile -Value $body -Encoding UTF8
try { & az.cmd rest --method patch --url "https://graph.microsoft.com/v1.0/applications/$objectId" --headers "Content-Type=application/json" --body "@$bodyFile" | Out-Null }
finally { Remove-Item $bodyFile -ErrorAction SilentlyContinue }
Write-Host "Added sign-in address(es): $($missing -join ', ')" -ForegroundColor Green
Write-Host 'All SPA redirect URIs now:'
@($uris + $missing) | ForEach-Object { Write-Host "  $_" }
