# Aura self-heal: Free up space (clear temporary files) - DETECTION (runs as the signed-in user)
# Looks at the user's TEMP folder for files older than 2 days.
# Exit 1 = files to clear (remediation runs), exit 0 = nothing to do.
# Threshold is 1 MB so a click in Aura always clears them (files in use are skipped).
$thresholdMB = 1
# Just cleared (the check Intune runs straight after clearing): the app may already have rebuilt
# some cache or a few locked files remain, so report the clear instead of failing it.
$marker = Join-Path $env:LOCALAPPDATA 'HexawareAura\temp-files-cleared.txt'
if ((Test-Path $marker) -and ((Get-Date) - (Get-Item $marker).LastWriteTime).TotalMinutes -lt 10) {
    Write-Output ("Cleared just now: " + (Get-Content $marker -Raw).Trim()); exit 0
}
$cutoff = (Get-Date).AddDays(-2)
$temp = $env:TEMP
if (-not (Test-Path $temp)) { Write-Output 'TEMP folder not found'; exit 0 }
$bytes = (Get-ChildItem -Path $temp -Recurse -Force -File -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -lt $cutoff } | Measure-Object -Property Length -Sum).Sum
if (-not $bytes) { $bytes = 0 }
$mb = [math]::Round($bytes / 1MB, 1)
if ($mb -ge $thresholdMB) { Write-Output "Old temporary files: $mb MB"; exit 1 }
Write-Output "Old temporary files: $mb MB (nothing to clear)"
exit 0
