#!/usr/bin/env python3
"""
Persistent warm MLX streaming daemon for Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit (Apple Silicon).

Performance optimizations:
- Pins MLX Metal wired memory limit to max_recommended_working_set_size for peak GPU bandwidth.
- Pre-warms talker, code_predictor, AND streaming speech_tokenizer decoder kernels on startup.
- True chunked streaming synthesis (`stream=True, streaming_interval=0.6`) piped directly as
  base64 PCM16 mono chunks into Halo's native AVAudioEngine daemon (`halo-audio-out`) — zero
  WAV disk I/O and ~0.55s Time-To-First-Audio (15x+ faster than batch WAV + afplay).
- Smart sentence splitting keeps KV cache small and latency low on long replies.
- Background stdin reader enables immediate mid-stream cancellation (`{"cmd":"cancel"}`).
"""

import base64
import json
import os
import re
import sys
import threading
import traceback

# Isolate protocol stdout BEFORE importing mlx_audio / transformers (which may print to stdout!)
_PROTO_FD = os.dup(1)
_PROTO_OUT = os.fdopen(_PROTO_FD, "w", buffering=1, encoding="utf-8")
os.dup2(2, 1)
sys.stdout = sys.stderr

import numpy as np
import soundfile as sf

_EMIT_LOCK = threading.Lock()


def emit(payload: dict):
    line = json.dumps(payload, ensure_ascii=False) + "\n"
    with _EMIT_LOCK:
        _PROTO_OUT.write(line)
        _PROTO_OUT.flush()


def configure_metal_wired_limit():
    """Raise MLX Metal wired memory limit to recommended max for peak Apple Silicon throughput."""
    try:
        import mlx.core as mx

        if hasattr(mx, "set_wired_limit") and hasattr(mx, "device_info"):
            info = mx.device_info()
            limit = info.get("max_recommended_working_set_size")
            if limit:
                mx.set_wired_limit(int(limit))
    except Exception:
        pass


def load_tts_model(model_dir: str):
    configure_metal_wired_limit()
    from mlx_audio.tts.utils import load_model

    return load_model(model_dir)


def detect_language(text: str) -> str:
    """Fast Unicode language detector matching Qwen3-TTS codec_language_id keys."""
    if re.search(r"[\u3040-\u30ff]", text):
        return "japanese"
    if re.search(r"[\uac00-\ud7af]", text):
        return "korean"
    if re.search(r"[\u4e00-\u9fff]", text):
        return "chinese"
    if re.search(r"[A-Za-z]", text):
        return "english"
    return "auto"


def split_sentences(text: str, max_chars: int = 140) -> list[str]:
    """Splits long utterances on natural punctuation so first-audio starts fast and KV cache stays compact."""
    cleaned = re.sub(r"\s+", " ", text).strip()
    if not cleaned:
        return []
    if len(cleaned) <= max_chars:
        return [cleaned]

    # Split on strong sentence boundaries while keeping trailing punctuation attached
    raw_parts = re.split(r"(?<=[。！？!?\.])\s*", cleaned)
    segments: list[str] = []
    for part in raw_parts:
        part = part.strip()
        if not part:
            continue
        if len(part) <= max_chars:
            segments.append(part)
            continue
        # Further split long clauses on commas/semicolons
        sub_parts = re.split(r"(?<=[，；,;：:])\s*", part)
        buf = ""
        for sp in sub_parts:
            sp = sp.strip()
            if not sp:
                continue
            if not buf:
                buf = sp
            elif len(buf) + len(sp) <= max_chars:
                buf = f"{buf}{sp}"
            else:
                segments.append(buf)
                buf = sp
        if buf:
            segments.append(buf)

    # Merge tiny trailing fragments (< 8 chars) with previous segment to avoid awkward pauses
    merged: list[str] = []
    for seg in segments:
        if merged and len(seg) < 8 and len(merged[-1]) + len(seg) <= max_chars + 12:
            merged[-1] = f"{merged[-1]}{seg}"
        else:
            merged.append(seg)
    return merged


