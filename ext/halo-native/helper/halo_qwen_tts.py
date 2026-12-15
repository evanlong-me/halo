#!/usr/bin/env python3
"""
Persistent warm MLX daemon for Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit (Apple Silicon).
Reads newline-delimited JSON requests on stdin:
  {"text": "...", "voice": "Vivian", "out": "/tmp/halo_tts_xxx.wav", "instruct": "..."}
Writes newline-delimited JSON responses on stdout:
  {"ok": true, "wav": "/tmp/halo_tts_xxx.wav", "sampleRate": 24000}
Outputs lossless highest-quality native 24 kHz PCM_16 WAV.
Exits cleanly on stdin EOF.
"""

import json
import os
import sys
import traceback

import numpy as np
import soundfile as sf


def load_tts_model(model_dir: str):
    from mlx_audio.tts.utils import load_model

    return load_model(model_dir)


def synthesize(model, text: str, voice: str, out_path: str, instruct: str | None = None):
    speaker = (voice or "Vivian").strip() or "Vivian"
    chunks = []
    sample_rate = getattr(model, "sample_rate", 24000) or 24000

    if hasattr(model, "generate_custom_voice"):
        gen = model.generate_custom_voice(
            text=text,
            speaker=speaker,
            language="auto",
            instruct=instruct if instruct else None,
            verbose=False,
        )
    else:
        gen = model.generate(
            text=text,
            voice=speaker,
            lang_code="auto",
            instruct=instruct if instruct else None,
            verbose=False,
        )

    for result in gen:
        audio = getattr(result, "audio", None)
        if audio is None:
            continue
        arr = np.asarray(audio, dtype=np.float32).reshape(-1)
        if arr.size > 0:
            chunks.append(arr)
        sr = getattr(result, "sample_rate", None)
        if sr:
            sample_rate = int(sr)

    if not chunks:
        raise RuntimeError("Qwen3-TTS generated empty audio")

    full_audio = np.concatenate(chunks) if len(chunks) > 1 else chunks[0]
    full_audio = np.clip(full_audio, -1.0, 1.0)
    # Highest native lossless WAV quality (PCM_16 @ native 24 kHz)
    sf.write(out_path, full_audio, sample_rate, subtype="PCM_16")
    return sample_rate


def main():
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "error": "Missing model_dir argument"}), flush=True)
        sys.exit(2)

    model_dir = sys.argv[1]
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

    try:
        model = load_tts_model(model_dir)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": f"Failed to load Qwen3-TTS: {exc}"}), flush=True)
        sys.exit(3)

    print(json.dumps({"ready": True}), flush=True)

    for raw in sys.stdin:
        line = raw.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            if req.get("cmd") == "quit":
                break
            text = str(req.get("text", "")).strip()
            voice = str(req.get("voice", "Vivian")).strip() or "Vivian"
            out_path = str(req.get("out", "")).strip()
            instruct = req.get("instruct")
            if not text or not out_path:
                print(json.dumps({"ok": False, "error": "Missing text or out path"}), flush=True)
                continue
            sr = synthesize(model, text, voice, out_path, instruct=instruct)
            print(json.dumps({"ok": True, "wav": out_path, "sampleRate": sr}), flush=True)
        except Exception as exc:
            err_msg = f"{exc}"
            sys.stderr.write(traceback.format_exc() + "\n")
            sys.stderr.flush()
            print(json.dumps({"ok": False, "error": err_msg}), flush=True)


if __name__ == "__main__":
    main()
