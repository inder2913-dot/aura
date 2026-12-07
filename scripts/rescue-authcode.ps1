# Creates a GoTo Rescue API authcode and saves it to .env as RESCUE_AUTHCODE.
# Aura uses it to show the live status of a support session (getSession_v3).
# The password is asked for securely, sent only to GoTo Rescue, and never shown or saved.
# Run from the hexaware-aura folder:
#   powershell -ExecutionPolicy Bypass -File scripts\rescue-authcode.ps1

$ErrorActionPreference = 'Stop'
$envPath = Join-Path $PSScriptRoot '..\.env'
if (-not (Test-Path $envPath)) { Write-Host "No .env found at $envPath"; exit 1 }

$email = Read-Host 'GoTo Rescue admin email'
$secure = Read-Host 'Password (not shown)' -AsSecureString
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
try {
  $plain = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  $resp = Invoke-WebRequest -UseBasicParsing -Method Post -Uri 'https://secure.logmeinrescue.com/API/requestAuthCode.aspx' -Body @{ email = $email; pwd = $plain }
} finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  $plain = $null
}

$text = "$($resp.Content)".Trim()
if ($text -notmatch '^OK\s*AUTHCODE:\s*(\S+)') {
  # Show only the status word (e.g. INVALID), never the full response.
  Write-Host "GoTo Rescue did not return an authcode: $(($text -split '[\s:]')[0])"
  exit 1
}
$code = $matches[1]

$lines = [System.Collections.Generic.List[string]](Get-Content $envPath)
$i = $lines.FindIndex({ param($l) $l -match '^\s*RESCUE_AUTHCODE\s*=' })
if ($i -ge 0) { $lines[$i] = "RESCUE_AUTHCODE=$code" } else { $lines.Add("RESCUE_AUTHCODE=$code") }
# UTF-8 without BOM, so the first line of .env still reads correctly.
[IO.File]::WriteAllLines((Resolve-Path $envPath), $lines)
Write-Host 'Done. RESCUE_AUTHCODE saved to .env (not shown). Restart Aura: Ctrl+C, then npm run dev.'
