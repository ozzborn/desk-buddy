param(
[Parameter(Mandatory=$true)][string]$Port,
[string]$FirmwareDir = ".\firmware\xiaozhi-s3-154",
[switch]$MonitorOnly
)
$ErrorActionPreference = "Stop"
if (-not (Get-Command esptool -ErrorAction SilentlyContinue)) {
python -m pip install -U esptool
}
if (-not $MonitorOnly) {
esptool --chip esp32s3 --port $Port --baud 460800 --before default-reset --after hard-reset write-flash -z `
0x0     "$FirmwareDir\bootloader.bin" `
0x8000  "$FirmwareDir\partition-table.bin" `
0x10000 "$FirmwareDir\xiaozhi.bin"
}
python -m serial.tools.miniterm $Port 115200