def _make_generator(
    model,
    text: str,
    speaker: str,
    language: str,
    instruct: str | None,
    max_tokens: int,
    stream: bool,
    streaming_interval: float = 0.6,
):
    if hasattr(model, "generate_custom_voice"):
        return model.generate_custom_voice(
            text=text,
            speaker=speaker,
            language=language,
            instruct=instruct if instruct else None,
            max_tokens=max_tokens,
            stream=stream,
            streaming_interval=streaming_interval,
            verbose=False,
        )
    return model.generate(
        text=text,
        voice=speaker,
        lang_code=language,
        instruct=instruct if instruct else None,
        max_tokens=max_tokens,
        stream=stream,
        streaming_interval=streaming_interval,
        verbose=False,
    )


def synthesize_stream(
    model,
    req_id: int,
    turn_id: int,
    text: str,
    voice: str,
    instruct: str | None,
    cancel_event: threading.Event,
):
    speaker = (voice or "Vivian").strip() or "Vivian"
    default_sr = int(getattr(model, "sample_rate", 24000) or 24000)
    segments = split_sentences(text)
    if not segments:
        emit({"reqId": req_id, "turnId": turn_id, "done": True, "cancelled": False})
        return

    emitted_any = False
    cancelled = False

    for seg in segments:
        if cancel_event.is_set():
            cancelled = True
            break
        lang = detect_language(seg)
        token_cap = min(1280, max(160, len(seg) * 18))
        # Short conversational lead-ins use crisp 0.55s streaming chunks for minimal Time-To-First-Audio
        # so spoken guidance starts in sync with desktop cursor actions; longer prose uses wider chunks
        # to eliminate redundant speech_tokenizer decoder overlap overhead.
        if len(seg) <= 28:
            interval = 0.55
        elif len(seg) <= 60:
            interval = 0.95
        else:
            interval = 1.60
        gen = _make_generator(
            model=model,
            text=seg,
            speaker=speaker,
            language=lang,
            instruct=instruct,
            max_tokens=token_cap,
            stream=True,
            streaming_interval=interval,
        )
        for result in gen:
            if cancel_event.is_set():
                cancelled = True
                break
            audio = getattr(result, "audio", None)
            if audio is None:
                continue
            arr = np.asarray(audio, dtype=np.float32).reshape(-1)
            if arr.size == 0:
                continue
            sr = int(getattr(result, "sample_rate", None) or default_sr)
            pcm16 = np.clip(arr * 32767.0, -32768.0, 32767.0).astype("<i2")
            b64 = base64.b64encode(pcm16.tobytes()).decode("ascii")
            emitted_any = True
            emit(
                {
                    "reqId": req_id,
                    "turnId": turn_id,
                    "chunk": b64,
                    "sampleRate": sr,
                    "samples": int(pcm16.size),
                }
            )
        if cancelled:
            break

    if not emitted_any and not cancelled:
        emit({"reqId": req_id, "turnId": turn_id, "ok": False, "error": "Qwen3-TTS generated empty audio"})
    else:
        emit({"reqId": req_id, "turnId": turn_id, "done": True, "cancelled": cancelled})


