$ErrorActionPreference = "Continue"
$ProjectDir = "C:\Users\ozzbo\OneDrive\Desktop\Desk BUDDy"
Set-Location $ProjectDir

$env:OLLAMA_URL = if ($env:OLLAMA_URL) { $env:OLLAMA_URL } else { "http://127.0.0.1:11434" }
$env:PORT = if ($env:PORT) { $env:PORT } else { "3000" }

# 1. Start Ollama if installed and port 11434 isn't already responding
$ollamaCmd = Get-Command ollama -ErrorAction SilentlyContinue
if ($ollamaCmd) {
  $ollamaAlive = $false
  try {
    $r = Invoke-WebRequest -Uri "$($env:OLLAMA_URL)/api/tags" -TimeoutSec 2 -UseBasicParsing
    if ($r.StatusCode -eq 200) { $ollamaAlive = $true }
  } catch {}

  if (-not $ollamaAlive) {
    Write-Host "Starting Ollama service..." -ForegroundColor Cyan
    Start-Process -FilePath $ollamaCmd.Source -ArgumentList "serve" -WindowStyle Minimized
    Start-Sleep -Seconds 2
  } else {
    Write-Host "Ollama already running at $($env:OLLAMA_URL)" -ForegroundColor Green
  }
} else {
  Write-Host "Note: 'ollama' CLI not found in PATH. Using OLLAMA_URL=$($env:OLLAMA_URL)" -ForegroundColor Yellow
}

# 2. Launch Electron app
Write-Host "Starting companion window on http://127.0.0.1:$($env:PORT)..." -ForegroundColor Cyan
npx electron .

$workerPy = Join-Path $PSScriptRoot ".venv-listen\Scripts\python.exe"
$workerScript = Join-Path $PSScriptRoot "listen_worker.py"
if ((Test-Path $workerPy) -and (Test-Path $workerScript)) {
  Start-Process -FilePath $workerPy -ArgumentList $workerScript -WindowStyle Minimized
}
