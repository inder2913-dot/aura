# Aura self-heal: Free up space (clear temporary files) - REMEDIATION (runs as the signed-in user)
# Deletes files older than 2 days from the user's TEMP folder. Files in use are skipped.
$cutoff = (Get-Date).AddDays(-2)
$temp = $env:TEMP
if (-not (Test-Path $temp)) { Write-Output 'TEMP folder not found'; exit 0 }
$bytes = 0
$count = 0
Get-ChildItem -Path $temp -Recurse -Force -File -ErrorAction SilentlyContinue |
    Where-Object { $_.LastWriteTime -lt $cutoff } |
    ForEach-Object {
        $len = $_.Length
        try { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction Stop; $bytes += $len; $count++ } catch {}
    }
# Remove folders left empty
Get-ChildItem -Path $temp -Recurse -Force -Directory -ErrorAction SilentlyContinue |
    Sort-Object { $_.FullName.Length } -Descending |
    Where-Object { -not (Get-ChildItem -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue) } |
    ForEach-Object { Remove-Item -LiteralPath $_.FullName -Force -ErrorAction SilentlyContinue }
$msg = "Deleted {0} old temporary files ({1} MB)" -f $count, [math]::Round($bytes / 1MB, 1)
$markerDir = Join-Path $env:LOCALAPPDATA 'HexawareAura'
New-Item -ItemType Directory -Path $markerDir -Force -ErrorAction SilentlyContinue | Out-Null
Set-Content -Path (Join-Path $markerDir 'temp-files-cleared.txt') -Value $msg -ErrorAction SilentlyContinue
Write-Output $msg
exit 0
