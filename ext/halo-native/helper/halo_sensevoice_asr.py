#!/usr/bin/env python3
"""
Persistent low-latency local SenseVoice-Small int8 ASR daemon for Halo.
Protocol (identical to halo-qwen-asr):
  Startup -> prints "READY\n"
  Request -> "PCM <byte_len>\n" + <byte_len raw 16kHz mono signed 16-bit LE PCM bytes>
  Response -> JSON line: {"ok": true, "text": "..."}\n
  Shutdown -> "QUIT\n"
"""

import json
import os
import re
import sys


_TAG_RE = re.compile(r"<\|[^|>]+\|>")


def clean_sensevoice_text(raw: str) -> str:
    if not raw:
        return ""
    cleaned = _TAG_RE.sub("", raw)
    return " ".join(cleaned.split()).strip()


def main() -> int:
    if len(sys.argv) < 2:
        sys.stderr.write("Usage: halo_sensevoice_asr.py <model_dir> [num_threads]\n")
        return 2

    model_dir = sys.argv[1]
    num_threads = 4
    if len(sys.argv) >= 3:
        try:
            num_threads = max(1, min(8, int(sys.argv[2])))
        except ValueError:
            num_threads = 4

    model_path = os.path.join(model_dir, "model.int8.onnx")
    tokens_path = os.path.join(model_dir, "tokens.txt")

    try:
        import numpy as np
        import sherpa_onnx
    except Exception as exc:
        sys.stdout.write(json.dumps({"ok": False, "error": f"sherpa-onnx import failed: {exc}"}) + "\n")
        sys.stdout.flush()
        return 1

    try:
        recognizer = sherpa_onnx.OfflineRecognizer.from_sense_voice(
            model=model_path,
            tokens=tokens_path,
            num_threads=num_threads,
            use_itn=True,
            language="auto",
            provider="cpu",
            debug=False,
        )
    except Exception as exc:
        sys.stdout.write(json.dumps({"ok": False, "error": f"SenseVoice load failed: {exc}"}) + "\n")
        sys.stdout.flush()
        return 1

    sys.stdout.write("READY\n")
    sys.stdout.flush()

    stdin_buf = sys.stdin.buffer
    while True:
        header_raw = stdin_buf.readline()
        if not header_raw:
            break
        header = header_raw.decode("utf-8", errors="replace").strip()
        if not header:
            continue
        if header == "QUIT":
            break
        if not header.startswith("PCM "):
            sys.stdout.write(json.dumps({"ok": False, "error": f"Invalid header: {header}"}) + "\n")
            sys.stdout.flush()
            continue

        try:
            nbytes = int(header[4:].strip())
        except ValueError:
            sys.stdout.write(json.dumps({"ok": False, "error": "Invalid PCM length"}) + "\n")
            sys.stdout.flush()
            continue

        if nbytes <= 0 or nbytes > 64 * 1024 * 1024:
            sys.stdout.write(json.dumps({"ok": True, "text": ""}) + "\n")
            sys.stdout.flush()
            continue

        chunks = []
        remaining = nbytes
        while remaining > 0:
            part = stdin_buf.read(remaining)
            if not part:
                break
            chunks.append(part)
            remaining -= len(part)
        pcm_bytes = b"".join(chunks)
        if len(pcm_bytes) < 320:
            sys.stdout.write(json.dumps({"ok": True, "text": ""}) + "\n")
            sys.stdout.flush()
            continue

        try:
            samples = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0
            stream = recognizer.create_stream()
            stream.accept_waveform(16000, samples)
            recognizer.decode_stream(stream)
            text = clean_sensevoice_text(getattr(stream.result, "text", "") or "")
            sys.stdout.write(json.dumps({"ok": True, "text": text}, ensure_ascii=False) + "\n")
            sys.stdout.flush()
        except Exception as exc:
            sys.stdout.write(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False) + "\n")
            sys.stdout.flush()

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
