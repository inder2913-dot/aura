<#
  Publishes Hexaware Aura from this laptop at a fixed HTTPS address using Microsoft Dev Tunnels
  (free, no Azure subscription needed). Other devices open that address and can install Aura as an app.

  Run from the Aura folder in Windows PowerShell:
      .\scripts\publish-devtunnel.ps1
  Leave the window open: Aura is reachable while it runs. Press Ctrl+C to stop publishing.
  Run it again any time (it reuses the same tunnel and address, and rebuilds the app).

  What it does
    1. Installs the devtunnel tool if needed and signs you in.
    2. Creates (once) a persistent tunnel for port 3001 with a fixed address.
       Access: "tenant" = only people in your Microsoft Entra organisation (default),
               "anonymous" = anyone with the link (Aura still asks them to sign in).
    3. Builds the app (npm run build) so port 3001 serves it.
    4. Starts Aura's server on port 3001 if it isn't already running (npm run dev also runs it).
    5. Adds the tunnel address as an Entra sign-in (SPA redirect) address on Aura's app registration.
    6. Hosts the tunnel.
#>
param(
  [string]$TunnelId = 'hexaware-aura',
  [int]$Port = 3001,
  [ValidateSet('tenant', 'anonymous')][string]$Access = 'tenant',
  [string]$Url = ''   # the public address, if you already know it (saved after the first run)
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
function Step($t) { Write-Host "`n== $t" -ForegroundColor Cyan }
function Run {
  # Runs a command-line tool; returns its text output; stops on failure unless -Soft.
  param([string]$Exe, [string[]]$ArgList, [switch]$Soft)
  $ErrorActionPreference = 'Continue'
  $out = & $Exe @ArgList 2>&1 | ForEach-Object { "$_" }
  $code = $LASTEXITCODE
  $text = ($out -join "`n")
  if ($code -ne 0 -and -not $Soft) { throw "$Exe $($ArgList -join ' ') failed (exit $code):`n$text" }
  return [pscustomobject]@{ Code = $code; Text = $text }
}

# ---- 1. devtunnel tool + sign-in ------------------------------------------------------
Step 'Checking the devtunnel tool'
if (-not (Get-Command devtunnel -ErrorAction SilentlyContinue)) {
  Write-Host '  Installing Microsoft Dev Tunnels (winget)...'
  & winget install -e --id Microsoft.devtunnel --accept-source-agreements --accept-package-agreements
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
  if (-not (Get-Command devtunnel -ErrorAction SilentlyContinue)) {
    throw 'devtunnel was installed but is not on PATH yet. Open a new PowerShell window and run this script again.'
  }
}
$who = Run devtunnel @('user', 'show') -Soft
if ($who.Text -notmatch 'Logged in as') {
  Write-Host '  Sign in with inder@ngxlab.in (a browser window opens)...'
  Run devtunnel @('user', 'login') | Out-Null
  $who = Run devtunnel @('user', 'show')
}
Write-Host "  $(($who.Text -split "`n")[0])"

# ---- 2. Persistent tunnel ---------------------------------------------------------------
Step "Setting up tunnel '$TunnelId' for port $Port"
$show = Run devtunnel @('show', $TunnelId) -Soft
if ($show.Code -ne 0) {
  $c = Run devtunnel @('create', $TunnelId, '-d', 'Hexaware Aura') -Soft
  if ($c.Code -ne 0) { throw "Couldn't create tunnel '$TunnelId' (the name may be taken). Run again with -TunnelId hexaware-aura-<something>.`n$($c.Text)" }
  Run devtunnel @('port', 'create', $TunnelId, '-p', "$Port", '--protocol', 'http') | Out-Null
  if ($Access -eq 'anonymous') { Run devtunnel @('access', 'create', $TunnelId, '--anonymous') | Out-Null }
  else { Run devtunnel @('access', 'create', $TunnelId, '--tenant') | Out-Null }
  Write-Host "  Created (access: $Access)."
  $show = Run devtunnel @('show', $TunnelId)
} else {
  Write-Host '  Tunnel already exists - reusing it.'
  if ($show.Text -notmatch "\b$Port\b") { Run devtunnel @('port', 'create', $TunnelId, '-p', "$Port", '--protocol', 'http') | Out-Null; $show = Run devtunnel @('show', $TunnelId) }
}

# The public address. Dev Tunnels gives a tunnel with a custom name a random host name
# (e.g. https://h330xcs8-3001.inc1.devtunnels.ms) that "devtunnel show" doesn't print; it
# appears as "Connect via browser" when hosting. It never changes for this tunnel, so it is
# saved in scripts\.tunnel-url after you confirm it once (-Url).
$urlFile = Join-Path $PSScriptRoot '.tunnel-url'
$url = $null
if ($Url) { $url = $Url.TrimEnd('/'); Set-Content -Path $urlFile -Value $url -Encoding ASCII }
elseif (Test-Path $urlFile) { $url = (Get-Content $urlFile -Raw).Trim() }
if (-not $url) {
$m = [regex]::Matches($show.Text, 'https://[a-z0-9-]+\.[a-z0-9]+\.devtunnels\.ms')
foreach ($x in $m) { if ($x.Value -match "-$Port\.") { $url = $x.Value; break } }
if (-not $url) {
  $id = [regex]::Match($show.Text, 'Tunnel ID\s*:\s*([a-z0-9-]+)\.([a-z0-9]+)')
  if ($id.Success) { $url = "https://$($id.Groups[1].Value)-$Port.$($id.Groups[2].Value).devtunnels.ms" }
}
}
$guessed = -not $Url -and -not (Test-Path $urlFile)
if (-not $url) { throw "Couldn't read the tunnel address from:`n$($show.Text)" }
Write-Host "  Address: $url" -ForegroundColor Green

