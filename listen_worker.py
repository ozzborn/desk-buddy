import io
import os
import time
import wave
import numpy as np
import requests
import sounddevice as sd
import torch
from faster_whisper import WhisperModel
from openwakeword.model import Model as WakeModel
from silero_vad import load_silero_vad

SAMPLE_RATE = 16000
FRAME_SAMPLES = 1280  # 80ms @ 16kHz for openWakeWord
WAKE_THRESHOLD = float(os.getenv("WAKE_THRESHOLD", "0.55"))
SILENCE_SEC = float(os.getenv("SILENCE_SEC", "1.2"))
MAX_UTT_SEC = float(os.getenv("MAX_UTT_SEC", "15.0"))
REFRACTORY_SEC = float(os.getenv("REFRACTORY_SEC", "2.0"))
BACKEND_URL = os.getenv("BUDDY_URL", "http://127.0.0.1:3005")
WHISPER_MODEL = os.getenv("WHISPER_MODEL", "base.en")
WAKE_NAME = os.getenv("WAKE_NAME", "").strip().lower()
USE_OWW = os.getenv("USE_OWW", "1") == "1"

def to_wav_bytes(pcm_int16: np.ndarray) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SAMPLE_RATE)
        wf.writeframes(pcm_int16.tobytes())
    return buf.getvalue()


def get_buddy_config() -> tuple[bool, str]:
    try:
        r = requests.get(f"{BACKEND_URL}/api/state", timeout=0.4)
        if r.ok:
            data = r.json()
            name = str(data.get("companionName") or data.get("name") or WAKE_NAME).strip().lower()
            always = bool(data.get("alwaysListening", True))
            return always, name
    except Exception:
        pass
    return True, WAKE_NAME

def is_buddy_speaking() -> bool:
    try:
        r = requests.get(f"{BACKEND_URL}/api/state", timeout=0.4)
        if r.ok:
            data = r.json()
            return bool(data.get("speaking") or data.get("idlePaused"))
    except Exception:
        pass
    return False


def _wav_bytes_to_float32_16k(wav_bytes: bytes) -> np.ndarray:
    import io, wave
    with wave.open(io.BytesIO(wav_bytes), "rb") as wf:
        sr = wf.getframerate()
        ch = wf.getnchannels()
        frames = wf.readframes(wf.getnframes())
    audio = np.frombuffer(frames, dtype=np.int16).astype(np.float32) / 32768.0
    if ch > 1:
        audio = audio.reshape(-1, ch).mean(axis=1)
    if sr != SAMPLE_RATE and audio.size > 0:
        new_len = int(round(audio.size * SAMPLE_RATE / sr))
        x_old = np.linspace(0.0, 1.0, num=audio.size, endpoint=False)
        x_new = np.linspace(0.0, 1.0, num=new_len, endpoint=False)
        audio = np.interp(x_new, x_old, audio).astype(np.float32)
    return audio

def main():
    wake = WakeModel(vad_threshold=0.4)
    try:
        vad = load_silero_vad()
        use_torch_vad = True
    except AttributeError:
        vad = None
        use_torch_vad = False
        print("[listen_worker] torch.jit.load unavailable; using RMS energy VAD fallback.")
    stt = WhisperModel(WHISPER_MODEL, device="cpu", compute_type="int8")

    state = "IDLE"  # IDLE -> RECORDING
    speech_buf = []
    silence_accum = 0.0
    utt_start = 0.0
    cooldown_until = 0.0

    print(f"[listen_worker] Ready. Posting to {BACKEND_URL} with Whisper={WHISPER_MODEL}")

    with sd.InputStream(
        samplerate=SAMPLE_RATE,
        channels=1,
        dtype="int16",
        blocksize=FRAME_SAMPLES,
    ) as stream:
        while True:
            frame, _ = stream.read(FRAME_SAMPLES)
            pcm = frame[:, 0]
            now = time.monotonic()

            audio_f32 = pcm.astype(np.float32) / 32768.0
            if use_torch_vad:
                vad_prob = float(vad(torch.from_numpy(audio_f32), SAMPLE_RATE).item())
            else:
                rms = float(np.sqrt(np.mean(audio_f32 * audio_f32))) if audio_f32.size else 0.0
                vad_prob = min(1.0, rms * 18.0)

            if is_buddy_speaking():
                if vad_prob >= 0.65:
                    barge_frames = locals().get("barge_frames", 0) + 1
                else:
                    barge_frames = 0
                if barge_frames >= 4:  # ~320ms of sustained speech
                    barge_frames = 0
                    try:
                        requests.post(f"{BACKEND_URL}/api/interrupt", json={"reason": "vad_barge_in"}, timeout=0.5)
                    except Exception:
                        pass
                    state = "RECORDING"
                    speech_buf = [pcm]
                    silence_accum = 0.0
                    utt_start = now
                    print("[listen_worker] Barge-in detected; interrupting TTS and recording...")
                continue
            barge_frames = 0

            if state == "IDLE":
                if now < cooldown_until:
                    continue
                preds = wake.predict(pcm)
                hit = max(preds.values(), default=0.0)
                if hit >= WAKE_THRESHOLD and vad_prob >= 0.4:
                    state = "RECORDING"
                    speech_buf = [pcm]
                    silence_accum = 0.0
                    utt_start = now
                    print(f"[listen_worker] Wake hit ({hit:.2f}); recording...")
            else:
                speech_buf.append(pcm)
                frame_dur = FRAME_SAMPLES / SAMPLE_RATE
                if vad_prob < 0.35:
                    silence_accum += frame_dur
                else:
                    silence_accum = 0.0

                if silence_accum >= SILENCE_SEC or (now - utt_start) >= MAX_UTT_SEC:
                    full_pcm = np.concatenate(speech_buf)
                    speech_buf.clear()
                    silence_accum = 0.0
                    state = "IDLE"
                    cooldown_until = now + REFRACTORY_SEC

                    wav_bytes = to_wav_bytes(full_pcm)
                    segments, _ = stt.transcribe(
            _wav_bytes_to_float32_16k(wav_bytes),
                        beam_size=3,
                        vad_filter=True,
                    )
                    text = " ".join(s.text.strip() for s in segments).strip()
                    print(f"[listen_worker] Transcript: {text!r}")
                    if text:
                        try:
                            # 1. Notify UI via SSE (/api/worker-event)
                            requests.post(
                                f"{BACKEND_URL}/api/worker-event",
                                json={"event": "transcript", "data": {"text": text, "source": "wake_worker"}},
                                timeout=3,
                            )
                            # 2. Send to Ollama via /api/chat and print the reply
                            r = requests.post(
                                f"{BACKEND_URL}/api/chat",
                                json={"message": text, "model": os.getenv("OLLAMA_MODEL", "llama3.2:latest"), "source": "wake_worker"},
                                timeout=60,
                            )
                            print(f"[listen_worker] /api/chat -> {r.status_code}")
                            if r.ok:
                                reply = (r.json().get("reply") or "").strip()
                                print(f"[listen_worker] Reply: {reply!r}")
                                if reply:
                                    requests.post(
                                        f"{BACKEND_URL}/api/worker-event",
                                        json={"event": "voice_turn", "data": {"user": text, "reply": reply}},
                                        timeout=3,
                                    )
                                    requests.post(
                                        f"{BACKEND_URL}/api/speak",
                                        json={"text": reply},
                                        timeout=60,
                                    )
                            else:
                                print(f"[listen_worker] /api/chat error: {r.text[:300]}")
                        except Exception as exc:
                            print(f"[listen_worker] Post failed: {exc}")

if __name__ == "__main__":
    main()
