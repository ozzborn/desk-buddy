#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

echo "=== [1/6] Installing Ubuntu system dependencies ==="
sudo apt-get update
sudo apt-get install -y \
  git curl ca-certificates build-essential \
  python3 python3-pip python3-venv \
  portaudio19-dev libasound2-dev ffmpeg \
  libnotify4 libnss3 libxss1 libgbm1 libasound2t64 || true

echo "=== [2/6] Installing Node.js LTS (if missing) ==="
if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_lts.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi
echo "Node: $(node -v) | npm: $(npm -v)"

echo "=== [3/6] Installing Node dependencies ==="
npm install

echo "=== [4/6] Setting up Python venv (.venv-listen) ==="
python3 -m venv .venv-listen
source .venv-listen/bin/activate
pip install --upgrade pip
if [ -f requirements.txt ]; then
  pip install -r requirements.txt
else
  pip install openwakeword faster-whisper silero-vad sounddevice numpy requests
fi

echo "=== [5/6] Installing Ollama (if missing) ==="
if ! command -v ollama >/dev/null 2>&1; then
  curl -fsSL https://ollama.com/install.sh | sh
fi

echo "Pulling default model (llama3.2:latest)..."
ollama pull llama3.2:latest || true

echo "=== [6/6] Creating launcher (run-desk-buddy.sh) ==="
cat <<'EOF' > "$APP_DIR/run-desk-buddy.sh"
#!/usr/bin/env bash
set -euo pipefail
APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

if ! curl -sf http://127.0.0.1:11434/api/tags >/dev/null 2>&1; then
  nohup ollama serve >/tmp/ollama.log 2>&1 &
  sleep 2
fi

if [ -f "$APP_DIR/listen_worker.py" ] && [ -d "$APP_DIR/.venv-listen" ]; then
  source "$APP_DIR/.venv-listen/bin/activate"
  nohup python "$APP_DIR/listen_worker.py" >/tmp/desk-buddy-worker.log 2>&1 &
fi

node server.js
EOF
chmod +x "$APP_DIR/run-desk-buddy.sh"

echo "=== Done! Run ./run-desk-buddy.sh to start Desk BUDDy ==="