# Aura self-heal: Fix Microsoft Teams (clear cache) - REMEDIATION (runs as the signed-in user)
# Closes Teams, clears its cache (new and classic Teams), then reopens new Teams if it was running.
$newTeams = Join-Path $env:LOCALAPPDATA 'Packages\MSTeams_8wekyb3d8bbwe\LocalCache\Microsoft\MSTeams'
$classic = Join-Path $env:APPDATA 'Microsoft\Teams'

$wasRunning = [bool](Get-Process -Name 'ms-teams' -ErrorAction SilentlyContinue)
$procs = Get-Process -Name 'ms-teams', 'Teams' -ErrorAction SilentlyContinue
if ($procs) {
    $procs | ForEach-Object { try { [void]$_.CloseMainWindow() } catch {} }
    Start-Sleep -Seconds 8
    Get-Process -Name 'ms-teams', 'Teams' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 3
}

$paths = @($newTeams)
foreach ($sub in @('application cache\cache', 'blob_storage', 'Cache', 'Code Cache', 'databases', 'GPUCache', 'IndexedDB', 'Local Storage', 'tmp')) {
    $paths += (Join-Path $classic $sub)
}
$bytes = 0
foreach ($p in $paths) {
    if (Test-Path $p) {
        $s = (Get-ChildItem -Path $p -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
        if ($s) { $bytes += $s }
        Get-ChildItem -Path $p -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
    }
}

if ($wasRunning) {
    try { Start-Process 'shell:AppsFolder\MSTeams_8wekyb3d8bbwe!MSTeams' -ErrorAction Stop } catch {}
}
$msg = "Cleared about {0} MB of Teams cache" -f [math]::Round($bytes / 1MB, 1)
$markerDir = Join-Path $env:LOCALAPPDATA 'HexawareAura'
New-Item -ItemType Directory -Path $markerDir -Force -ErrorAction SilentlyContinue | Out-Null
Set-Content -Path (Join-Path $markerDir 'teams-cleared.txt') -Value $msg -ErrorAction SilentlyContinue
Write-Output $msg
exit 0
