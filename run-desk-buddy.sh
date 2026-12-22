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
