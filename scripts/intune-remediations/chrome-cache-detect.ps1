# Aura self-heal: Clear Chrome browser cache - DETECTION (runs as the signed-in user)
# Exit 1 = cache worth clearing (remediation runs), exit 0 = nothing to do.
$thresholdMB = 50
$root = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'
if (-not (Test-Path $root)) { Write-Output 'Chrome not installed for this user'; exit 0 }
$paths = @()
Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -eq 'Default' -or $_.Name -like 'Profile *' } |
    ForEach-Object {
        foreach ($sub in @('Cache', 'Code Cache', 'GPUCache', 'Service Worker\CacheStorage')) {
            $p = Join-Path $_.FullName $sub
            if (Test-Path $p) { $paths += $p }
        }
    }
$bytes = 0
foreach ($p in $paths) {
    $s = (Get-ChildItem -Path $p -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
    if ($s) { $bytes += $s }
}
$mb = [math]::Round($bytes / 1MB, 1)
if ($mb -ge $thresholdMB) { Write-Output "Chrome cache is $mb MB"; exit 1 }
Write-Output "Chrome cache is $mb MB (below $thresholdMB MB)"
exit 0
