import { registerVoiceStopHook } from "../voice";
import { liveCtx } from "./state";
import type { LiveSpeechBeatScheduler } from "./beat-scheduler";

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LOOKUP = new Uint8Array(256).fill(255);
for (let i = 0; i < B64_CHARS.length; i++) {
  B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;
}

export function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, "");
  if (!clean) return new Uint8Array(0);
  const pad = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const outLen = (clean.length * 3) / 4 - pad;
  const out = new Uint8Array(outLen);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_LOOKUP[clean.charCodeAt(i)] ?? 0;
    const b = B64_LOOKUP[clean.charCodeAt(i + 1)] ?? 0;
    const c = B64_LOOKUP[clean.charCodeAt(i + 2)] ?? 0;
    const d = B64_LOOKUP[clean.charCodeAt(i + 3)] ?? 0;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (p < outLen) out[p++] = (triple >> 16) & 0xff;
    if (p < outLen) out[p++] = (triple >> 8) & 0xff;
    if (p < outLen) out[p++] = triple & 0xff;
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += B64_CHARS[(triple >> 18) & 0x3f];
    out += B64_CHARS[(triple >> 12) & 0x3f];
    out += i + 1 < bytes.length ? B64_CHARS[(triple >> 6) & 0x3f] : "=";
    out += i + 2 < bytes.length ? B64_CHARS[triple & 0x3f] : "=";
  }
  return out;
}

export function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}


export interface LocalAudioTelemetrySnapshot {
  speaking: boolean;
  ttsInFlight: boolean;
  bufferedMs: number;
}

export const activeSpeechSchedulers = new Set<LiveSpeechBeatScheduler>();

export function notifyActiveSpeechSchedulers(snapshot: LocalAudioTelemetrySnapshot): void {
  for (const scheduler of activeSpeechSchedulers) {
    scheduler.onAudioTelemetry(snapshot);
  }
}

export function hasScheduledLocalSpeech(): boolean {
  for (const scheduler of activeSpeechSchedulers) {
    if (scheduler.hasPendingWork()) return true;
  }
  return false;
}

export function getLocalSpeechProgressSignature(): string {
  let pendingTotal = 0;
  let dispatchTotal = 0;
  for (const scheduler of activeSpeechSchedulers) {
    pendingTotal += scheduler.getPendingCount();
    dispatchTotal += scheduler.getDispatchCount();
  }
  return `${liveCtx.latestSpeakerActive ? 1 : 0}:${liveCtx.latestTtsInFlight ? 1 : 0}:${Math.round(liveCtx.latestBufferedMs / 100)}:${pendingTotal}:${dispatchTotal}`;
}

export function cancelAllActiveSpeechSchedulers(): void {
  for (const scheduler of Array.from(activeSpeechSchedulers)) {
    scheduler.cancelAll();
  }
}

registerVoiceStopHook(() => {
  cancelAllActiveSpeechSchedulers();
});

export function nextLocalTurnGen(): number {
  liveCtx.globalTurnSeq += 1;
  return liveCtx.globalTurnSeq;
}

export function isLocalSpeakerActive(): boolean {
  return liveCtx.latestSpeakerActive;
}

export function isLocalTtsSynthesizing(): boolean {
  return liveCtx.latestTtsInFlight;
}

export function getLocalSpeechBufferedMs(): number {
  return liveCtx.latestBufferedMs;
}

export function isLocalSpeechBusy(): boolean {
  return liveCtx.latestSpeakerActive || liveCtx.latestTtsInFlight || liveCtx.latestBufferedMs > 0 || hasScheduledLocalSpeech();
}

/**
 * Waits until Halo finishes speaking any queued/in-flight TTS narration (used for speech-action
 * synchronization like "说完再翻页/点击" or "说完谢幕语再停录屏").
 *
 * Progress-aware & breath-settled:
 * - Never prematurely cuts off healthy long narrations (e.g. 40-60s slide presentations) while
 *   audio buffers or scheduled clauses are actively advancing; only breaks early if the audio
 *   pipeline stalls with zero progress for `stallTimeoutMs` (default 20s).
 * - Requires `settleQuietMs` (default 240ms in live audio) of unbroken silence after speech ends
 *   so brief inter-clause IPC gaps never cause premature action jump-ahead, and the hand moves
 *   with a natural human breath beat right after the last word lands.
 * - Immediately aborts if `signal` aborts (barge-in, stop, or mouse takeover).
 */
export async function waitForLocalSpeechIdle(
  maxMs = 180_000,
  signal?: AbortSignal,
  opts?: {
    probeBusy?: () => boolean;
    minGraceMs?: number;
    settleQuietMs?: number;
    stallTimeoutMs?: number;
    probeProgress?: () => string;
  },
): Promise<boolean> {
  if (signal?.aborted) return false;
  const probe = opts?.probeBusy ?? isLocalSpeechBusy;
  const progressProbe =
    opts?.probeProgress ?? (opts?.probeBusy ? undefined : getLocalSpeechProgressSignature);
  // Give a brief grace window if audio was just enqueued and CoreAudio/TTS hasn't flipped yet.
  const minGrace = Math.max(0, opts?.minGraceMs ?? 120);
  // Require continuous silence after speech finishes so inter-clause gaps never leak early actions.
  const settleQuietMs = Math.max(0, opts?.settleQuietMs ?? (opts?.probeBusy ? 0 : 240));
  const stallTimeoutMs = Math.max(1_000, opts?.stallTimeoutMs ?? 20_000);
  const startedAt = Date.now();
  const deadline = startedAt + Math.max(120, Math.min(300_000, maxMs));
  let sawBusy = probe();
  let quietSince = 0;
  let lastProgressSig = progressProbe ? progressProbe() : "";
  let lastProgressAt = startedAt;
  while (!signal?.aborted && Date.now() < deadline) {
    const now = Date.now();
    const busy = probe();
    if (busy) {
      sawBusy = true;
      quietSince = 0;
      if (progressProbe) {
        const sig = progressProbe();
        if (sig !== lastProgressSig) {
          lastProgressSig = sig;
          lastProgressAt = now;
        } else if (now - lastProgressAt >= stallTimeoutMs) {
          return false;
        }
      }
    } else if (sawBusy) {
      if (settleQuietMs === 0) {
        return true;
      }
      if (quietSince === 0) {
        quietSince = now;
      } else if (now - quietSince >= settleQuietMs) {
        return true;
      }
    } else if (now - startedAt >= minGrace) {
      return true;
    }
    await new Promise((r) => setTimeout(r, 35));
  }
  return !probe();
}

/**
 * Anti-drift pacing helper: when continuous talk-while-acting steps are both speaking and moving
 * the real mouse, pauses briefly only if CoreAudio already holds a large backlog (`> highWaterMs`)
 * until it drains below `targetMs`, keeping voice and cursor naturally synchronized without
 * ever drifting 10-20s apart.
 */
export async function waitForLocalSpeechBacklogBelow(
  targetMs = 1400,
  highWaterMs = 2800,
  maxMs = 4500,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return;
  if (liveCtx.latestBufferedMs <= highWaterMs) return;
  const deadline = Date.now() + Math.max(200, maxMs);
  while (!signal?.aborted && Date.now() < deadline) {
    if (liveCtx.latestBufferedMs <= targetMs || (!liveCtx.latestSpeakerActive && !liveCtx.latestTtsInFlight)) {
      return;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
}
