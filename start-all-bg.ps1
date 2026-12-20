$ErrorActionPreference = "Stop"

$buddyDir = "C:\Users\ozzbo\OneDrive\Desktop\Desk BUDDy"
$orpheusDir = "C:\Users\ozzbo\OneDrive\Desktop\Orpheus-FastAPI"
$orpheusPy = Join-Path $orpheusDir "venv\Scripts\python.exe"
$orpheusApp = Join-Path $orpheusDir "app.py"
$orpheusLog = Join-Path $orpheusDir "orpheus-bg.log"
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"

if (-not (Test-Path $orpheusPy)) {
throw "Orpheus venv python not found at $orpheusPy"
}

$port5005 = Get-NetTCPConnection -LocalPort 5005 -ErrorAction SilentlyContinue
if (-not $port5005) {
$proc = Start-Process -FilePath $orpheusPy `
-ArgumentList $orpheusApp `
-WorkingDirectory $orpheusDir `
-RedirectStandardOutput $orpheusLog `
-RedirectStandardError (Join-Path $orpheusDir "orpheus-bg-err.log") `
-WindowStyle Hidden `
-PassThru
Write-Host "Started Orpheus-FastAPI in background (PID $($proc.Id)) on port 5005." -ForegroundColor Green
} else {
Write-Host "Orpheus-FastAPI already listening on port 5005." -ForegroundColor Yellow
}

Set-Location $buddyDir
& ".\start-companion.cmd"
