import { signal } from "nsh";
import { settings } from "../llm/providers";
import { Native } from "../native";
import {
  inferContextVoiceInstruct,
  isLocalVoiceReady,
  refreshVoiceStatus,
  StreamingSpeechChunker,
  type ParsedPointTag,
} from "./voice";

export type LocalRealtimeMode = "live" | "ptt";

export const realtimeConnected = signal(false);
export const realtimeLiveConnecting = signal(false);
export const realtimeLiveActive = signal(false);
export const realtimeSessionMode = signal<"idle" | "live" | "ptt">("idle");
export const realtimePttHolding = signal(false);
export const realtimePttStandby = signal(false);
export const realtimeLiveStatus = signal<string>("未连接");
export const realtimeLiveMuted = signal(false);
export const realtimeLiveTranscript = signal<string>("");

const CN_CANCEL_INTENT_RE =
  /^(?:先|请|快|快点|赶紧|马上)?(?:停|停下|停一下|停止|别动|先别动|别点了|不要点了|别操作了|不要操作了|别弄了|莫动|莫点了|算了|算了吧|取消吧|不用了|先不用了)(?:[，。！？!,.?\s]*)$/;

const EN_CANCEL_INTENT_RE =
  /^(?:please\s+)?(?:stop|stop it|stop that|cancel|cancel that|abort|never\s*mind|hold on|wait)(?:[!.,?\s]*)$/i;

/**
 * Returns true ONLY for short, unambiguous stop/cancel interjections during active desktop
 * execution. Longer task sentences that merely contain words like "取消" or "停止"
 * must return false so they are treated as steering instructions instead.
 */
export function isLiveActionCancelIntent(text: string): boolean {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return false;
  if (CN_CANCEL_INTENT_RE.test(clean)) {
    return clean.length <= 14;
  }
  return EN_CANCEL_INTENT_RE.test(clean);
}

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LOOKUP = new Uint8Array(256).fill(255);
for (let i = 0; i < B64_CHARS.length; i++) {
  B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;
}

