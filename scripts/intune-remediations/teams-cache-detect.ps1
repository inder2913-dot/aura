# Aura self-heal: Fix Microsoft Teams (clear cache) - DETECTION (runs as the signed-in user)
# Covers new Teams (MSTeams package) and classic Teams.
# Exit 1 = cache to clear (remediation runs), exit 0 = nothing to do.
# Threshold is 1 MB so a click in Aura always clears the cache.
$thresholdMB = 1
# Just cleared (the check Intune runs straight after clearing): the app may already have rebuilt
# some cache or a few locked files remain, so report the clear instead of failing it.
$marker = Join-Path $env:LOCALAPPDATA 'HexawareAura\teams-cleared.txt'
if ((Test-Path $marker) -and ((Get-Date) - (Get-Item $marker).LastWriteTime).TotalMinutes -lt 10) {
    Write-Output ("Cleared just now: " + (Get-Content $marker -Raw).Trim()); exit 0
}
$paths = @(
    (Join-Path $env:LOCALAPPDATA 'Packages\MSTeams_8wekyb3d8bbwe\LocalCache\Microsoft\MSTeams')
)
$classic = Join-Path $env:APPDATA 'Microsoft\Teams'
foreach ($sub in @('application cache\cache', 'blob_storage', 'Cache', 'Code Cache', 'databases', 'GPUCache', 'IndexedDB', 'Local Storage', 'tmp')) {
    $paths += (Join-Path $classic $sub)
}
$bytes = 0
$found = $false
foreach ($p in $paths) {
    if (Test-Path $p) {
        $found = $true
        $s = (Get-ChildItem -Path $p -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
        if ($s) { $bytes += $s }
    }
}
if (-not $found) { Write-Output 'Teams cache not found'; exit 0 }
$mb = [math]::Round($bytes / 1MB, 1)
if ($mb -ge $thresholdMB) { Write-Output "Teams cache is $mb MB"; exit 1 }
Write-Output "Teams cache is $mb MB (nothing to clear)"
exit 0
