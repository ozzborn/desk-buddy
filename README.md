# Desk BUDDy

Local voice-activated AI companion with Electron, Express/SSE, and Ollama.

## Ports & Services
- Desk BUDDy Backend & UI: http://127.0.0.1:3005 (avoids Open WebUI on 3000)
- Ollama: http://127.0.0.1:11434

## Ubuntu Setup
1. chmod +x install-ubuntu.sh run-desk-buddy.sh && ./install-ubuntu.sh
2. sudo chown root:root node_modules/electron/dist/chrome-sandbox && sudo chmod 4755 node_modules/electron/dist/chrome-sandbox
3. Confirm ffmpeg is installed (/usr/bin/ffmpeg) and pull a model (e.g., ollama pull llama3.2:latest).

## Run & Verify
- Start: cd ~/desk-buddy && npm run dev
- Status: curl -s http://127.0.0.1:3005/api/status
- Wake-word test: curl -s -X POST http://127.0.0.1:3005/api/worker-event -H "Content-Type: application/json" -d '{"text":"David hello"}'
