# Desk BUDDy

Local voice-enabled AI companion running on Ubuntu with a Node.js/Express UI server (server.js), Ollama local inference, and a Python voice worker (listen_worker.py).

## Features
- **Single-command launcher (start-buddy.sh):** Starts server.js on port 3005 and listen_worker.py using .venv-listen, logging to logs/server.log and logs/worker.log.
- **Companion-name wake gating & UI sync:** Syncs Always Listening, companion name, and voice_turn chat bubbles over /api/state, /api/listen-mode, /api/worker-event, and SSE (/api/events).
- **Python 3.14 audio compatibility:** Decodes 16 kHz WAV buffers with wave + numpy (avoiding PyAV metadata_errors) and uses an RMS energy VAD fallback when torch.jit.load is unavailable.
- **Offline-first with optional Internet toggle:** Allow Internet off enforces a no-guess offline prompt; on enables live lookups such as wttr.in weather for Union City, NJ.
- **Desktop & app icon:** Uses assets/desk-buddy.png (512x512 thinking-face icon) via ~/.local/share/applications/desk-buddy.desktop.

## Quick Start
Run:
    cd ~/desk-buddy
    ./start-buddy.sh

Open http://127.0.0.1:3005 in your browser.

## Environment Overrides
- PORT (default: 3005)
- BUDDY_URL (default: http://127.0.0.1:3005)
- WHISPER_MODEL (default: tiny.en)
- USE_OWW (default: 0)
- OLLAMA_MODEL (default: llama3.2:latest)

## Desktop Launcher
Save to ~/.local/share/applications/desk-buddy.desktop:
    [Desktop Entry]
    Type=Application
    Name=Desk BUDDy
    Comment=Local AI Companion (Port 3005)
    Exec=bash -lc 'cd "$HOME/desk-buddy" && ./start-buddy.sh'
    Icon=/home/ozz-remote/desk-buddy/assets/desk-buddy.png
    Terminal=true
    Categories=Utility;AudioVideo;
