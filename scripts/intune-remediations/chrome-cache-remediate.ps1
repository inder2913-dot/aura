# Aura self-heal: Clear Chrome browser cache - REMEDIATION (runs as the signed-in user)
# Closes Chrome, then deletes cache folders only. Bookmarks, passwords, history and cookies are kept.
$root = Join-Path $env:LOCALAPPDATA 'Google\Chrome\User Data'
if (-not (Test-Path $root)) { Write-Output 'Chrome not installed for this user'; exit 0 }

$procs = Get-Process -Name 'chrome' -ErrorAction SilentlyContinue
if ($procs) {
    $procs | ForEach-Object { try { [void]$_.CloseMainWindow() } catch {} }
    Start-Sleep -Seconds 8
    Get-Process -Name 'chrome' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Seconds 2
}

$bytes = 0
Get-ChildItem -Path $root -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -eq 'Default' -or $_.Name -like 'Profile *' } |
    ForEach-Object {
        foreach ($sub in @('Cache', 'Code Cache', 'GPUCache', 'Service Worker\CacheStorage')) {
            $p = Join-Path $_.FullName $sub
            if (Test-Path $p) {
                $s = (Get-ChildItem -Path $p -Recurse -Force -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
                if ($s) { $bytes += $s }
                Get-ChildItem -Path $p -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
            }
        }
    }
Write-Output ("Cleared about {0} MB of Chrome cache" -f [math]::Round($bytes / 1MB, 1))
exit 0
