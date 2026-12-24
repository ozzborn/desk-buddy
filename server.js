const fs = require("fs");
const path = require("path");
const http = require("http");
const { execFile } = require("child_process");
const express = require("express");
const { WebSocketServer } = require("ws");

const app = express();
const PORT = process.env.PORT || 3005;
const OLLAMA_URL = process.env.OLLAMA_URL || "http://127.0.0.1:11434";
const publicDir = path.join(__dirname, "public");
const logsDir = path.join(__dirname, "logs");
const errorLogPath = path.join(logsDir, "error-log.json");

if (!fs.existsSync(publicDir)) fs.mkdirSync(publicDir, { recursive: true });
if (!fs.existsSync(logsDir)) fs.mkdirSync(logsDir, { recursive: true });

function readErrorLog() {
  try {
    if (!fs.existsSync(errorLogPath)) return [];
    const raw = fs.readFileSync(errorLogPath, "utf8");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

function appendErrorLog(entry) {
  const list = readErrorLog();
  const record = {
    id: `err_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    source: entry.source || "backend",
    severity: entry.severity || "error",
    message: entry.message || "Unknown error",
    details: entry.details || null
  };
  list.push(record);
  const trimmed = list.slice(-250);
  fs.writeFileSync(errorLogPath, JSON.stringify(trimmed, null, 2), "utf8");
  return record;
}

process.on("uncaughtException", (err) => {
  appendErrorLog({ source: "uncaughtException", message: err.message, details: err.stack });
});

process.on("unhandledRejection", (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason);
  const stack = reason instanceof Error ? reason.stack : null;
  appendErrorLog({ source: "unhandledRejection", message: msg, details: stack });
});

app.use(express.json({ limit: "10mb" }));
app.use(express.static(publicDir));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });

let kokoroInstance = null;
let kokoroLoading = null;

async function getKokoroTts() {
  if (kokoroInstance) return kokoroInstance;
  if (!kokoroLoading) {
    kokoroLoading = (async () => {
      const { KokoroTTS } = await import("kokoro-js");
      kokoroInstance = await KokoroTTS.from_pretrained("onnx-community/Kokoro-82M-v1.0-ONNX", {
        dtype: "q8",
        device: "cpu"
      });
      return kokoroInstance;
    })().catch((err) => {
      kokoroLoading = null;
      appendErrorLog({ source: "kokoro_init", message: err.message });
      throw err;
    });
  }
  return kokoroLoading;
}

const KOKORO_VOICES = [
  { id: "af_heart", label: "Kokoro: Heart (US Female - Warm)" },
  { id: "af_bella", label: "Kokoro: Bella (US Female - Clear)" },
  { id: "am_michael", label: "Kokoro: Michael (US Male - Calm)" },
  { id: "am_adam", label: "Kokoro: Adam (US Male - Deep)" },
  { id: "bf_emma", label: "Kokoro: Emma (UK Female)" },
  { id: "bm_george", label: "Kokoro: George (UK Male)" }
];

let currentState = {
  companionName: "Call",
  cameraActive: false,
  speakerActive: false
};

function broadcast(payload) {
  const msg = JSON.stringify(payload);
  for (const client of wss.clients) {
    if (client.readyState === 1) {
      client.send(msg);
    }
  }
}

app.get("/api/status", async (req, res) => {
  try {
    const tagsRes = await fetch(`${OLLAMA_URL}/api/tags`);
    if (!tagsRes.ok) {
      const errRec = appendErrorLog({
        source: "ollama_status",
        message: `Ollama returned HTTP ${tagsRes.status}`,
        details: { url: OLLAMA_URL }
      });
      return res.status(502).json({ ollamaOnline: false, error: errRec.message, state: currentState });
    }
    const tagsData = await tagsRes.json();
    res.json({
      ollamaOnline: true,
      models: (tagsData.models || []).map((m) => m.name),
      state: currentState
    });
  } catch (err) {
    const errRec = appendErrorLog({
      source: "ollama_status",
      message: `Cannot reach Ollama at ${OLLAMA_URL}: ${err.message}`,
      details: { url: OLLAMA_URL, cause: err.cause ? String(err.cause) : null }
    });
    res.status(503).json({
      ollamaOnline: false,
      error: errRec.message,
      state: currentState
    });
  }
});

app.get("/api/error-log", (req, res) => {
  res.json({
    file: "logs/error-log.json",
    count: readErrorLog().length,
    errors: readErrorLog()
  });
});

app.post("/api/error-log", (req, res) => {
  const { source, severity, message, details } = req.body || {};
  const record = appendErrorLog({ source, severity, message, details });
  res.status(201).json({ ok: true, entry: record });
});

app.delete("/api/error-log", (req, res) => {
  fs.writeFileSync(errorLogPath, "[]", "utf8");
  res.json({ ok: true, count: 0, errors: [] });
});

app.get("/api/kokoro-voices", async (req, res) => {
  let dynamicIds = null;
  try {
    if (kokoroInstance && typeof kokoroInstance.list_voices === "function") {
      const listed = await kokoroInstance.list_voices();
      if (Array.isArray(listed) && listed.length > 0) {
        dynamicIds = listed;
      } else if (listed && typeof listed === "object") {
        dynamicIds = Object.keys(listed);
      }
    }
  } catch (_) {}

  const labelMap = new Map(KOKORO_VOICES.map((v) => [v.id, v.label]));
  const voicesOut = dynamicIds
    ? dynamicIds.map((id) => ({
        id: String(id),
        label: labelMap.get(String(id)) || ("Kokoro: " + String(id))
      }))
    : KOKORO_VOICES;

  res.json({ voices: voicesOut });
});

app.get("/api/voices", (req, res) => {
  const psScript =
    "Add-Type -AssemblyName System.Speech; " +
    "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer; " +
    "$items = @($synth.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo | Select-Object Name, Culture, Gender, Age }); " +
    "ConvertTo-Json -InputObject $items -Compress";

  if (process.platform !== "win32") {
    return res.json({ kokoroVoices: KOKORO_VOICES, voices: [] });
  }
  execFile("powershell.exe", ["-NoProfile", "-Command", psScript], (err, stdout) => {
    let sapiList = [];
    if (!err) {
      try {
        const parsed = JSON.parse(stdout || "[]");
        sapiList = (Array.isArray(parsed) ? parsed : (parsed ? [parsed] : [])).filter(Boolean);
      } catch (_) {}
    }
    res.json({ kokoroVoices: KOKORO_VOICES, voices: sapiList });
  });
});

app.post("/api/config", (req, res) => {
  const { companionName, cameraActive, speakerActive } = req.body || {};
  if (typeof companionName === "string" && companionName.trim()) {
    currentState.companionName = companionName.trim().slice(0, 40);
  }
  if (typeof cameraActive === "boolean") {
    currentState.cameraActive = cameraActive;
  }
  if (typeof speakerActive === "boolean") {
    currentState.speakerActive = speakerActive;
  }
  broadcast({ type: "state_update", state: currentState });
  res.json({ ok: true, state: currentState });
});

app.post("/api/speak", async (req, res) => {
  const { text, rate = -1, speed = 1.0, voiceName = "af_heart" } = req.body || {};
  if (!text || !String(text).trim()) {
    return res.status(400).json({ error: "Text is required" });
  }
  const clean = String(text).replace(/[\r\n]+/g, " ").trim().slice(0, 1200);
  
let activeTtsProc = null;
function stopActiveTts() {
  if (activeTtsProc && !activeTtsProc.killed) {
    try { activeTtsProc.kill("SIGTERM"); } catch {}
  }
  activeTtsProc = null;
}

function playAudioFile(filePath, psFallbackCmd, cb) {
  stopActiveTts();
  if (process.platform === "win32") {
    activeTtsProc = execFile("powershell.exe", ["-NoProfile", "-Command", psFallbackCmd], (err) => {
      activeTtsProc = null;
      cb(err);
    });
    return;
  }
  const players = [
    ["ffplay", ["-nodisp", "-autoexit", "-loglevel", "quiet", filePath]],
    ["paplay", [filePath]],
    ["aplay", ["-q", filePath]]
  ];
  const tryNext = (idx) => {
    if (idx >= players.length) return cb(new Error("No Linux audio player (ffplay/paplay/aplay) succeeded"));
    const [bin, args] = players[idx];
    activeTtsProc = execFile(bin, args, (err) => {
      activeTtsProc = null;
      if (err && idx + 1 < players.length) return tryNext(idx + 1);
      cb(err);
    });
  };
  tryNext(0);
}

const outWav = path.join(logsDir, "kokoro_out.wav");
  const isKokoroVoice = KOKORO_VOICES.some((v) => v.id === voiceName) || !voiceName;

  currentState.speakerActive = true;
  broadcast({ type: "state_update", state: currentState });

  if (isKokoroVoice) {
    try {
      const tts = await getKokoroTts();
      const chosenVoice = KOKORO_VOICES.some((v) => v.id === voiceName) ? voiceName : "af_heart";
      const audio = await tts.generate(clean, {
        voice: chosenVoice,
        speed: Math.max(0.7, Math.min(1.3, Number(speed) || 1.0))
      });
      await audio.save(outWav);

      const tPlayStart = Date.now();
      const psPlay = `(New-Object Media.SoundPlayer '${outWav.replace(/'/g, "''")}').PlaySync();`;
      playAudioFile(outWav, psPlay, (playErr) => {
        currentState.speakerActive = false;
        broadcast({ type: "state_update", state: currentState });
        if (playErr) {
          appendErrorLog({ source: "kokoro_play", message: playErr.message });
          return res.status(500).json({ error: playErr.message });
        }
        res.json({ ok: true, engine: "kokoro", voice: chosenVoice });
      });
      return;
    } catch (kokoroErr) {
      appendErrorLog({ source: "kokoro_speak", message: kokoroErr.message });
    }
  }

  const safeText = clean.replace(/'/g, "''");
  const safeVoice = String(voiceName || "").replace(/'/g, "''").slice(0, 120);
  const clampedRate = Math.max(-5, Math.min(5, Number(rate)));
  const selectVoiceLine = safeVoice && !isKokoroVoice ? `try { $s.SelectVoice('${safeVoice}') } catch {} ` : "";
  const psSapi =
    "Add-Type -AssemblyName System.Speech; " +
    "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; " +
    selectVoiceLine +
    `$s.Rate = ${Number.isFinite(clampedRate) ? clampedRate : -1}; ` +
    `$s.Speak('${safeText}');`;

  playAudioFile(outWav, psSapi, (err) => {
    currentState.speakerActive = false;
    broadcast({ type: "state_update", state: currentState });
    if (err) {
      appendErrorLog({ source: "windows_speak", message: err.message });
      return res.status(500).json({ error: err.message });
    }
    res.json({ ok: true, engine: "sapi" });
  });
});

app.post("/api/transcribe", (req, res) => {
  const { audioBase64, mimeType = "audio/webm" } = req.body || {};
  if (!audioBase64 || typeof audioBase64 !== "string") {
    return res.status(400).json({ error: "No audio data received" });
  }

  const ext = mimeType.includes("ogg") ? "ogg" : mimeType.includes("wav") ? "wav" : "webm";
  const audioPath = path.join(logsDir, `mic_capture.${ext}`);
  const wavPath = path.join(logsDir, "mic_capture_16k.wav");

  try {
    fs.writeFileSync(audioPath, Buffer.from(audioBase64, "base64"));
  } catch (err) {
    appendErrorLog({ source: "transcribe_write", message: err.message });
    return res.status(500).json({ error: err.message });
  }

  const garvussBin = "C:\\Users\\ozzbo\\OneDrive\\Desktop\\GarvussProject\\bin";
  const ffmpegCandidates = [
    path.join(__dirname, "tts", "ffmpeg.exe"),
    path.join(garvussBin, "ffmpeg.exe"),
    "/usr/bin/ffmpeg",
    "/usr/local/bin/ffmpeg",
    "ffmpeg"
  ];
  const ffmpegExe = ffmpegCandidates.find((p) => p === "ffmpeg" || fs.existsSync(p));

  const whisperCandidates = [
    path.join(__dirname, "tts", "whisper-cli.exe"),
    path.join(__dirname, "tts", "whisper.exe"),
    path.join(garvussBin, "whisper-cli.exe"),
    path.join(garvussBin, "whisper.exe")
  ];
  const whisperExe = whisperCandidates.find((p) => fs.existsSync(p));

  const convertToWav = (cb) => {
    if (ext === "wav") return cb(null, audioPath);
    if (!ffmpegExe) {
      return cb(new Error("ffmpeg.exe not found in tts/ or GarvussProject/bin"));
    }
    execFile(ffmpegExe, ["-y", "-i", audioPath, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wavPath], (err) => {
      if (err) return cb(err);
      cb(null, wavPath);
    });
  };

  convertToWav((convErr, readyAudio) => {
    if (convErr) {
      appendErrorLog({ source: "ffmpeg_convert", message: convErr.message });
      return res.json({
        text: "",
        note: `Saved ${ext} audio. Put ffmpeg.exe in tts/ to convert to WAV for offline Whisper.`
      });
    }

    if (whisperExe) {
      const modelCandidates = [
        path.join(__dirname, "tts", "ggml-base.en.bin"),
        path.join(__dirname, "tts", "ggml-tiny.en.bin"),
        path.join(garvussBin, "ggml-base.en.bin")
      ];
      const modelPath = modelCandidates.find((p) => fs.existsSync(p));
      const args = modelPath ? ["-m", modelPath, "-f", readyAudio, "-nt"] : ["-f", readyAudio, "-nt"];
      execFile(whisperExe, args, (err, stdout) => {
        if (err) {
          appendErrorLog({ source: "whisper_cli", message: err.message });
          return res.status(500).json({ error: err.message });
        }
        const transcript = String(stdout || "").replace(/\s+/g, " ").trim();
        res.json({ text: transcript });
      });
      return;
    }

    const pyScript = [
      "import sys",
      "p = sys.argv[1]",
      "try:",
      "    from faster_whisper import WhisperModel",
      "    m = WhisperModel('base.en', device='cpu', compute_type='int8')",
      "    import wave, numpy as np",
      "    with wave.open(p, 'rb') as wf:",
      "        audio = np.frombuffer(wf.readframes(wf.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0",
      "    segs, _ = m.transcribe(audio)",
      "    print(' '.join(s.text.strip() for s in segs).strip())",
      "except Exception:",
      "    import whisper",
      "    m = whisper.load_model('base.en')",
      "    r = m.transcribe(p, fp16=False)",
      "    print(r.get('text', '').strip())"
    ].join("\n");

    const venvPython = path.join(__dirname, ".venv-listen", "bin", "python");
    const pythonBin = process.platform === "win32"
      ? "python"
      : (fs.existsSync(venvPython) ? venvPython : "python3");
    execFile(pythonBin, ["-c", pyScript, readyAudio], (pyErr, stdout) => {
      if (pyErr) {
        appendErrorLog({ source: "python_whisper", message: pyErr.message });
        return res.json({
          text: "",
          note: "Converted to WAV, but no local Whisper binary or Python whisper package was found."
        });
      }
      const transcript = String(stdout || "").replace(/\s+/g, " ").trim();
      res.json({ text: transcript });
    });
  });
});

async function buildChatContext(message) {
  const conciseRule = "Reply in 1-2 concise sentences suitable for spoken audio.";
  if (!buddyRuntimeState.internetAccess) {
    return {
      system: `${conciseRule} You are running strictly OFFLINE with no internet access. Never guess or fabricate current weather, live time, stock prices, news, or real-time facts; explicitly say you cannot check live data while offline.`,
      extraContext: "",
    };
  }
  const parts = [];
  if (/\b(time|what time|clock)\b/i.test(message)) {
    parts.push(`Local system time: ${new Date().toLocaleString("en-US", { timeZone: "America/New_York" })} EST`);
  }
  if (/\b(weather|forecast|temperature|storm|snow|rain)\b/i.test(message)) {
    try {
      const r = await fetch("https://wttr.in/Union+City+NJ?format=j1", { signal: AbortSignal.timeout(4000) });
      if (r.ok) {
        const j = await r.json();
        const cur = j?.current_condition?.[0];
        if (cur) {
          parts.push(`Union City, NJ weather: ${cur.temp_F}F (feels like ${cur.FeelsLikeF}F), ${cur.weatherDesc?.[0]?.value || "unknown"}`);
        }
      }
    } catch {}
  }
  return {
    system: `${conciseRule} Internet access is ENABLED for this request. Use only the provided live context for current time or weather.`,
    extraContext: parts.length ? `Live context:\n${parts.join("\n")}` : "",
  };
}

app.post("/api/chat", async (req, res) => {
  const { message, model = "llama3.2", imageBase64, companionName } = req.body || {};
  if (!message || !message.trim()) {
    return res.status(400).json({ error: "Message is required" });
  }
  if (typeof companionName === "string" && companionName.trim()) {
    currentState.companionName = companionName.trim().slice(0, 40);
  }

  const userMsg = { role: "user", content: message.trim() };
  if (imageBase64) {
    userMsg.images = [imageBase64];
  }

  const systemPrompt =
    `You are ${currentState.companionName}, a calm, natural, conversational local desktop AI companion. ` +
    "Speak in short, clear, natural sentences that sound great read aloud.";

  try {
    const ollamaRes = await fetch(`${OLLAMA_URL}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        stream: false,
        messages: [
          { role: "system", content: systemPrompt },
          userMsg
        ]
      })
    });

    if (!ollamaRes.ok) {
      const errText = await ollamaRes.text();
      appendErrorLog({
        source: "ollama_chat",
        message: `Ollama chat HTTP ${ollamaRes.status}: ${errText.slice(0, 300)}`,
        details: { model, url: OLLAMA_URL }
      });
      return res.status(502).json({ error: `Ollama error: ${errText}` });
    }

    const data = await ollamaRes.json();
    const reply = (data?.message?.content || "").trim();
    broadcast({ type: "ai_reply", reply, state: currentState });
    res.json({ reply, state: currentState });
  } catch (err) {
    appendErrorLog({
      source: "ollama_chat",
      message: `Chat fetch failed (${OLLAMA_URL}): ${err.message}`,
      details: { model, url: OLLAMA_URL }
    });
    res.status(500).json({ error: err.message });
  }
});

// Automated diagnostic suite for backend, log file, and Ollama reachability
app.get("/api/test-suite", async (req, res) => {
  const results = [];

  // Test 1: Error log read/write integrity
  try {
    const logs = readErrorLog();
    results.push({ name: "Error Log JSON Store", passed: Array.isArray(logs), detail: `${logs.length} stored entries in logs/error-log.json` });
  } catch (err) {
    results.push({ name: "Error Log JSON Store", passed: false, detail: err.message });
  }

  // Test 2: Companion config state
  results.push({
    name: "Companion Name State",
    passed: Boolean(currentState.companionName),
    detail: `Active companion name: "${currentState.companionName}"`
  });

  // Test 3: Local Ollama reachability
  try {
    const tagsRes = await fetch(`${OLLAMA_URL}/api/tags`);
    const data = await tagsRes.json();
    const models = (data.models || []).map((m) => m.name);
    results.push({
      name: "Ollama Local Endpoint (11434)",
      passed: tagsRes.ok,
      detail: tagsRes.ok ? `Online (${models.length} model(s): ${models.join(", ") || "none"})` : `HTTP ${tagsRes.status}`
    });
  } catch (err) {
    results.push({
      name: "Ollama Local Endpoint (11434)",
      passed: false,
      detail: `Unreachable at ${OLLAMA_URL}: ${err.message}`
    });
  }

  res.json({
    passedAll: results.every((r) => r.passed),
    timestamp: new Date().toISOString(),
    results
  });
});

wss.on("connection", (socket) => {
  socket.send(JSON.stringify({ type: "state_update", state: currentState }));
});


const sseClients = new Set();
function broadcastEvent(event, payload) {
  const msg = "event: " + event + "\ndata: " + JSON.stringify(payload) + "\n\n";
  for (const res of sseClients) {
    try { res.write(msg); } catch (_) { sseClients.delete(res); }
  }
}
app.get("/api/events", (req, res) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Connection", "keep-alive");
  res.flushHeaders?.();
  sseClients.add(res);
  req.on("close", () => sseClients.delete(res));
});
let buddyRuntimeState = {
  alwaysListening: false,
  internetAccess: false,
  companionName: "call",
  speaking: false,
  idlePaused: false
};

app.get("/api/state", (req, res) => {
  res.json(buddyRuntimeState);
});

app.post("/api/listen-mode", (req, res) => {
  if (typeof req.body?.internetAccess === "boolean") {
    buddyRuntimeState.internetAccess = req.body.internetAccess;
  }
  if (typeof req.body?.alwaysListening === "boolean") {
    buddyRuntimeState.alwaysListening = req.body.alwaysListening;
  }
  if (typeof req.body?.companionName === "string" && req.body.companionName.trim()) {
    buddyRuntimeState.companionName = req.body.companionName.trim().toLowerCase();
  }
  res.json({ ok: true, state: buddyRuntimeState });
});

app.post("/api/interrupt", (req, res) => {
  stopActiveTts();
  if (typeof broadcast === "function") {
    try { broadcast("barge_in", { reason: req.body?.reason || "voice" }); } catch {}
  }
  res.json({ ok: true, interrupted: true });
});

app.post("/api/worker-event", express.json(), (req, res) => {
  const { event = "transcript", data = {} } = req.body || {};
  broadcastEvent(event, data);
  res.json({ ok: true });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`Backend running at http://127.0.0.1:${PORT} (Ollama: ${OLLAMA_URL})`);
});


server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.log(`Port ${PORT} already in use; reusing existing backend.`);
    return;
  }
  throw err;
});










app.post("/api/client-log", (req, res) => {
  const { source = "ui_event", severity = "info", message = "", details = null } = req.body || {};
  const rec = appendErrorLog({ source, severity, message, details });
  res.json({ ok: true, entry: rec });
});

app.get("/api/orpheus-log", (req, res) => {
  const logPath = "C:\\Users\\ozzbo\\OneDrive\\Desktop\\Orpheus-FastAPI\\orpheus-bg-err.log";
  try {
    if (!fs.existsSync(logPath)) {
      return res.json({ ok: false, log: "orpheus-bg-err.log not found at " + logPath });
    }
    const content = fs.readFileSync(logPath, "utf8");
    const lines = content.split(/\r?\n/).slice(-120).join("\n");
    res.json({ ok: true, log: lines });
  } catch (err) {
    res.status(500).json({ ok: false, log: err.message });
  }
});