# ---- 3. Build the app --------------------------------------------------------------------
Step 'Building the app (npm run build)'
if (-not (Test-Path 'node_modules')) { & npm install; if ($LASTEXITCODE -ne 0) { throw 'npm install failed' } }
& npm run build
if ($LASTEXITCODE -ne 0) { throw 'npm run build failed' }

# ---- 4. Aura's server on the port ---------------------------------------------------------
Step "Checking Aura's server on port $Port"
$up = $false
try { $up = (Invoke-WebRequest "http://localhost:$Port/api/config" -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200 } catch { }
if ($up) {
  Write-Host '  Already running (keep it running while publishing).'
} else {
  Write-Host "  Starting it in a new window (npm start)..."
  Start-Process powershell -ArgumentList '-NoExit', '-Command', "Set-Location '$root'; `$host.UI.RawUI.WindowTitle = 'Aura server'; npm start"
  for ($i = 0; $i -lt 20 -and -not $up; $i++) {
    Start-Sleep -Seconds 2
    try { $up = (Invoke-WebRequest "http://localhost:$Port/api/config" -UseBasicParsing -TimeoutSec 5).StatusCode -eq 200 } catch { }
  }
  if (-not $up) { throw "Aura's server didn't start on port $Port. Check the 'Aura server' window for errors." }
}

# ---- 5. Entra sign-in address -------------------------------------------------------------
Step "Adding $url as an Entra sign-in address"
$clientId = $null
foreach ($line in Get-Content '.env') { if ($line -match '^\s*ENTRA_CLIENT_ID\s*=\s*"?([^"\s]+)') { $clientId = $Matches[1] } }
$tenant = $null
foreach ($line in Get-Content '.env') { if ($line -match '^\s*ENTRA_TENANT_ID\s*=\s*"?([^"\s]+)') { $tenant = $Matches[1] } }
if (-not (Get-Command az -ErrorAction SilentlyContinue)) {
  Write-Host "  Azure CLI isn't installed, so add it by hand: Entra admin center > App registrations > Aura > Authentication > Single-page application > Add URI: $url" -ForegroundColor Yellow
} else {
  $acct = Run az.cmd @('account', 'show', '--output', 'json') -Soft
  if ($acct.Code -ne 0 -or $acct.Text -notmatch $tenant) {
    Run az.cmd @('login', '--tenant', $tenant, '--allow-no-subscriptions', '--output', 'none') | Out-Null
  }
  # az.cmd goes through cmd.exe, which mangles ( ) ? & in URLs, so look the app up by its object id
  # (plain characters only) instead of using an OData filter or key syntax.
  $objectId = (Run az.cmd @('ad', 'app', 'show', '--id', $clientId, '--query', 'id', '--output', 'tsv')).Text.Trim()
  $reg = (Run az.cmd @('rest', '--method', 'get', '--url', "https://graph.microsoft.com/v1.0/applications/$objectId", '--output', 'json')).Text | ConvertFrom-Json
  $uris = @($reg.spa.redirectUris)
  if ($uris -contains $url) {
    Write-Host '  Already registered.'
  } else {
    $body = @{ spa = @{ redirectUris = @(@($uris) + $url | Where-Object { $_ }) } } | ConvertTo-Json -Depth 4
    $bodyFile = Join-Path $env:TEMP "aura-spa-$([guid]::NewGuid()).json"
    Set-Content -Path $bodyFile -Value $body -Encoding UTF8
    try { Run az.cmd @('rest', '--method', 'patch', '--url', "https://graph.microsoft.com/v1.0/applications/$objectId", '--headers', 'Content-Type=application/json', '--body', "@$bodyFile") | Out-Null }
    finally { Remove-Item $bodyFile -Force -ErrorAction SilentlyContinue }
    Write-Host '  Added (existing addresses kept).'
  }
}

# ---- 6. Host ------------------------------------------------------------------------------
Write-Host "`nAura will be available at: $url" -ForegroundColor Green
if ($guessed) {
  Write-Host "Check the 'Connect via browser' line below. If its https://...-$Port... address differs from the one above," -ForegroundColor Yellow
  Write-Host "stop with Ctrl+C and run again with: .\scripts\publish-devtunnel.ps1 -Url <that address>" -ForegroundColor Yellow
}
Write-Host 'Open it on the other device in Edge, sign in, then ... > Apps > Install this site as an app.'
Write-Host 'Keep this window open. Ctrl+C stops publishing (Aura keeps running locally).' -ForegroundColor Yellow
& devtunnel host $TunnelId
