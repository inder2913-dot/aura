# Aura self-heal: Fix Outlook (clear temporary files) - DETECTION (runs as the signed-in user)
# Classic Outlook: RoamCache (except the address autocomplete file) and the temporary attachments folder.
# Exit 1 = files to clear (remediation runs), exit 0 = nothing to do.
# Threshold is 1 MB so a click in Aura always clears them.
$thresholdMB = 1
# Just cleared (the check Intune runs straight after clearing): the app may already have rebuilt
# some cache or a few locked files remain, so report the clear instead of failing it.
$marker = Join-Path $env:LOCALAPPDATA 'HexawareAura\outlook-cleared.txt'
if ((Test-Path $marker) -and ((Get-Date) - (Get-Item $marker).LastWriteTime).TotalMinutes -lt 10) {
    Write-Output ("Cleared just now: " + (Get-Content $marker -Raw).Trim()); exit 0
}
$roam = Join-Path $env:LOCALAPPDATA 'Microsoft\Outlook\RoamCache'
$attach = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\INetCache\Content.Outlook'
if (-not (Test-Path $roam) -and -not (Test-Path $attach)) { Write-Output 'Outlook cache not found'; exit 0 }
$bytes = 0
if (Test-Path $roam) {
    $s = (Get-ChildItem -Path $roam -Recurse -Force -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notlike 'Stream_Autocomplete*' } | Measure-Object -Property Length -Sum).Sum
    if ($s) { $bytes += $s }
}
if (Test-Path $attach) {
    $s = (Get-ChildItem -Path $attach -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
    if ($s) { $bytes += $s }
}
$mb = [math]::Round($bytes / 1MB, 1)
if ($mb -ge $thresholdMB) { Write-Output "Outlook temporary files are $mb MB"; exit 1 }
Write-Output "Outlook temporary files are $mb MB (nothing to clear)"
exit 0
