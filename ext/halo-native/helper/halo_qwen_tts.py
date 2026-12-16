#!/usr/bin/env python3
"""
Persistent warm MLX daemon for Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit (Apple Silicon).
Isolates our JSON-lines protocol on the original stdout fd and redirects Python/library
prints to stderr so third-party logs can never break IPC.
Pre-warms Metal kernels on startup so user requests synthesize in ~1-2 seconds at
highest native lossless 24 kHz PCM_16 WAV quality.
"""

import json
import os
import sys
import traceback

# Isolate protocol stdout BEFORE importing mlx_audio / transformers (which print to stdout!)
_PROTO_FD = os.dup(1)
_PROTO_OUT = os.fdopen(_PROTO_FD, "w", buffering=1, encoding="utf-8")
os.dup2(2, 1)
sys.stdout = sys.stderr

import numpy as np
import soundfile as sf


def emit(payload: dict):
    _PROTO_OUT.write(json.dumps(payload, ensure_ascii=False) + "\n")
    _PROTO_OUT.flush()


def load_tts_model(model_dir: str):
    from mlx_audio.tts.utils import load_model

    return load_model(model_dir)


def synthesize(model, text: str, voice: str, out_path: str, instruct: str | None = None, max_tokens: int | None = None):
    speaker = (voice or "Vivian").strip() or "Vivian"
    chunks = []
    sample_rate = getattr(model, "sample_rate", 24000) or 24000
    token_cap = max_tokens if max_tokens is not None else min(1536, max(256, len(text) * 20))

    if hasattr(model, "generate_custom_voice"):
        gen = model.generate_custom_voice(
            text=text,
            speaker=speaker,
            language="auto",
            instruct=instruct if instruct else None,
            max_tokens=token_cap,
            verbose=False,
        )
    else:
        gen = model.generate(
            text=text,
            voice=speaker,
            lang_code="auto",
            instruct=instruct if instruct else None,
            max_tokens=token_cap,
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


def warmup_metal(model):
    """Compiles Apple Silicon Metal kernels once on startup with a tiny 4-token pass."""
    try:
        gen = (
            model.generate_custom_voice(
                text="好",
                speaker="Vivian",
                language="auto",
                max_tokens=4,
                verbose=False,
            )
            if hasattr(model, "generate_custom_voice")
            else model.generate(
                text="好",
                voice="Vivian",
                lang_code="auto",
                max_tokens=4,
                verbose=False,
            )
        )
        for _ in gen:
            break
    except Exception:
        pass


def main():
    if len(sys.argv) < 2:
        emit({"ok": False, "error": "Missing model_dir argument"})
        sys.exit(2)

    model_dir = sys.argv[1]
    os.environ.setdefault("HF_HUB_OFFLINE", "1")
    os.environ.setdefault("TOKENIZERS_PARALLELISM", "false")

    try:
        model = load_tts_model(model_dir)
        warmup_metal(model)
    except Exception as exc:
        emit({"ok": False, "error": f"Failed to load Qwen3-TTS: {exc}"})
        sys.exit(3)

    emit({"ready": True})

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
                emit({"ok": False, "error": "Missing text or out path"})
                continue
            sr = synthesize(model, text, voice, out_path, instruct=instruct)
            emit({"ok": True, "wav": out_path, "sampleRate": sr})
        except Exception as exc:
            sys.stderr.write(traceback.format_exc() + "\n")
            sys.stderr.flush()
            emit({"ok": False, "error": str(exc)})


if __name__ == "__main__":
    main()
