# Aura self-heal: Free up space (clear temporary files) - DETECTION (runs as the signed-in user)
# Looks at the user's TEMP folder for files older than 2 days.
# Exit 1 = worth clearing (remediation runs), exit 0 = nothing to do.
$thresholdMB = 200
$cutoff = (Get-Date).AddDays(-2)
$temp = $env:TEMP
if (-not (Test-Path $temp)) { Write-Output 'TEMP folder not found'; exit 0 }
$bytes = (Get-ChildItem -Path $temp -Recurse -Force -File -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -lt $cutoff } | Measure-Object -Property Length -Sum).Sum
if (-not $bytes) { $bytes = 0 }
$mb = [math]::Round($bytes / 1MB, 1)
if ($mb -ge $thresholdMB) { Write-Output "Old temporary files: $mb MB"; exit 1 }
Write-Output "Old temporary files: $mb MB (below $thresholdMB MB)"
exit 0
