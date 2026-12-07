# Aura self-heal: Fix Microsoft Teams (clear cache) - DETECTION (runs as the signed-in user)
# Covers new Teams (MSTeams package) and classic Teams.
# Exit 1 = cache worth clearing (remediation runs), exit 0 = nothing to do.
$thresholdMB = 50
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
Write-Output "Teams cache is $mb MB (below $thresholdMB MB)"
exit 0
