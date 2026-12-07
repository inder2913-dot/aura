# Aura self-heal: Fix Outlook (clear temporary files) - REMEDIATION (runs as the signed-in user)
# Closes classic Outlook, clears RoamCache (keeps the address autocomplete file) and the
# temporary attachments folder, then reopens Outlook if it was running. Mail is not touched.
$roam = Join-Path $env:LOCALAPPDATA 'Microsoft\Outlook\RoamCache'
$attach = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\INetCache\Content.Outlook'

$wasRunning = [bool](Get-Process -Name 'OUTLOOK' -ErrorAction SilentlyContinue)
if ($wasRunning) {
    Get-Process -Name 'OUTLOOK' -ErrorAction SilentlyContinue | ForEach-Object { try { [void]$_.CloseMainWindow() } catch {} }
    for ($i = 0; $i -lt 15 -and (Get-Process -Name 'OUTLOOK' -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Seconds 2 }
    Get-Process -Name 'OUTLOOK' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 3
}

$bytes = 0
if (Test-Path $roam) {
    Get-ChildItem -Path $roam -Recurse -Force -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notlike 'Stream_Autocomplete*' } |
        ForEach-Object { $bytes += $_.Length; Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }
}
if (Test-Path $attach) {
    $s = (Get-ChildItem -Path $attach -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
    if ($s) { $bytes += $s }
    Get-ChildItem -Path $attach -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
}

if ($wasRunning) {
    try { Start-Process 'outlook.exe' -ErrorAction Stop } catch {}
}
Write-Output ("Cleared about {0} MB of Outlook temporary files" -f [math]::Round($bytes / 1MB, 1))
exit 0
