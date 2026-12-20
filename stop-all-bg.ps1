$buddyDir = "C:\Users\ozzbo\OneDrive\Desktop\Desk BUDDy"
Set-Location $buddyDir
if (Test-Path ".\stop-companion.cmd") {
& ".\stop-companion.cmd"
}

$conns = Get-NetTCPConnection -LocalPort 5005 -ErrorAction SilentlyContinue
if ($conns) {
$pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique
foreach ($procId in $pids) {
if ($procId -and $procId -ne 0) {
  Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
}
}
}

Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | Where-Object {
$_.CommandLine -and (
$_.CommandLine -like "*Orpheus-FastAPI*app.py*" -or
$_.CommandLine -like "*Orpheus-FastAPI*uvicorn*"
)
} | ForEach-Object {
Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}

Write-Host "Stopped Desk BUDDy and Orpheus-FastAPI background processes." -ForegroundColor Green
