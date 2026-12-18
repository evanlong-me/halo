import { signal } from "nsh";
import { settings } from "../llm/providers";
import { Native } from "../native";
import {
  inferContextVoiceInstruct,
  isLocalVoiceReady,
  isPrematureCompletionClaim,
  refreshVoiceStatus,
  registerLiveCursorOwnerCheck,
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
let latestSpeakerActive = false;

export function nextLocalTurnGen(): number {
  globalTurnSeq += 1;
  return globalTurnSeq;
}

export function isLocalSpeakerActive(): boolean {
  return latestSpeakerActive;
}

export interface LocalSpeechPipelineOptions {
  /** Shared turn generation ID across multi-step actions within one user turn (prevents step-to-step audio cutoff). */
  turnGen?: number;
  /** Zero-based step index inside the current turn. */
  stepIndex?: number;
  contextHint?: string;
  /** When true, holds premature "already done!" claims until finish(false) confirms no tool call is pending. */
  deferPrematureCompletion?: boolean;
  /** Live CoreAudio speaking probe used to avoid queueing redundant intermediate narration while previous speech is still playing. */
  isSpeakerActive?: () => boolean;
  onDisplayText?: (text: string) => void;
  onPoint?: (point: ParsedPointTag) => void;
  onSpeakingStart?: () => void;
  /** Optional custom sink for deterministic unit testing. */
  enqueueSink?: (turnGen: number, clause: string, voice: string, instruct: string) => Promise<void>;
}

/**
 * Action-Synced Speech Pipeline (知行合一语音同步管线):
 * - Shares one monotonic `turnGen` across multi-step desktop actions so clauses never cut each other off.
 * - Holds premature completion claims ("已经打开了 / 搞定了") until `finish(hasToolCalls=false)` confirms
 *   the action has actually completed, preventing "mouth ahead of mouse" (消息在前面跑，操作在后面追).
 * - Immediately locks further narration once `markToolCallStarted()` fires during an action step (at most
 *   one brief lead-in acknowledgement accompanies the mouse click/action).
 * - Suppresses redundant intermediate-step narration on step >= 1 when CoreAudio is still speaking so voice
 *   never falls behind fast multi-step cursor actions.
 */
export class LocalSpeechPipeline {
  readonly turnGen: number;
  private readonly deferPrematureCompletion: boolean;
  private readonly enqueueSink: (
    turnGen: number,
    clause: string,
    voice: string,
    instruct: string,
  ) => Promise<void>;
  private cancelled = false;
  private toolCallStarted = false;
  private emittedClauseCount = 0;
  private heldClauses: Array<{ clause: string; toneInstruct: string | null }> = [];
  private chunker: StreamingSpeechChunker;
  private contextHint: string;
  private enqueueChain: Promise<void> = Promise.resolve();
  private onSpeakingStart?: () => void;
  private onDisplayText?: (text: string) => void;

  constructor(opts: LocalSpeechPipelineOptions) {
    this.turnGen = opts.turnGen ?? nextLocalTurnGen();
    this.deferPrematureCompletion = opts.deferPrematureCompletion ?? false;
    this.enqueueSink =
      opts.enqueueSink ??
      (async (turnGen, clause, voice, instruct) => {
        await Native.voiceTtsEnqueue(turnGen, clause, voice, instruct);
      });
    this.contextHint = opts.contextHint ?? "";
    this.onSpeakingStart = opts.onSpeakingStart;
    this.onDisplayText = opts.onDisplayText;

    this.chunker = new StreamingSpeechChunker({
      onPoint: opts.onPoint,
      onClause: (clause, toneInstruct) => {
        if (this.cancelled) return;
        this.handleChunkerClause(clause, toneInstruct, false);
      },
    });
  }

  private enqueueNow(clause: string, toneInstruct: string | null): void {
    if (this.cancelled || !clause.trim()) return;
    this.emittedClauseCount += 1;
    const voice = settings().localTtsVoice || "Vivian";
    const instruct =
      toneInstruct || inferContextVoiceInstruct(clause, this.contextHint, voice);
    this.enqueueChain = this.enqueueChain
      .then(async () => {
        if (this.cancelled) return;
        this.onSpeakingStart?.();
        await this.enqueueSink(this.turnGen, clause, voice, instruct).catch(() => undefined);
      })
      .catch(() => undefined);
  }

  private handleChunkerClause(
    clause: string,
    toneInstruct: string | null,
    isFinalFlush: boolean,
  ): void {
    if (this.cancelled || !clause.trim()) return;

    // Lightweight premature-completion guard:
    // Allow natural full-duplex narration/chat WHILE operating the mouse & keyboard freely,
    // and only hold/skip explicit "already done!" completion claims when tool calls are pending.
    if (this.deferPrematureCompletion && isPrematureCompletionClaim(clause)) {
      if (this.toolCallStarted) {
        return;
      }
      if (!isFinalFlush) {
        this.heldClauses.push({ clause, toneInstruct });
        return;
      }
    }

    // Soft per-step cap during active tool execution: permit fluent live narration (up to 3 clauses
    // per intermediate action step) without letting a single click queue an entire multi-paragraph essay.
    if (this.toolCallStarted && this.emittedClauseCount >= 3) {
      return;
    }

    this.enqueueNow(clause, toneInstruct);
  }

  /** Called immediately when the LLM SSE stream starts emitting a tool call. */
  markToolCallStarted(_toolName?: string): void {
    if (this.toolCallStarted) return;
    this.toolCallStarted = true;
    // Discard only premature completion claims held before tool execution began;
    // normal live narration continues flowing smoothly alongside the action.
    this.heldClauses = [];
  }

  pushDelta(delta: string): string {
    if (this.cancelled) return this.chunker.displayText();
    const display = this.chunker.push(delta);
    if (display) {
      this.onDisplayText?.(display);
    }
    return display;
  }

  async finish(hasToolCalls = false): Promise<string> {
    if (this.cancelled) return this.chunker.displayText();
    if (hasToolCalls) {
      this.markToolCallStarted();
    } else if (this.heldClauses.length > 0) {
      const pending = this.heldClauses.splice(0, this.heldClauses.length);
      for (const item of pending) {
        this.enqueueNow(item.clause, item.toneInstruct);
      }
    }
    const display = this.chunker.flush();
    if (display) {
      this.onDisplayText?.(display);
    }
    await this.enqueueChain;
    return display;
  }

  cancel(): void {
    this.cancelled = true;
    this.heldClauses = [];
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

export type LiveCursorPhase =
  | "listening"
  | "hearing"
  | "transcribing"
  | "thinking"
  | "speaking"
  | "muted"
  | "ptt_hold"
  | "ptt_standby";

let lastLiveCursorKey = "";

export function resetLiveCursorStateCache(): void {
  lastLiveCursorKey = "";
}

registerLiveCursorOwnerCheck(() => realtimeLiveActive() || realtimeLiveConnecting());

export interface LiveCursorPayload {
  cmd: "mode" | "hide";
  mode?: "live" | "waveform" | "spinner";
  follow?: boolean;
  forceFollow?: boolean;
  level?: number;
  label?: string;
}

/**
 * Pure builder for full-duplex virtual cursor visual commands.
 * Guarantees that whenever the mouse is NOT actively operating desktop UI (listening, hearing,
 * transcribing, speaking, muted, or non-spatial thinking), `follow: true` + `forceFollow: true`
 * are set so NO simulated pointer appears—only the clean status copy right beside the user's real mouse.
 */
export function buildLiveCursorPayload(
  phase: LiveCursorPhase,
  opts?: { label?: string; level?: number; keepDetached?: boolean },
): LiveCursorPayload {
  const label =
    opts?.label ??
    (phase === "listening"
      ? "实时聆听中…"
      : phase === "hearing"
        ? "正在听你说…"
        : phase === "transcribing"
          ? "听写识别中…"
          : phase === "thinking"
            ? "思考中…"
            : phase === "speaking"
              ? "正在说话…"
              : phase === "muted"
                ? "通话已静音"
                : phase === "ptt_hold"
                  ? "按住聆听中…"
                  : "");

  if (phase === "ptt_standby") {
    return { cmd: "hide" };
  }

  if (phase === "listening") {
    return {
      cmd: "mode",
      mode: "live",
      follow: true,
      forceFollow: true,
      level: opts?.level ?? 0.14,
      label,
    };
  }

  if (phase === "muted") {
    return {
      cmd: "mode",
      mode: "live",
      follow: true,
      forceFollow: true,
      level: 0.0,
      label,
    };
  }

  if (phase === "ptt_hold") {
    return {
      cmd: "mode",
      mode: "waveform",
      follow: true,
      forceFollow: true,
      level: opts?.level ?? 0.16,
      label,
    };
  }

  if (phase === "hearing" || phase === "speaking") {
    return {
      cmd: "mode",
      mode: "waveform",
      follow: true,
      forceFollow: true,
      level: opts?.level ?? 0.18,
      label,
    };
  }

  if (phase === "transcribing") {
    return {
      cmd: "mode",
      mode: "spinner",
      follow: true,
      forceFollow: true,
      label,
    };
  }

  // thinking: keep simulated pointer poised ONLY when actively between mouse actions
  return opts?.keepDetached
    ? {
        cmd: "mode",
        mode: "spinner",
        label,
      }
    : {
        cmd: "mode",
        mode: "spinner",
        follow: true,
        forceFollow: true,
        label,
      };
}

/**
 * Synchronizes the 120Hz virtual cursor's visual mode & right-side copy with the
 * current full-duplex real-time phase (only emits IPC on actual state transitions;
 * live waveform amplitude is streamed continuously by Rust `audio_native.rs`).
 */
export function syncLiveCursorState(
  phase: LiveCursorPhase,
  opts?: { label?: string; level?: number; force?: boolean; keepDetached?: boolean },
): void {
  const payload = buildLiveCursorPayload(phase, opts);
  const key = `${phase}|${payload.label ?? ""}|${payload.forceFollow ? "f" : "d"}`;
  if (!opts?.force && key === lastLiveCursorKey) return;
  lastLiveCursorKey = key;
  void Native.virtualCursor(payload).catch(() => undefined);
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
  latestSpeakerActive = false;
  resetLiveCursorStateCache();

  await Native.voiceStopSpeak().catch(() => undefined);
  await Native.voiceStreamStop().catch(() => undefined);
  await Native.stopCaptureStream().catch(() => undefined);
  void Native.virtualCursor({ cmd: "hide" }).catch(() => undefined);
}

export async function startLocalLiveSession(params: {
  interactionMode: LocalRealtimeMode;
  callbacks: LocalLiveCallbacks;
  isAssistantBusy: () => boolean;
  isExecutingTools?: () => boolean;
}): Promise<boolean> {
  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    await stopLocalLiveSession();
  }

  realtimeLiveConnecting.set(true);
  realtimeSessionMode.set(params.interactionMode);
  realtimePttStandby.set(params.interactionMode === "ptt");
  realtimePttHolding.set(params.interactionMode === "ptt");
  realtimeLiveStatus.set("准备本地语音…");
  realtimeLiveTranscript.set("");
  latestSpeakerActive = false;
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
    return false;
  }

  const sessionId = ++sessionSeq;
  // 300ms pre-roll ring @ 16kHz PCM16 (9600 bytes)
  const preRoll: Uint8Array[] = [];
  let preRollBytes = 0;
  const MAX_PREROLL_BYTES = 9600;
  // Safety cap: 30 seconds continuous speech @ 16kHz PCM16 (960,000 bytes)
  const MAX_LIVE_UTTERANCE_BYTES = 960_000;
  let liveSpeechChunks: Uint8Array[] = [];
  let liveSpeechBytes = 0;
  let prevGateOpen = false;
  let prevSpeaking = false;

  const asrQueue: Uint8Array[] = [];
  let drainingAsrQueue = false;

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
        // Clear partial capture buffers so unmuting never stitches pre-mute audio onto new speech
        liveSpeechChunks = [];
        liveSpeechBytes = 0;
        preRoll.length = 0;
        preRollBytes = 0;
        prevGateOpen = false;
        realtimeLiveStatus.set("已静音");
        if (!params.isExecutingTools?.()) {
          syncLiveCursorState("muted");
        }
      } else {
        realtimeLiveStatus.set("聆听中…");
        if (!params.isExecutingTools?.()) {
          syncLiveCursorState("listening");
        }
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
      syncLiveCursorState("ptt_hold", { force: true });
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
        syncLiveCursorState("ptt_standby");
        return;
      }
      enqueueAsrPcm(pcm);
    },
    cancelPttTurn: () => {
      state.pttHolding = false;
      state.pttChunks = [];
      realtimePttHolding.set(false);
      realtimePttStandby.set(true);
      realtimeLiveStatus.set("已取消");
      syncLiveCursorState("ptt_standby");
    },
  };

  activeSession = state;

  const enqueueAsrPcm = (pcm16k: Uint8Array) => {
    if (state.stopped || activeSession?.id !== sessionId || pcm16k.byteLength < 5120) return;
    if (asrQueue.length >= 2) {
      asrQueue.shift();
    }
    asrQueue.push(pcm16k);
    if (!drainingAsrQueue) {
      void drainAsrQueue();
    }
  };

  const drainAsrQueue = async () => {
    if (drainingAsrQueue) return;
    drainingAsrQueue = true;
    try {
      while (!state.stopped && activeSession?.id === sessionId && asrQueue.length > 0) {
        const pcm16k = asrQueue.shift();
        if (!pcm16k || pcm16k.byteLength < 5120) continue;
        state.transcribing = true;
        realtimeLiveStatus.set("识别中…");
        if (!params.isExecutingTools?.()) {
          syncLiveCursorState("transcribing");
        }
        try {
          const b64 = bytesToBase64(pcm16k);
          const res = await Native.voiceTranscribePcm(b64, 16000);
          const text = (res.text ?? "").trim();
          if (state.stopped || activeSession?.id !== sessionId) return;
          if (text) {
            realtimeLiveTranscript.set(text);
            state.callbacks.onUserUtterance(text);
          } else if (!params.isAssistantBusy() && !latestSpeakerActive) {
            realtimeLiveStatus.set(state.mode === "ptt" ? "松手待命" : "聆听中…");
            if (!params.isExecutingTools?.()) {
              syncLiveCursorState(
                state.mode === "ptt"
                  ? "ptt_standby"
                  : realtimeLiveMuted()
                    ? "muted"
                    : "listening",
              );
            }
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
      }
    } finally {
      drainingAsrQueue = false;
    }
  };

  try {
    void Native.voicePrewarm().catch(() => undefined);
    await Native.voiceStreamStart(16000);
    if (state.stopped || activeSession?.id !== sessionId) {
      await Native.voiceStreamStop().catch(() => undefined);
      return false;
    }

    realtimeLiveConnecting.set(false);
    realtimeConnected.set(true);
    realtimeLiveActive.set(true);
    realtimeLiveStatus.set("聆听中…");
    resetLiveCursorStateCache();
    syncLiveCursorState(params.interactionMode === "ptt" ? "ptt_hold" : "listening", {
      force: true,
    });

    if (params.interactionMode === "ptt") {
      if (pendingPttCancelDuringConnect) {
        pendingPttCancelDuringConnect = false;
        state.cancelPttTurn();
      } else if (pendingPttCommitAfterConnect) {
        pendingPttCommitAfterConnect = false;
        void state.commitPttRelease();
      }
    }

    // Run full-duplex polling loop asynchronously so callers resolve as soon as the mic is live
    void (async () => {
      try {
        while (!state.stopped && activeSession?.id === sessionId) {
          await new Promise((r) => setTimeout(r, 30));
          if (state.stopped || activeSession?.id !== sessionId) break;

          const poll = await Native.voiceStreamPoll().catch(() => null);
          if (!poll || state.stopped) break;

          const rawChunks = (poll.chunks ?? []).map(base64ToBytes).filter((c) => c.byteLength > 0);
          const gateOpen = Boolean(poll.gateOpen);
          const bargeIn = Boolean(poll.bargeIn);
          const speakerActive = Boolean(poll.speaking);
          latestSpeakerActive = speakerActive;

          if (speakerActive !== prevSpeaking) {
            prevSpeaking = speakerActive;
            const toolsRunning = Boolean(params.isExecutingTools?.());
            if (speakerActive && !realtimeLiveMuted()) {
              realtimeLiveStatus.set("说话中…");
              if (!toolsRunning) {
                syncLiveCursorState("speaking");
              }
            } else if (!speakerActive && !params.isAssistantBusy() && !state.transcribing) {
              realtimeLiveStatus.set(
                realtimeLiveMuted()
                  ? "已静音"
                  : state.mode === "ptt" && !state.pttHolding
                    ? "松手待命"
                    : "聆听中…",
              );
              if (!toolsRunning) {
                syncLiveCursorState(
                  realtimeLiveMuted()
                    ? "muted"
                    : state.mode === "ptt" && !state.pttHolding
                      ? "ptt_standby"
                      : "listening",
                );
              }
            }
          }

          if (state.mode === "ptt") {
            if (state.pttHolding && rawChunks.length > 0) {
              state.pttChunks.push(...rawChunks);
              if (!params.isExecutingTools?.()) {
                syncLiveCursorState("ptt_hold", { level: Math.max(0.08, poll.level) });
              }
            }
            continue;
          }

          // Live Full-Duplex mode
          if (!realtimeLiveMuted()) {
            const toolsRunning = Boolean(params.isExecutingTools?.());
            // Only barge-in to silence AI's outgoing voice when AI is actually speaking.
            // Never abort an active multi-step desktop task on a brief cough/noise while AI is silently thinking!
            if (bargeIn || (!prevGateOpen && gateOpen && speakerActive)) {
              interruptLocalSpeech();
              state.callbacks.onBargeIn?.();
            }

            if (gateOpen) {
              if (!prevGateOpen && preRoll.length > 0) {
                for (const c of preRoll) {
                  liveSpeechChunks.push(c);
                  liveSpeechBytes += c.byteLength;
                }
              }
              for (const c of rawChunks) {
                liveSpeechChunks.push(c);
                liveSpeechBytes += c.byteLength;
              }
              // Never rip the virtual cursor away from an active desktop click/typing operation
              if (!toolsRunning) {
                syncLiveCursorState("hearing", { level: Math.max(0.08, poll.level) });
              }
              if (liveSpeechBytes >= MAX_LIVE_UTTERANCE_BYTES) {
                const pcm = concatBytes(liveSpeechChunks);
                liveSpeechChunks = [];
                liveSpeechBytes = 0;
                enqueueAsrPcm(pcm);
              }
            } else {
              if (prevGateOpen && liveSpeechChunks.length > 0) {
                const pcm = concatBytes(liveSpeechChunks);
                liveSpeechChunks = [];
                liveSpeechBytes = 0;
                if (pcm.byteLength >= 7680) {
                  enqueueAsrPcm(pcm);
                } else if (!toolsRunning && !params.isAssistantBusy() && !speakerActive) {
                  syncLiveCursorState("listening");
                }
              } else if (prevGateOpen && !toolsRunning && !params.isAssistantBusy() && !speakerActive) {
                syncLiveCursorState("listening");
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
            "本地语音流中断",
            err instanceof Error ? err.message : String(err),
            false,
          );
        }
      } finally {
        if (activeSession?.id === sessionId) {
          await stopLocalLiveSession();
        }
      }
    })();

    return true;
  } catch (err) {
    if (!state.stopped) {
      params.callbacks.onSystemNote?.(
        "本地语音启动失败",
        err instanceof Error ? err.message : String(err),
        false,
      );
    }
    if (activeSession?.id === sessionId) {
      await stopLocalLiveSession();
    }
    return false;
  }
}