function base64ToBytes(b64: string): Uint8Array {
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

function bytesToBase64(bytes: Uint8Array): string {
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

function concatBytes(chunks: Uint8Array[]): Uint8Array {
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

let globalTurnSeq = 100;

export function nextLocalTurnGen(): number {
  globalTurnSeq += 1;
  return globalTurnSeq;
}

export class LocalSpeechPipeline {
  readonly turnGen: number;
  private cancelled = false;
  private chunker: StreamingSpeechChunker;
  private contextHint: string;
  private enqueueChain: Promise<void> = Promise.resolve();
  private onSpeakingStart?: () => void;

  constructor(opts: {
    contextHint?: string;
    onDisplayText?: (text: string) => void;
    onPoint?: (point: ParsedPointTag) => void;
    onSpeakingStart?: () => void;
  }) {
    this.turnGen = nextLocalTurnGen();
    this.contextHint = opts.contextHint ?? "";
    this.onSpeakingStart = opts.onSpeakingStart;
    this.chunker = new StreamingSpeechChunker({
      onPoint: opts.onPoint,
      onClause: (clause, toneInstruct) => {
        if (this.cancelled) return;
        const voice = settings().localTtsVoice || "Vivian";
        const instruct =
          toneInstruct || inferContextVoiceInstruct(clause, this.contextHint, voice);
        this.enqueueChain = this.enqueueChain
          .then(async () => {
            if (this.cancelled) return;
            this.onSpeakingStart?.();
            await Native.voiceTtsEnqueue(this.turnGen, clause, voice, instruct).catch(
              () => undefined,
            );
          })
          .catch(() => undefined);
      },
    });
    this.onDisplayText = opts.onDisplayText;
  }

  private onDisplayText?: (text: string) => void;

  pushDelta(delta: string): string {
    if (this.cancelled) return this.chunker.displayText();
    const display = this.chunker.push(delta);
    if (display) {
      this.onDisplayText?.(display);
    }
    return display;
  }

  async finish(): Promise<string> {
    if (this.cancelled) return this.chunker.displayText();
    const display = this.chunker.flush();
    if (display) {
      this.onDisplayText?.(display);
    }
    await this.enqueueChain;
    return display;
  }

  cancel(): void {
    this.cancelled = true;
    void Native.voiceStopSpeak().catch(() => undefined);
  }
}

export interface LocalLiveCallbacks {
  onUserUtterance: (text: string) => void;
  onBargeIn?: () => void;
  onSystemNote?: (title: string, detail?: string, ok?: boolean) => void;
  onSessionStopped?: () => void;
}

interface LocalLiveSessionState {
  id: number;
  mode: LocalRealtimeMode;
  stopped: boolean;
  callbacks: LocalLiveCallbacks;
  pttHolding: boolean;
  pttChunks: Uint8Array[];
  transcribing: boolean;
  onMuteChanged: (muted: boolean) => void;
  beginPttPress: () => void;
  commitPttRelease: () => Promise<void>;
  cancelPttTurn: () => void;
}

let sessionSeq = 0;
let activeSession: LocalLiveSessionState | null = null;
let pendingPttCommitAfterConnect = false;
let pendingPttCancelDuringConnect = false;

export function interruptLocalSpeech(): void {
  void Native.voiceStopSpeak().catch(() => undefined);
}

export function toggleLocalLiveMute(): boolean {
  const next = !realtimeLiveMuted();
  realtimeLiveMuted.set(next);
  void Native.voiceStreamSetMuted(next).catch(() => undefined);
  if (realtimeLiveActive() && activeSession && !activeSession.stopped) {
    activeSession.onMuteChanged(next);
  }
  return next;
}

export function beginLocalPttPress(): void {
  if (activeSession && !activeSession.stopped) {
    activeSession.beginPttPress();
  }
}

export async function commitLocalPttRelease(): Promise<void> {
  if (activeSession && !activeSession.stopped) {
    await activeSession.commitPttRelease();
    return;
  }
  if (realtimeLiveConnecting()) {
    pendingPttCommitAfterConnect = true;
    realtimePttHolding.set(false);
  }
}

export function cancelLocalPttTurn(): void {
  if (activeSession && !activeSession.stopped) {
    activeSession.cancelPttTurn();
    return;
  }
  if (realtimeLiveConnecting()) {
    pendingPttCancelDuringConnect = true;
    pendingPttCommitAfterConnect = false;
    realtimePttHolding.set(false);
  }
}

export async function stopLocalLiveSession(): Promise<void> {
  pendingPttCommitAfterConnect = false;
  pendingPttCancelDuringConnect = false;
  const cur = activeSession;
  activeSession = null;
  if (cur) {
    cur.stopped = true;
    cur.callbacks.onSessionStopped?.();
  }
  realtimeConnected.set(false);
  realtimeLiveConnecting.set(false);
  realtimeLiveActive.set(false);
  realtimeSessionMode.set("idle");
  realtimePttHolding.set(false);
  realtimePttStandby.set(false);
  realtimeLiveMuted.set(false);
  realtimeLiveStatus.set("未连接");
  realtimeLiveTranscript.set("");

  await Native.voiceStopSpeak().catch(() => undefined);
  await Native.voiceStreamStop().catch(() => undefined);
  void Native.virtualCursor({ cmd: "hide" }).catch(() => undefined);
}

export async function startLocalLiveSession(params: {
  interactionMode: LocalRealtimeMode;
  callbacks: LocalLiveCallbacks;
  isAssistantBusy: () => boolean;
}): Promise<void> {
  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    await stopLocalLiveSession();
  }

  realtimeLiveConnecting.set(true);
  realtimeSessionMode.set(params.interactionMode);
  realtimePttStandby.set(params.interactionMode === "ptt");
  realtimePttHolding.set(params.interactionMode === "ptt");
  realtimeLiveStatus.set("准备本地语音…");
  realtimeLiveTranscript.set("");
  pendingPttCommitAfterConnect = false;
  pendingPttCancelDuringConnect = false;

  if (!isLocalVoiceReady()) {
    await refreshVoiceStatus();
  }
  if (!isLocalVoiceReady()) {
    realtimeLiveConnecting.set(false);
    realtimeSessionMode.set("idle");
    realtimePttHolding.set(false);
    realtimePttStandby.set(false);
    realtimeLiveStatus.set("未下载语音包");
    params.callbacks.onSystemNote?.(
      "请先下载离线语音包",
      "前往「设置 → 声音」下载语音听写与方言发声模型即可开启本地实时语音。",
      false,
    );
    return;
  }

  const sessionId = ++sessionSeq;
  const state: LocalLiveSessionState = {
    id: sessionId,
    mode: params.interactionMode,
    stopped: false,
    callbacks: params.callbacks,
    pttHolding: params.interactionMode === "ptt",
    pttChunks: [],
    transcribing: false,
    onMuteChanged: (muted) => {
      if (muted) {
        realtimeLiveStatus.set("已静音");
        void Native.virtualCursor({ cmd: "mode", mode: "waveform", level: 0.02, follow: true, label: "已静音" }).catch(
          () => undefined,
        );
      } else {
        realtimeLiveStatus.set("聆听中…");
      }
    },
    beginPttPress: () => {
      if (state.stopped) return;
      state.mode = "ptt";
      state.pttHolding = true;
      state.pttChunks = [];
      realtimeSessionMode.set("ptt");
      realtimePttStandby.set(false);
      realtimePttHolding.set(true);
      realtimeLiveStatus.set("聆听中…");
      interruptLocalSpeech();
      state.callbacks.onBargeIn?.();
    },
    commitPttRelease: async () => {
      if (state.stopped || !state.pttHolding) return;
      state.pttHolding = false;
      realtimePttHolding.set(false);
      realtimePttStandby.set(true);
      const chunks = state.pttChunks.splice(0, state.pttChunks.length);
      const pcm = concatBytes(chunks);
      if (pcm.byteLength < 5120) {
        realtimeLiveStatus.set("松手待命");
        return;
      }
      await transcribeAndDispatch(pcm);
    },
    cancelPttTurn: () => {
      state.pttHolding = false;
      state.pttChunks = [];
      realtimePttHolding.set(false);
      realtimePttStandby.set(true);
      realtimeLiveStatus.set("已取消");
    },
  };

  activeSession = state;

  const transcribeAndDispatch = async (pcm16k: Uint8Array) => {
    if (state.stopped || pcm16k.byteLength < 5120) return;
    state.transcribing = true;
    realtimeLiveStatus.set("识别中…");
    try {
      const b64 = bytesToBase64(pcm16k);
      const res = await Native.voiceTranscribePcm(b64, 16000);
      const text = (res.text ?? "").trim();
      if (state.stopped || activeSession?.id !== sessionId) return;
      if (text) {
        realtimeLiveTranscript.set(text);
        state.callbacks.onUserUtterance(text);
      } else {
        realtimeLiveStatus.set(state.mode === "ptt" ? "松手待命" : "聆听中…");
      }
    } catch (err) {
      if (!state.stopped) {
        state.callbacks.onSystemNote?.(
          "本地语音识别失败",
          err instanceof Error ? err.message : String(err),
          false,
        );
      }
    } finally {
      state.transcribing = false;
    }
  };

  try {
    void Native.voicePrewarm().catch(() => undefined);
    await Native.voiceStreamStart(16000);
    if (state.stopped || activeSession?.id !== sessionId) {
      await Native.voiceStreamStop().catch(() => undefined);
      return;
    }

    realtimeLiveConnecting.set(false);
    realtimeConnected.set(true);
    realtimeLiveActive.set(true);
    realtimeLiveStatus.set(params.interactionMode === "ptt" ? "聆听中…" : "聆听中…");

    if (params.interactionMode === "ptt") {
      if (pendingPttCancelDuringConnect) {
        pendingPttCancelDuringConnect = false;
        state.cancelPttTurn();
      } else if (pendingPttCommitAfterConnect) {
        pendingPttCommitAfterConnect = false;
        void state.commitPttRelease();
      }
    }

    // 300ms pre-roll ring @ 16kHz PCM16 (9600 bytes)
    const preRoll: Uint8Array[] = [];
    let preRollBytes = 0;
    const MAX_PREROLL_BYTES = 9600;
    let liveSpeechChunks: Uint8Array[] = [];
    let prevGateOpen = false;
    let prevSpeaking = false;

    while (!state.stopped && activeSession?.id === sessionId) {
      await new Promise((r) => setTimeout(r, 30));
      if (state.stopped || activeSession?.id !== sessionId) break;

      const poll = await Native.voiceStreamPoll().catch(() => null);
      if (!poll || state.stopped) break;

      const rawChunks = (poll.chunks ?? []).map(base64ToBytes).filter((c) => c.byteLength > 0);
      const gateOpen = Boolean(poll.gateOpen);
      const bargeIn = Boolean(poll.bargeIn);
      const speakerActive = Boolean(poll.speaking);

      if (speakerActive !== prevSpeaking) {
        prevSpeaking = speakerActive;
        if (speakerActive && !realtimeLiveMuted()) {
          realtimeLiveStatus.set("说话中…");
        } else if (!speakerActive && !params.isAssistantBusy() && !state.transcribing) {
          realtimeLiveStatus.set(
            realtimeLiveMuted()
              ? "已静音"
              : state.mode === "ptt" && !state.pttHolding
                ? "松手待命"
                : "聆听中…",
          );
        }
      }

      if (state.mode === "ptt") {
        if (state.pttHolding && rawChunks.length > 0) {
          state.pttChunks.push(...rawChunks);
          void Native.virtualCursor({
            cmd: "mode",
            mode: "waveform",
            level: Math.max(0.08, poll.level),
            follow: true,
            label: "聆听中…",
          }).catch(() => undefined);
        }
        continue;
      }

      // Live Full-Duplex mode
      if (!realtimeLiveMuted()) {
        if (bargeIn || (!prevGateOpen && gateOpen && (speakerActive || params.isAssistantBusy()))) {
          interruptLocalSpeech();
          state.callbacks.onBargeIn?.();
        }

        if (gateOpen) {
          if (!prevGateOpen && preRoll.length > 0) {
            liveSpeechChunks.push(...preRoll);
          }
          if (rawChunks.length > 0) {
            liveSpeechChunks.push(...rawChunks);
          }
          void Native.virtualCursor({
            cmd: "mode",
            mode: "waveform",
            level: Math.max(0.08, poll.level),
            follow: true,
            label: "聆听中…",
          }).catch(() => undefined);
        } else {
          if (prevGateOpen && liveSpeechChunks.length > 0) {
            const pcm = concatBytes(liveSpeechChunks);
            liveSpeechChunks = [];
            if (pcm.byteLength >= 7680 && !state.transcribing) {
              void transcribeAndDispatch(pcm);
            }
          }
          for (const c of rawChunks) {
            preRoll.push(c);
            preRollBytes += c.byteLength;
            while (preRollBytes > MAX_PREROLL_BYTES && preRoll.length > 0) {
              const dropped = preRoll.shift();
              preRollBytes -= dropped?.byteLength ?? 0;
            }
          }
        }
      }
      prevGateOpen = gateOpen;
    }
  } catch (err) {
    if (!state.stopped) {
      params.callbacks.onSystemNote?.(
        "本地语音启动失败",
        err instanceof Error ? err.message : String(err),
        false,
      );
    }
  } finally {
    if (activeSession?.id === sessionId) {
      await stopLocalLiveSession();
    }
  }
}