def synthesize_wav(
    model,
    text: str,
    voice: str,
    out_path: str,
    instruct: str | None = None,
    max_tokens: int | None = None,
):
    speaker = (voice or "Vivian").strip() or "Vivian"
    chunks = []
    sample_rate = int(getattr(model, "sample_rate", 24000) or 24000)
    token_cap = max_tokens if max_tokens is not None else min(1536, max(256, len(text) * 20))
    lang = detect_language(text)

    gen = _make_generator(
        model=model,
        text=text,
        speaker=speaker,
        language=lang,
        instruct=instruct,
        max_tokens=token_cap,
        stream=False,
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
    sf.write(out_path, full_audio, sample_rate, subtype="PCM_16")
    return sample_rate


def warmup_metal(model):
    """Pre-compiles Metal kernels for talker, code_predictor, AND streaming speech decoder."""
    try:
        gen = _make_generator(
            model=model,
            text="好",
            speaker="Vivian",
            language="chinese",
            instruct=None,
            max_tokens=8,
            stream=True,
            streaming_interval=1.8,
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

    state_cond = threading.Condition()
    cancel_event = threading.Event()
    pending_req: list[dict | None] = []
    active_turn_id: int = -1
    should_quit = False

    def stdin_reader():
        nonlocal should_quit, active_turn_id
        for raw in sys.stdin:
            line = raw.strip()
            if not line:
                continue
            try:
                req = json.loads(line)
            except Exception as exc:
                emit({"ok": False, "error": f"Invalid JSON request: {exc}"})
                continue

            cmd = req.get("cmd")
            with state_cond:
                if cmd == "quit":
                    should_quit = True
                    active_turn_id = -1
                    cancel_event.set()
                    pending_req.clear()
                    state_cond.notify_all()
                    return
                if cmd == "cancel":
                    req_turn = req.get("turnId")
                    if req_turn is None or int(req_turn) == active_turn_id:
                        active_turn_id = -1
                        cancel_event.set()
                        pending_req.clear()
                        state_cond.notify_all()
                    continue
                if cmd == "enqueue":
                    turn_id = int(req.get("turnId", 0) or 0)
                    if turn_id != active_turn_id:
                        active_turn_id = turn_id
                        cancel_event.set()
                        pending_req.clear()
                    pending_req.append(req)
                    state_cond.notify_all()
                    continue
                # Default / immediate speak: preempts any stale queued or active synthesis
                active_turn_id = int(req.get("turnId", 0) or 0)
                cancel_event.set()
                pending_req.clear()
                pending_req.append(req)
                state_cond.notify_all()

        with state_cond:
            should_quit = True
            active_turn_id = -1
            cancel_event.set()
            state_cond.notify_all()

    reader_thread = threading.Thread(target=stdin_reader, daemon=True)
    reader_thread.start()

    completed_since_gc = 0
    while True:
        with state_cond:
            while not pending_req and not should_quit:
                if completed_since_gc >= 4:
                    completed_since_gc = 0
                    try:
                        import mlx.core as mx

                        if hasattr(mx, "clear_cache"):
                            mx.clear_cache()
                        elif hasattr(mx, "metal") and hasattr(mx.metal, "clear_cache"):
                            mx.metal.clear_cache()
                    except Exception:
                        pass
                state_cond.wait()
            if should_quit and not pending_req:
                break
            req = pending_req.pop(0)
            req_turn = int(req.get("turnId", 0) or 0) if req is not None else -1
            if req is not None and active_turn_id > 0 and req_turn > 0 and req_turn != active_turn_id:
                continue
            if req is not None:
                cancel_event.clear()

        if req is None:
            continue

        req_id = int(req.get("reqId", 0) or 0)
        turn_id = int(req.get("turnId", 0) or 0)
        try:
            text = str(req.get("text", "")).strip()
            voice = str(req.get("voice", "Vivian")).strip() or "Vivian"
            instruct = req.get("instruct")
            stream_mode = bool(req.get("stream", False))

            if stream_mode:
                if not text:
                    emit({"reqId": req_id, "turnId": turn_id, "done": True, "cancelled": False})
                    continue
                synthesize_stream(
                    model=model,
                    req_id=req_id,
                    turn_id=turn_id,
                    text=text,
                    voice=voice,
                    instruct=instruct,
                    cancel_event=cancel_event,
                )
            else:
                out_path = str(req.get("out", "")).strip()
                if not text or not out_path:
                    emit({"reqId": req_id, "turnId": turn_id, "ok": False, "error": "Missing text or out path"})
                    continue
                sr = synthesize_wav(model, text, voice, out_path, instruct=instruct)
                emit({"reqId": req_id, "turnId": turn_id, "ok": True, "wav": out_path, "sampleRate": sr})
        except Exception as exc:
            sys.stderr.write(traceback.format_exc() + "\n")
            sys.stderr.flush()
            emit({"reqId": req_id, "turnId": turn_id, "ok": False, "error": str(exc)})
        finally:
            completed_since_gc += 1


if __name__ == "__main__":
    main()
