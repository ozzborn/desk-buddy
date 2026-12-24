#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

mkdir -p logs

PORT="${PORT:-3005}"
BUDDY_URL="${BUDDY_URL:-http://127.0.0.1:${PORT}}"
WHISPER_MODEL="${WHISPER_MODEL:-tiny.en}"
USE_OWW="${USE_OWW:-0}"
OLLAMA_MODEL="${OLLAMA_MODEL:-llama3.2:latest}"
VENV_PYTHON="${ROOT_DIR}/.venv-listen/bin/python"

if [[ ! -x "$VENV_PYTHON" ]]; then
  echo "Missing virtualenv python at $VENV_PYTHON" >&2
  exit 1
fi

SERVER_PID=""
WORKER_PID=""

cleanup() {
  echo ""
  echo "Stopping Desk BUDDy..."
  if [[ -n "$WORKER_PID" ]] && kill -0 "$WORKER_PID" 2>/dev/null; then
    kill "$WORKER_PID" 2>/dev/null || true
  fi
  if [[ -n "$SERVER_PID" ]] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
  fi
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

echo "Starting Desk BUDDy backend on ${BUDDY_URL}..."
PORT="$PORT" node server.js > logs/server.log 2>&1 &
SERVER_PID=$!

for _ in $(seq 1 30); do
  if curl -fsS "${BUDDY_URL}/api/state" >/dev/null 2>&1; then
    break
  fi
  sleep 0.25
done

echo "Starting listen_worker.py (Whisper=${WHISPER_MODEL}, USE_OWW=${USE_OWW})..."
WHISPER_MODEL="$WHISPER_MODEL" \
USE_OWW="$USE_OWW" \
BUDDY_URL="$BUDDY_URL" \
OLLAMA_MODEL="$OLLAMA_MODEL" \
  "$VENV_PYTHON" listen_worker.py > logs/worker.log 2>&1 &
WORKER_PID=$!

echo "Desk BUDDy running:"
echo "  UI:     ${BUDDY_URL}"
echo "  Logs:   logs/server.log | logs/worker.log"
echo "  Press Ctrl+C to stop both processes."

tail -n 20 -f logs/server.log logs/worker.log
