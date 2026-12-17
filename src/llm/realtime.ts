import { signal } from "nsh";
import { connect as wsConnect, type WebSocketConnection } from "websocket";
import { Native, type CapturedScreen, type UiTreeResult } from "../native";
import { formatGeminiFunctionDeclarations, type ToolSpec } from "./client";
import type {
  ProviderCredentials,
  ProviderPreset,
  RealtimeProtocolKind,
} from "./providers";

/**
 * Native WebSocket Realtime Engine (OpenAI Realtime / Gemini Live / Qwen-Omni Realtime).
 * Supports TWO capabilities:
 *   1. Full-Duplex Live Voice Session (`startLiveRealtimeSession`):
 *      - Live streaming PCM16 microphone input (16kHz / 24kHz) -> WebSocket (started in parallel with WS handshake)
 *      - Unified adaptive screen perception:
 *        * Always syncs compact Accessibility UI tree on change (exact logical coordinates & active window)
 *        * Smartly pushes lightweight cursor-screen JPEG frames on connect, speech start, UI change, or visual-only apps
 *      - Live gapless PCM24 native audio playback via `halo-audio-out` with <10ms Server-VAD barge-in
 *      - Inline `[POINT:x,y:label]` visual cursor flight pointing + real-time function calling
 *   2. Single-Turn Text Realtime (`runRealtimeTurn`):
 *      - Persistent bidirectional socket for fast typed turns in realtime mode.
 */

export const realtimeConnected = signal(false);
export const realtimeLiveConnecting = signal(false);
export const realtimeLiveActive = signal(false);
export const realtimeLiveStatus = signal<string>("未连接");
export const realtimeLiveMuted = signal(false);
export const realtimeLiveTranscript = signal<string>("");

export interface RealtimeTurnCallbacks {
  onTextDelta?: (delta: string, accumulated: string) => void;
  onToolCall: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ content: string; ok: boolean }>;
  onScreenFrame?: (screen: CapturedScreen) => void;
  onPointTag?: (point: ParsedPointTag, screen: CapturedScreen | null) => void;
  onNativeAudioChunk?: (pcm24Base64: string) => void;
}

export interface RealtimeTurnResult {
  text: string;
  usedNativeAudio: boolean;
}

export interface LiveRealtimeCallbacks {
  onTurnStart?: () => void;
  onScreenFrame?: (screen: CapturedScreen) => void;
  onUserTranscript?: (text: string) => void;
  onAssistantText?: (text: string, isFinal: boolean) => void;
  onToolCall: (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<{ content: string; ok: boolean }>;
  onPointTag?: (point: ParsedPointTag, screen: CapturedScreen | null) => void;
  onSystemNote?: (title: string, detail?: string, ok?: boolean) => void;
}

export interface ParsedPointTag {
  spokenText: string;
  x: number | null;
  y: number | null;
  label: string | null;
  screenNumber: number | null;
}

/**
 * Parses Clicky-style `[POINT:x,y:label]` / `[POINT:x,y:label:screen2]` / `[POINT:none]`
 * tag anywhere in a model response (even if followed by trailing punctuation like `。` or `!`)
 * so text can be spoken cleanly while coordinates fly the cursor.
 */
export function parsePointTag(rawText: string): ParsedPointTag {
  const re =
    /\[POINT:(?:none|(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?::([^\]:\s][^\]:]*?))?(?::screen(\d+))?)\]/i;
  const match = re.exec(rawText);
  if (!match) {
    return {
      spokenText: rawText.replace(/\[POINT:[^\]]*$/i, "").trim(),
      x: null,
      y: null,
      label: null,
      screenNumber: null,
    };
  }
  const spokenText = `${rawText.slice(0, match.index)}${rawText.slice(match.index + match[0].length)}`
    .replace(/\[POINT:[^\]]*$/i, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  if (!match[1] || !match[2]) {
    return {
      spokenText,
      x: null,
      y: null,
      label: "none",
      screenNumber: null,
    };
  }
  const x = Number(match[1]);
  const y = Number(match[2]);
  const label = match[3] ? match[3].trim() : null;
  const screenNumber = match[4] ? Number(match[4]) : null;
  return {
    spokenText,
    x: Number.isFinite(x) ? x : null,
    y: Number.isFinite(y) ? y : null,
    label,
    screenNumber: screenNumber && Number.isFinite(screenNumber) ? screenNumber : null,
  };
}

interface ActiveSocket {
  key: string;
  protocol: RealtimeProtocolKind;
  ws: WebSocketConnection;
  lastImageItemId: string | null;
  lastUiItemId: string | null;
  itemSeq: number;
}

let activeSocket: ActiveSocket | null = null;
let audioPlaySeq = 0;
let audioPlayChain: Promise<void> = Promise.resolve();

function enqueueStreamAudioPcm(base64Pcm: string, sampleRate = 24000): void {
  const mySeq = audioPlaySeq;
  audioPlayChain = audioPlayChain
    .then(async () => {
      if (mySeq !== audioPlaySeq) return;
      await Native.voiceStreamPlayPcm(base64Pcm, sampleRate).catch(() => undefined);
    })
    .catch(() => undefined);
}

function flushStreamAudioQueue(): void {
  audioPlaySeq += 1;
  void Native.voiceStreamStopAudio().catch(() => undefined);
}

function fingerprintText(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function formatCompactUiNodes(tree: UiTreeResult, maxItems = 75): string {
  return tree.nodes
    .slice(0, maxItems)
    .map((n) => {
      const w = Math.round(n.w ?? 0);
      const h = Math.round(n.h ?? 0);
      const cx =
        typeof n.cx === "number"
          ? Math.round(n.cx)
          : Math.round((n.x ?? 0) + (w > 0 ? w * 0.5 : 0));
      const cy =
        typeof n.cy === "number"
          ? Math.round(n.cy)
          : Math.round((n.y ?? 0) + (h > 0 ? h * 0.5 : 0));
      const text = (n.title || n.value || "").replace(/\s+/g, " ").trim().slice(0, 32);
      return `${n.role}:${text}@(${cx},${cy})${w > 0 && h > 0 ? `[${w}x${h}]` : ""}`;
    })
    .join(" | ");
}

function buildCompactUiContextText(tree: UiTreeResult, compactNodes: string): string {
  return [
    `[Live Screen UI Context — logical display ${Math.round(tree.logicalWidth)}x${Math.round(tree.logicalHeight)}]`,
    `Frontmost app: ${tree.frontmostApp || "Desktop"} | Window: ${tree.windowTitle || "(untitled)"}`,
    `Coordinate rules: (1) For any control listed below, pass its EXACT @(cx,cy) with coordinate_space="logical" (0px error). (2) For visual-only targets seen in the video frame, pass 0..1000 normalized coordinates (0=left/top, 1000=right/bottom) with coordinate_space="normalized".`,
    `Controls @(cx,cy)[wxh]: ${compactNodes.slice(0, 2800)}`,
  ].join("\n");
}

interface LiveSessionState {
  id: number;
  protocol: RealtimeProtocolKind;
  ws: WebSocketConnection;
  stopped: boolean;
  micTimer: ReturnType<typeof setInterval> | null;
  micBusy: boolean;
  visionTimer: ReturnType<typeof setInterval> | null;
  visionBusy: boolean;
  lastUiSignature: string;
  lastFrameScreen: CapturedScreen | null;
  lastFrameSentAt: number;
  lastLogicalWidth: number;
  lastCursorLabel: string;
  screenPermWarned: boolean;
  lastOpenAiImageItemId: string | null;
  lastOpenAiUiItemId: string | null;
  openAiItemSeq: number;
  requestVisualFrame: (
    reason: "init" | "speech" | "ui_change" | "sparse" | "periodic" | "tool_after",
  ) => Promise<void>;
  setLiveStatus: (label: string, forceCursor?: boolean) => void;
}

let liveSession: LiveSessionState | null = null;
let liveSessionSeq = 0;

function parseArgsSafe(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return { raw };
    }
  }
  return {};
}

function resolveRealtimeUrl(
  preset: ProviderPreset,
  creds: ProviderCredentials,
  model: string,
): string {
  if (preset.realtimeProtocol === "gemini-live") {
    const base =
      preset.realtimeWsUrl ||
      "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
    return `${base}?key=${encodeURIComponent(creds.apiKey.trim())}`;
  }

  if (preset.realtimeWsUrl) {
    const sep = preset.realtimeWsUrl.includes("?") ? "&" : "?";
    return `${preset.realtimeWsUrl}${sep}model=${encodeURIComponent(model)}`;
  }

  const httpBase = (creds.baseUrl || preset.defaultBaseUrl).trim().replace(/\/+$/, "");
  const wsBase = httpBase.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");
  const endpoint = wsBase.endsWith("/realtime") ? wsBase : `${wsBase}/realtime`;
  return `${endpoint}?model=${encodeURIComponent(model)}`;
}

function buildRealtimeHeaders(
  protocol: RealtimeProtocolKind,
  preset: ProviderPreset,
  creds: ProviderCredentials,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (protocol !== "gemini-live" && creds.apiKey.trim()) {
    headers.Authorization = `Bearer ${creds.apiKey.trim()}`;
  }
  if (protocol === "openai-realtime" && preset.id === "openai") {
    headers["OpenAI-Beta"] = "realtime=v1";
  }
  return headers;
}

export function supportsNativeRealtime(preset: ProviderPreset): boolean {
  return Boolean(preset.realtimeProtocol);
}

export function toggleRealtimeMute(): boolean {
  const next = !realtimeLiveMuted();
  realtimeLiveMuted.set(next);
  if (realtimeLiveActive() && liveSession && !liveSession.stopped) {
    liveSession.setLiveStatus(next ? "已静音" : "聆听中…", true);
  }
  return next;
}

export function interruptRealtimeSpeech(): void {
  flushStreamAudioQueue();
  if (liveSession && !liveSession.stopped && liveSession.protocol !== "gemini-live") {
    void liveSession.ws.write(JSON.stringify({ type: "response.cancel" })).catch(() => undefined);
  }
}

export async function stopLiveRealtimeSession(): Promise<void> {
  const wasConnecting = realtimeLiveConnecting();
  const cur = liveSession;
  liveSession = null;
  liveSessionSeq += 1;
  realtimeLiveConnecting.set(false);
  realtimeLiveActive.set(false);
  realtimeConnected.set(false);
  realtimeLiveMuted.set(false);
  realtimeLiveStatus.set("未连接");

  if (cur) {
    cur.stopped = true;
    if (cur.micTimer) clearInterval(cur.micTimer);
    if (cur.visionTimer) clearInterval(cur.visionTimer);
    try {
      await cur.ws.close(1000, "live session stopped");
    } catch {
      // Ignore
    }
    try {
      cur.ws.dispose();
    } catch {
      // Ignore
    }
  }

  if (cur || wasConnecting) {
    flushStreamAudioQueue();
    await Promise.all([
      Native.voiceStreamStop().catch(() => undefined),
      Native.voiceStreamStopAudio().catch(() => undefined),
      Native.virtualCursor({ cmd: "hide" }).catch(() => undefined),
    ]);
  }
}

async function connectWebSocketWithTimeout(
  url: string,
  headers: Record<string, string>,
  timeoutMs = 12000,
): Promise<WebSocketConnection> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error("连接实时语音服务超时，请检查网络或代理设置"));
    }, timeoutMs);
  });
  try {
    return await Promise.race([
      wsConnect(url, Object.keys(headers).length > 0 ? { headers } : undefined),
      timeoutPromise,
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Starts a TRUE Full-Duplex Realtime Voice Call with unified adaptive screen perception
 * (live Accessibility UI tree + smart on-demand lightweight visual frames) and parallel
 * mic + WebSocket startup for minimal wake latency.
 */
export async function startLiveRealtimeSession(params: {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  systemPrompt: string;
  tools: ToolSpec[];
  callbacks: LiveRealtimeCallbacks;
}): Promise<void> {
  const protocol = params.preset.realtimeProtocol;
  if (!protocol) {
    throw new Error(`${params.preset.shortName} 暂不支持原生实时语音协议（请切换 OpenAI / Gemini / 千问）`);
  }

  const model = (
    params.creds.realtimeModel ||
    params.preset.defaultRealtimeModel ||
    params.creds.model
  ).trim();
  if (!model) {
    throw new Error("请先在设置中填写实时模型 ID");
  }
  if (!params.creds.apiKey.trim() && params.preset.id !== "custom") {
    throw new Error(`请先在设置中配置 ${params.preset.shortName} 的 API Key`);
  }

  if (activeSocket) {
    await closeRealtimeSession();
  }
  if (liveSession || realtimeLiveConnecting()) {
    await stopLiveRealtimeSession();
  }

  const sessionId = ++liveSessionSeq;
  realtimeLiveConnecting.set(true);
  realtimeLiveStatus.set("连接中…");
  void Native.virtualCursor({
    cmd: "mode",
    mode: "spinner",
    label: "连接中…",
    follow: true,
  }).catch(() => undefined);

  const url = resolveRealtimeUrl(params.preset, params.creds, model);
  const headers = buildRealtimeHeaders(protocol, params.preset, params.creds);
  const inputSampleRate = protocol === "openai-realtime" ? 24000 : 16000;

  const connectAndSetupWs = async (): Promise<WebSocketConnection> => {
    const ws = await connectWebSocketWithTimeout(url, headers);
    try {
      // Configure Full-Duplex native Audio + Function Calling per vendor protocol
      if (protocol === "gemini-live") {
        const modelPath = model.startsWith("models/") ? model : `models/${model}`;
        await ws.write(
          JSON.stringify({
            setup: {
              model: modelPath,
              generationConfig: {
                responseModalities: ["AUDIO"],
              },
              realtimeInputConfig: {
                automaticActivityDetection: {
                  disabled: false,
                  startOfSpeechSensitivity: "START_SENSITIVITY_LOW",
                  endOfSpeechSensitivity: "END_SENSITIVITY_LOW",
                  prefixPaddingMs: 180,
                  silenceDurationMs: 750,
                },
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              systemInstruction: {
                parts: [{ text: params.systemPrompt }],
              },
              tools:
                params.tools.length > 0
                  ? [
                      {
                        functionDeclarations: formatGeminiFunctionDeclarations(params.tools),
                      },
                    ]
                  : undefined,
            },
          }),
        );

        const setupFrame = await ws.read();
        if (setupFrame === null) {
          throw new Error("Gemini Live 握手被服务端关闭，请检查模型名称与 API Key");
        }
      } else if (protocol === "qwen-realtime") {
        await ws.write(
          JSON.stringify({
            type: "session.update",
            session: {
              modalities: ["text", "audio"],
              instructions: params.systemPrompt,
              input_audio_format: "pcm16",
              output_audio_format: "pcm16",
              turn_detection: {
                type: "server_vad",
                threshold: 0.72,
                silence_duration_ms: 780,
              },
              tools: params.tools.map((t) => ({
                type: "function",
                name: t.name,
                description: t.description,
                parameters: t.parameters,
              })),
              tool_choice: "auto",
            },
          }),
        );
      } else {
        // OpenAI Realtime API
        await ws.write(
          JSON.stringify({
            type: "session.update",
            session: {
              modalities: ["text", "audio"],
              instructions: params.systemPrompt,
              input_audio_format: "pcm16",
              output_audio_format: "pcm16",
              input_audio_transcription: { model: "whisper-1" },
              turn_detection: {
                type: "server_vad",
                threshold: 0.72,
                prefix_padding_ms: 240,
                silence_duration_ms: 780,
              },
              tools: params.tools.map((t) => ({
                type: "function",
                name: t.name,
                description: t.description,
                parameters: t.parameters,
              })),
              tool_choice: "auto",
            },
          }),
        );
      }
      return ws;
    } catch (err) {
      try {
        await ws.close(1000, "setup failed");
        ws.dispose();
      } catch {
        // Ignore
      }
      throw err;
    }
  };

  // Start WebSocket handshake AND CoreAudio mic stream IN PARALLEL to slash wake-up latency!
  let ws: WebSocketConnection | null = null;
  let micStarted = false;
  try {
    const [wsRes, micRes] = await Promise.allSettled([
      connectAndSetupWs(),
      Native.voiceStreamStart(inputSampleRate),
    ]);

    if (wsRes.status === "fulfilled") {
      ws = wsRes.value;
    }
    if (micRes.status === "fulfilled") {
      micStarted = true;
    }

    if (wsRes.status === "rejected") {
      throw wsRes.reason;
    }
    if (micRes.status === "rejected") {
      throw micRes.reason;
    }
    if (!ws || liveSessionSeq !== sessionId) {
      throw new Error("实时连接已取消");
    }
  } catch (err) {
    if (ws) {
      try {
        await ws.close(1000, "start aborted");
        ws.dispose();
      } catch {
        // Ignore
      }
    }
    if (micStarted) {
      await Native.voiceStreamStop().catch(() => undefined);
    }
    if (liveSessionSeq === sessionId) {
      realtimeLiveConnecting.set(false);
      realtimeLiveStatus.set("未连接");
      void Native.virtualCursor({ cmd: "hide" }).catch(() => undefined);
    }
    throw err;
  }

  let frameBusy = false;
  const pushVisualFrame = async (
    reason: "init" | "speech" | "ui_change" | "sparse" | "periodic" | "tool_after",
  ) => {
    if (state.stopped || frameBusy || liveSession?.id !== sessionId) return;
    const now = Date.now();
    const minInterval =
      reason === "init" || reason === "tool_after"
        ? 0
        : reason === "speech"
          ? 850
          : reason === "ui_change"
            ? 1000
            : reason === "sparse"
              ? 1400
              : 2400;
    if (now - state.lastFrameSentAt < minInterval) return;

    frameBusy = true;
    try {
      // Capture at 1:1 macOS logical resolution (capped at 1600px) with crisp JPEG 0.80 so
      // small Chinese UI text, Dock icons, and coordinates match macOS logical points 1:1!
      const targetMaxWidth =
        state.lastLogicalWidth > 0
          ? Math.min(1600, Math.max(1280, Math.round(state.lastLogicalWidth)))
          : 1440;
      const cap = await Native.captureScreen(targetMaxWidth, false, {
        cursorOnly: true,
        quality: 0.8,
      }).catch(() => null);
      if (!cap || state.stopped) {
        if (!cap && !state.screenPermWarned) {
          state.screenPermWarned = true;
          params.callbacks.onSystemNote?.(
            "未获取到屏幕画面，当前仅使用界面结构感知",
            "如需让 Halo 看懂图片、图表或复杂页面，请在权限中心开启「屏幕录制」。",
            true,
          );
        }
        return;
      }

      state.lastFrameSentAt = Date.now();
      if (cap.logicalWidth > 0) {
        state.lastLogicalWidth = cap.logicalWidth;
      }
      const frameScreen: CapturedScreen = cap.screens[0] ?? {
        screenIndex: 1,
        label: `screen 1 (${cap.imageWidth}x${cap.imageHeight})`,
        isCursorScreen: true,
        base64: cap.base64,
        mimeType: cap.mimeType,
        imageWidth: cap.imageWidth,
        imageHeight: cap.imageHeight,
        logicalOriginX: cap.logicalOriginX,
        logicalOriginY: cap.logicalOriginY,
        logicalWidth: cap.logicalWidth,
        logicalHeight: cap.logicalHeight,
      };
      state.lastFrameScreen = frameScreen;
      params.callbacks.onScreenFrame?.(frameScreen);

      if (protocol === "gemini-live") {
        await state.ws
          .write(
            JSON.stringify({
              realtimeInput: {
                video: {
                  mimeType: "image/jpeg",
                  data: cap.base64,
                },
              },
            }),
          )
          .catch(() => undefined);
      } else if (protocol === "qwen-realtime") {
        await state.ws
          .write(
            JSON.stringify({
              type: "input_image_buffer.append",
              image: cap.base64,
            }),
          )
          .catch(() => undefined);
      } else {
        const prevImgId = state.lastOpenAiImageItemId;
        const nextImgId = `halo_img_${++state.openAiItemSeq}`;
        if (prevImgId) {
          await state.ws
            .write(
              JSON.stringify({
                type: "conversation.item.delete",
                item_id: prevImgId,
              }),
            )
            .catch(() => undefined);
        }
        state.lastOpenAiImageItemId = nextImgId;
        await state.ws
          .write(
            JSON.stringify({
              type: "conversation.item.create",
              item: {
                id: nextImgId,
                type: "message",
                role: "user",
                content: [
                  {
                    type: "input_image",
                    image_url: `data:image/jpeg;base64,${cap.base64}`,
                  },
                ],
              },
            }),
          )
          .catch(() => undefined);
      }
    } finally {
      frameBusy = false;
    }
  };

  const setLiveStatus = (label: string, forceCursor = false) => {
    if (state.stopped || liveSession?.id !== sessionId) return;
    realtimeLiveStatus.set(label);
    if (!forceCursor && state.lastCursorLabel === label) return;
    state.lastCursorLabel = label;
    const isAnimated = label.endsWith("…") || label.endsWith("...");
    void Native.virtualCursor({
      cmd: "mode",
      mode: isAnimated ? "spinner" : "pointer",
      label,
      follow: true,
    }).catch(() => undefined);
  };

  const state: LiveSessionState = {
    id: sessionId,
    protocol,
    ws,
    stopped: false,
    micTimer: null,
    micBusy: false,
    visionTimer: null,
    visionBusy: false,
    lastUiSignature: "",
    lastFrameScreen: null,
    lastFrameSentAt: 0,
    lastLogicalWidth: 0,
    lastCursorLabel: "",
    screenPermWarned: false,
    lastOpenAiImageItemId: null,
    lastOpenAiUiItemId: null,
    openAiItemSeq: 0,
    requestVisualFrame: pushVisualFrame,
    setLiveStatus,
  };
  liveSession = state;
  realtimeLiveConnecting.set(false);
  realtimeConnected.set(true);
  realtimeLiveActive.set(true);
  realtimeLiveMuted.set(false);
  realtimeLiveTranscript.set("");
  state.setLiveStatus("聆听中…", true);

  let modelSpeaking = false;
  let toolExecuting = false;
  let lastUiContextSentAt = 0;

  // 1. Live Mic PCM16 Pump (~65ms poll -> ordered forward over WebSocket with reentrancy guard)
  state.micTimer = setInterval(() => {
    if (state.stopped || state.micBusy || liveSession?.id !== sessionId) return;
    state.micBusy = true;
    void (async () => {
      try {
        const polled = await Native.voiceStreamPoll().catch(() => null);
        if (!polled || state.stopped || realtimeLiveMuted() || polled.chunks.length === 0) {
          return;
        }
        // Only refresh visual context when our Rust DSP + Voiceprint gate confirmed genuine speech
        if (protocol === "gemini-live" && polled.gateOpen && polled.level > 0.10) {
          void state.requestVisualFrame("speech");
        }
        for (const b64 of polled.chunks) {
          if (state.stopped) break;
          if (protocol === "gemini-live") {
            await state.ws
              .write(
                JSON.stringify({
                  realtimeInput: {
                    audio: {
                      mimeType: `audio/pcm;rate=${inputSampleRate}`,
                      data: b64,
                    },
                  },
                }),
              )
              .catch(() => undefined);
          } else {
            await state.ws
              .write(
                JSON.stringify({
                  type: "input_audio_buffer.append",
                  audio: b64,
                }),
              )
              .catch(() => undefined);
          }
        }
      } finally {
        state.micBusy = false;
      }
    })();
  }, 65);

  // 2. Unified Adaptive Screen Perception Pump:
  //    - Tracks Accessibility UI tree with EXACT element center coordinates in macOS logical points
  //    - Streams crisp 1:1 logical-resolution visual frames on init, UI change, speech, tool action, and 2.5s heartbeat
  let isFirstTick = true;
  const pushVisionTick = async () => {
    if (state.stopped || state.visionBusy || liveSession?.id !== sessionId) return;
    state.visionBusy = true;
    try {
      const tree = await Native.getUiTree(100).catch(() => null);
      if (state.stopped) return;

      let uiChanged = false;
      const sparseUi = !tree || tree.nodes.length <= 6;

      if (tree) {
        if (tree.logicalWidth > 0) {
          state.lastLogicalWidth = tree.logicalWidth;
        }
        const compactNodes = formatCompactUiNodes(tree, 75);
        const sig = `${tree.frontmostApp}|${tree.windowTitle}|${compactNodes.slice(0, 300)}`;
        const uiCooldownOk = Date.now() - lastUiContextSentAt >= 3200;
        if (sig !== state.lastUiSignature && uiCooldownOk && !modelSpeaking && !toolExecuting) {
          state.lastUiSignature = sig;
          lastUiContextSentAt = Date.now();
          uiChanged = true;

          const ctxText = buildCompactUiContextText(tree, compactNodes);

          if (protocol === "gemini-live") {
            await state.ws
              .write(
                JSON.stringify({
                  clientContent: {
                    turns: [{ role: "user", parts: [{ text: ctxText }] }],
                    turnComplete: false,
                  },
                }),
              )
              .catch(() => undefined);
          } else {
            const prevUiId = state.lastOpenAiUiItemId;
            const nextUiId = `halo_ui_${++state.openAiItemSeq}`;
            if (prevUiId && protocol === "openai-realtime") {
              await state.ws
                .write(
                  JSON.stringify({
                    type: "conversation.item.delete",
                    item_id: prevUiId,
                  }),
                )
                .catch(() => undefined);
            }
            state.lastOpenAiUiItemId = nextUiId;
            await state.ws
              .write(
                JSON.stringify({
                  type: "conversation.item.create",
                  item: {
                    ...(protocol === "openai-realtime" ? { id: nextUiId } : {}),
                    type: "message",
                    role: "user",
                    content: [{ type: "input_text", text: ctxText }],
                  },
                }),
              )
              .catch(() => undefined);
          }
        }
      }

      if (isFirstTick) {
        isFirstTick = false;
        await state.requestVisualFrame("init");
      } else if (uiChanged) {
        await state.requestVisualFrame("ui_change");
      } else if (sparseUi) {
        await state.requestVisualFrame("sparse");
      } else {
        await state.requestVisualFrame("periodic");
      }
    } finally {
      state.visionBusy = false;
    }
  };

  void pushVisionTick();
  state.visionTimer = setInterval(() => {
    void pushVisionTick();
  }, 1200);

  // 3. Background WebSocket receive loop (native PCM24 streaming audio + transcripts + tools + barge-in)
  void (async () => {
    let userTranscriptBuf = "";
    let assistantBuf = "";
    let hasOutputTranscriptionThisTurn = false;
    let pointFiredThisTurn = false;
    let pendingTools: Array<{ callId: string; name: string; args: Record<string, unknown> }> = [];

    const maybeTriggerStreamingPoint = () => {
      if (pointFiredThisTurn) return;
      const parsed = parsePointTag(assistantBuf);
      if (parsed.x !== null && parsed.y !== null) {
        pointFiredThisTurn = true;
        params.callbacks.onPointTag?.(parsed, state.lastFrameScreen);
      }
    };

    const flushUserTranscript = () => {
      const merged = userTranscriptBuf.trim();
      userTranscriptBuf = "";
      if (merged) {
        realtimeLiveTranscript.set(merged);
        params.callbacks.onUserTranscript?.(merged);
      }
    };

    try {
      while (!state.stopped && liveSession?.id === sessionId) {
        const raw = await state.ws.read();
        if (raw === null) break;

        const textFrame = typeof raw === "string" ? raw : new TextDecoder().decode(raw);
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(textFrame) as Record<string, unknown>;
        } catch {
          continue;
        }

        if (protocol === "gemini-live") {
          const va = msg.voiceActivity as Record<string, unknown> | undefined;
          if (va?.voiceActivityType === "ACTIVITY_START") {
            params.callbacks.onTurnStart?.();
            state.setLiveStatus("聆听中…");
            void state.requestVisualFrame("speech");
          } else if (va?.voiceActivityType === "ACTIVITY_END") {
            state.setLiveStatus("思考中…");
          }

          const sc = msg.serverContent as Record<string, unknown> | undefined;
          if (sc) {
            if (sc.interrupted === true) {
              // Instant Barge-in stop when verified owner speaks over model
              modelSpeaking = false;
              flushStreamAudioQueue();
              assistantBuf = "";
              hasOutputTranscriptionThisTurn = false;
              pointFiredThisTurn = false;
              state.setLiveStatus("聆听中…", true);
            }
            const inTrans = sc.inputTranscription as Record<string, unknown> | undefined;
            if (typeof inTrans?.text === "string" && inTrans.text) {
              userTranscriptBuf += inTrans.text;
              realtimeLiveTranscript.set(userTranscriptBuf.trim());
            }
            const outTrans = sc.outputTranscription as Record<string, unknown> | undefined;
            if (typeof outTrans?.text === "string" && outTrans.text) {
              flushUserTranscript();
              hasOutputTranscriptionThisTurn = true;
              assistantBuf += outTrans.text;
              maybeTriggerStreamingPoint();
              params.callbacks.onAssistantText?.(parsePointTag(assistantBuf).spokenText, false);
            }
            const modelTurn = sc.modelTurn as Record<string, unknown> | undefined;
            const parts = (modelTurn?.parts as Array<Record<string, unknown>> | undefined) ?? [];
            for (const part of parts) {
              if (typeof part.text === "string" && part.text && !hasOutputTranscriptionThisTurn) {
                flushUserTranscript();
                assistantBuf += part.text;
                maybeTriggerStreamingPoint();
                params.callbacks.onAssistantText?.(parsePointTag(assistantBuf).spokenText, false);
              }
              const inline = part.inlineData as Record<string, unknown> | undefined;
              if (inline && typeof inline.data === "string" && inline.data) {
                flushUserTranscript();
                modelSpeaking = true;
                state.setLiveStatus("说话中…");
                enqueueStreamAudioPcm(inline.data, 24000);
              }
            }
            if (sc.turnComplete === true) {
              modelSpeaking = false;
              flushUserTranscript();
              if (assistantBuf.trim()) {
                const parsed = parsePointTag(assistantBuf);
                params.callbacks.onAssistantText?.(parsed.spokenText, true);
                if (!pointFiredThisTurn && parsed.x !== null && parsed.y !== null) {
                  params.callbacks.onPointTag?.(parsed, state.lastFrameScreen);
                }
              }
              assistantBuf = "";
              hasOutputTranscriptionThisTurn = false;
              pointFiredThisTurn = false;
              state.setLiveStatus(realtimeLiveMuted() ? "已静音" : "聆听中…", true);
            }
          }

          const toolCall = msg.toolCall as Record<string, unknown> | undefined;
          if (toolCall && Array.isArray(toolCall.functionCalls)) {
            toolExecuting = true;
            flushUserTranscript();
            const calls = toolCall.functionCalls as Array<Record<string, unknown>>;
            const responses: Array<{ id: string; name: string; response: { result: string } }> = [];
            try {
              for (const fc of calls) {
                if (state.stopped) break;
                const name = String(fc.name ?? "");
                const id = String(fc.id ?? `gem_${Date.now()}`);
                const args = parseArgsSafe(fc.args);
                const res = await params.callbacks.onToolCall(name, args);
                responses.push({ id, name, response: { result: res.content } });
              }
              if (!state.stopped) {
                const calledCapture = calls.some((fc) => String(fc.name ?? "") === "capture_screen");
                const touchedUi = calls.some((fc) => {
                  const n = String(fc.name ?? "");
                  return (
                    n === "delegate_desktop_task" ||
                    n === "open_app" ||
                    n === "open_url" ||
                    n === "mouse_click" ||
                    n === "mouse_drag" ||
                    n === "mouse_scroll" ||
                    n === "keyboard_type" ||
                    n === "keyboard_hotkey"
                  );
                });
                const calledCircle = calls.some((fc) => String(fc.name ?? "") === "annotate_screen");
                if (!calledCircle) {
                  state.setLiveStatus("思考中…", true);
                }
                if (calledCapture || touchedUi) {
                  await state.requestVisualFrame("tool_after");
                  const freshTree = await Native.getUiTree(80).catch(() => null);
                  if (freshTree && responses.length > 0) {
                    const last = responses[responses.length - 1];
                    const compact = formatCompactUiNodes(freshTree, 60);
                    last.response = {
                      result: last.response.result,
                      updatedScreenContext: buildCompactUiContextText(freshTree, compact),
                    } as { result: string };
                  }
                }
                await state.ws
                  .write(JSON.stringify({ toolResponse: { functionResponses: responses } }))
                  .catch(() => undefined);
              }
            } finally {
              toolExecuting = false;
            }
          }
        } else {
          // OpenAI Realtime & Qwen-Omni-Realtime event protocol
          const kind = String(msg.type ?? "");
          if (kind === "error") {
            const errObj = msg.error as Record<string, unknown> | undefined;
            const errText = String(errObj?.message || "实时语音通道返回错误");
            params.callbacks.onSystemNote?.("实时通道提示", errText, false);
          } else if (kind === "input_audio_buffer.speech_started") {
            // Instant Barge-in when verified speaker starts speaking + refresh live screen frame!
            modelSpeaking = false;
            params.callbacks.onTurnStart?.();
            flushStreamAudioQueue();
            state.setLiveStatus("聆听中…", true);
            void state.requestVisualFrame("speech");
          } else if (kind === "input_audio_buffer.speech_stopped") {
            state.setLiveStatus("思考中…");
          } else if (kind === "conversation.item.input_audio_transcription.completed") {
            const tr = typeof msg.transcript === "string" ? msg.transcript.trim() : "";
            if (tr) {
              realtimeLiveTranscript.set(tr);
              params.callbacks.onUserTranscript?.(tr);
            }
          } else if (
            kind === "response.text.delta" ||
            kind === "response.audio_transcript.delta"
          ) {
            const delta = typeof msg.delta === "string" ? msg.delta : "";
            if (delta) {
              assistantBuf += delta;
              maybeTriggerStreamingPoint();
              params.callbacks.onAssistantText?.(parsePointTag(assistantBuf).spokenText, false);
            }
          } else if (kind === "response.audio.delta" || kind === "response.output_audio.delta") {
            const delta =
              typeof msg.delta === "string"
                ? msg.delta
                : typeof msg.data === "string"
                  ? msg.data
                  : "";
            if (delta) {
              modelSpeaking = true;
              state.setLiveStatus("说话中…");
              enqueueStreamAudioPcm(delta, 24000);
            }
          } else if (kind === "response.function_call_arguments.done") {
            pendingTools.push({
              callId: String(msg.call_id ?? `rt_${Date.now()}`),
              name: String(msg.name ?? ""),
              args: parseArgsSafe(msg.arguments),
            });
          } else if (kind === "response.done") {
            modelSpeaking = false;
            if (assistantBuf.trim()) {
              const parsed = parsePointTag(assistantBuf);
              params.callbacks.onAssistantText?.(parsed.spokenText, true);
              if (!pointFiredThisTurn && parsed.x !== null && parsed.y !== null) {
                params.callbacks.onPointTag?.(parsed, state.lastFrameScreen);
              }
            }
            assistantBuf = "";
            pointFiredThisTurn = false;

            if (pendingTools.length > 0 && !state.stopped) {
              toolExecuting = true;
              const batch = pendingTools;
              pendingTools = [];
              try {
                const results: Array<{ callId: string; content: string }> = [];
                for (const tc of batch) {
                  if (state.stopped) break;
                  const res = await params.callbacks.onToolCall(tc.name, tc.args);
                  results.push({ callId: tc.callId, content: res.content });
                }
                const calledCircle = batch.some((tc) => tc.name === "annotate_screen");
                const calledCapture = batch.some((tc) => tc.name === "capture_screen");
                const touchedUi = batch.some((tc) =>
                  [
                    "delegate_desktop_task",
                    "open_app",
                    "open_url",
                    "mouse_click",
                    "mouse_drag",
                    "mouse_scroll",
                    "keyboard_type",
                    "keyboard_hotkey",
                  ].includes(tc.name),
                );
                if (!calledCircle) {
                  state.setLiveStatus("思考中…", true);
                }
                if (calledCapture) {
                  await state.requestVisualFrame("tool_after");
                } else if (touchedUi) {
                  await new Promise((r) => setTimeout(r, 320));
                  await state.requestVisualFrame("tool_after");
                }
                for (const r of results) {
                  await state.ws
                    .write(
                      JSON.stringify({
                        type: "conversation.item.create",
                        item: {
                          type: "function_call_output",
                          call_id: r.callId,
                          output: r.content,
                        },
                      }),
                    )
                    .catch(() => undefined);
                }
                await state.ws.write(JSON.stringify({ type: "response.create" })).catch(() => undefined);
              } finally {
                toolExecuting = false;
              }
            } else {
              state.setLiveStatus(realtimeLiveMuted() ? "已静音" : "聆听中…", true);
            }
          }
        }
      }
    } catch (err) {
      if (!state.stopped) {
        params.callbacks.onSystemNote?.(
          "实时语音连接已断开",
          err instanceof Error ? err.message : String(err),
          false,
        );
      }
    } finally {
      if (liveSession?.id === sessionId) {
        await stopLiveRealtimeSession();
      }
    }
  })();
}

export async function closeRealtimeSession(): Promise<void> {
  const cur = activeSocket;
  activeSocket = null;
  if (!liveSession) {
    realtimeConnected.set(false);
  }
  if (cur) {
    try {
      await cur.ws.close(1000, "session closed");
    } catch {
      // Ignore already-closed errors
    }
    try {
      cur.ws.dispose();
    } catch {
      // Ignore
    }
  }
}

async function ensureRealtimeSocket(params: {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  systemPrompt: string;
  tools: ToolSpec[];
}): Promise<{ sock: ActiveSocket; reused: boolean }> {
  const protocol = params.preset.realtimeProtocol;
  if (!protocol) {
    throw new Error(`${params.preset.shortName} 未配置 WebSocket 实时协议`);
  }

  const model = (
    params.creds.realtimeModel ||
    params.preset.defaultRealtimeModel ||
    params.creds.model
  ).trim();
  if (!model) {
    throw new Error("请先填写实时模型名称");
  }
  if (!params.creds.apiKey.trim() && params.preset.id !== "custom") {
    throw new Error(`请先配置 ${params.preset.shortName} 的 API Key`);
  }

  const key = [
    params.preset.id,
    protocol,
    model,
    params.creds.baseUrl,
    fingerprintText(params.creds.apiKey.trim()),
    fingerprintText(params.systemPrompt),
  ].join("|");
  if (activeSocket && activeSocket.key === key && activeSocket.ws.closeCode === null) {
    return { sock: activeSocket, reused: true };
  }

  await closeRealtimeSession();

  const url = resolveRealtimeUrl(params.preset, params.creds, model);
  const headers = buildRealtimeHeaders(protocol, params.preset, params.creds);

  const ws = await connectWebSocketWithTimeout(url, headers, 12000);

  if (protocol === "gemini-live") {
    const modelPath = model.startsWith("models/") ? model : `models/${model}`;
    await ws.write(
      JSON.stringify({
        setup: {
          model: modelPath,
          generationConfig: {
            responseModalities: ["AUDIO"],
          },
          outputAudioTranscription: {},
          systemInstruction: {
            parts: [{ text: params.systemPrompt }],
          },
          tools:
            params.tools.length > 0
              ? [
                  {
                    functionDeclarations: formatGeminiFunctionDeclarations(params.tools),
                  },
                ]
              : undefined,
        },
      }),
    );

    const setupFrame = await ws.read();
    if (setupFrame === null) {
      throw new Error("Gemini Live 握手被服务端关闭");
    }
  } else {
    await ws.write(
      JSON.stringify({
        type: "session.update",
        session: {
          modalities: ["text"],
          instructions: params.systemPrompt,
          tools: params.tools.map((t) => ({
            type: "function",
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
          tool_choice: "auto",
        },
      }),
    );
  }

  activeSocket = { key, protocol, ws, lastImageItemId: null, lastUiItemId: null, itemSeq: 0 };
  realtimeConnected.set(true);
  return { sock: activeSocket, reused: false };
}

/**
 * Executes a single ultra-fast turn over the persistent Realtime WebSocket (for typed prompts).
 * Automatically reconnects once if a previously idle socket closed server-side before responding.
 */
export async function runRealtimeTurn(
  params: {
    preset: ProviderPreset;
    creds: ProviderCredentials;
    systemPrompt: string;
    userText: string;
    tools: ToolSpec[];
    signal?: AbortSignal;
    callbacks: RealtimeTurnCallbacks;
  },
  allowReconnect = true,
): Promise<RealtimeTurnResult> {
  const { sock, reused } = await ensureRealtimeSocket({
    preset: params.preset,
    creds: params.creds,
    systemPrompt: params.systemPrompt,
    tools: params.tools,
  });

  const onAbort = () => {
    void closeRealtimeSession();
  };
  params.signal?.addEventListener("abort", onAbort, { once: true });

  let fullText = "";
  let hasTurnOutputTranscription = false;
  let usedNativeAudio = false;
  let pointFiredThisTurn = false;
  let lastTurnScreen: CapturedScreen | null = null;
  let toolRounds = 0;
  const MAX_REALTIME_TOOL_ROUNDS = 40;

  const pushTurnScreenContext = async (opts?: { videoOnly?: boolean }): Promise<string> => {
    const [tree, cap] = await Promise.all([
      Native.getUiTree(100).catch(() => null),
      Native.captureScreen(1440, true, { cursorOnly: true, quality: 0.82 }).catch(() => null),
    ]);

    if (cap) {
      const frameScreen: CapturedScreen = cap.screens[0] ?? {
        screenIndex: 1,
        label: `screen 1 (${cap.imageWidth}x${cap.imageHeight})`,
        isCursorScreen: true,
        base64: cap.base64,
        mimeType: cap.mimeType,
        imageWidth: cap.imageWidth,
        imageHeight: cap.imageHeight,
        logicalOriginX: cap.logicalOriginX,
        logicalOriginY: cap.logicalOriginY,
        logicalWidth: cap.logicalWidth,
        logicalHeight: cap.logicalHeight,
      };
      lastTurnScreen = frameScreen;
      params.callbacks.onScreenFrame?.(frameScreen);

      if (sock.protocol === "gemini-live") {
        await sock.ws
          .write(
            JSON.stringify({
              realtimeInput: {
                video: { mimeType: "image/jpeg", data: cap.base64 },
              },
            }),
          )
          .catch(() => undefined);
      } else if (sock.protocol === "qwen-realtime") {
        await sock.ws
          .write(
            JSON.stringify({
              type: "input_image_buffer.append",
              image: cap.base64,
            }),
          )
          .catch(() => undefined);
      } else {
        if (sock.lastImageItemId && sock.protocol === "openai-realtime") {
          await sock.ws
            .write(JSON.stringify({ type: "conversation.item.delete", item_id: sock.lastImageItemId }))
            .catch(() => undefined);
        }
        const nextImgId = `halo_turn_img_${++sock.itemSeq}`;
        sock.lastImageItemId = nextImgId;
        await sock.ws
          .write(
            JSON.stringify({
              type: "conversation.item.create",
              item: {
                ...(sock.protocol === "openai-realtime" ? { id: nextImgId } : {}),
                type: "message",
                role: "user",
                content: [
                  {
                    type: "input_image",
                    image_url: `data:image/jpeg;base64,${cap.base64}`,
                  },
                ],
              },
            }),
          )
          .catch(() => undefined);
      }
    }

    let uiContextText = "";
    if (tree) {
      const compactNodes = formatCompactUiNodes(tree, 75);
      uiContextText = buildCompactUiContextText(tree, compactNodes);
      if (!opts?.videoOnly) {
        if (sock.protocol === "gemini-live") {
          await sock.ws
            .write(
              JSON.stringify({
                clientContent: {
                  turns: [{ role: "user", parts: [{ text: uiContextText }] }],
                  turnComplete: false,
                },
              }),
            )
            .catch(() => undefined);
        } else {
          if (sock.lastUiItemId && sock.protocol === "openai-realtime") {
            await sock.ws
              .write(JSON.stringify({ type: "conversation.item.delete", item_id: sock.lastUiItemId }))
              .catch(() => undefined);
          }
          const nextUiId = `halo_turn_ui_${++sock.itemSeq}`;
          sock.lastUiItemId = nextUiId;
          await sock.ws
            .write(
              JSON.stringify({
                type: "conversation.item.create",
                item: {
                  ...(sock.protocol === "openai-realtime" ? { id: nextUiId } : {}),
                  type: "message",
                  role: "user",
                  content: [{ type: "input_text", text: uiContextText }],
                },
              }),
            )
            .catch(() => undefined);
        }
      }
    }
    return uiContextText;
  };

  const maybeTriggerTurnPoint = () => {
    if (pointFiredThisTurn) return;
    const parsed = parsePointTag(fullText);
    if (parsed.x !== null && parsed.y !== null) {
      pointFiredThisTurn = true;
      params.callbacks.onPointTag?.(parsed, lastTurnScreen);
    }
  };

  try {
    // Push crisp live screen frame + UI tree BEFORE userPrompt so single-turn realtime & replay can see!
    await pushTurnScreenContext();

    if (sock.protocol === "gemini-live") {
      await sock.ws.write(
        JSON.stringify({
          clientContent: {
            turns: [{ role: "user", parts: [{ text: params.userText }] }],
            turnComplete: true,
          },
        }),
      );

      while (true) {
        if (params.signal?.aborted) break;
        const raw = await sock.ws.read();
        if (raw === null) {
          realtimeConnected.set(false);
          activeSocket = null;
          if (!params.signal?.aborted && !fullText.trim() && !usedNativeAudio && toolRounds === 0) {
            if (reused && allowReconnect) {
              params.signal?.removeEventListener("abort", onAbort);
              return await runRealtimeTurn(params, false);
            }
            throw new Error("实时连接在回复前被服务端断开");
          }
          break;
        }
        const textFrame =
          typeof raw === "string" ? raw : new TextDecoder().decode(raw);
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(textFrame) as Record<string, unknown>;
        } catch {
          continue;
        }

        const serverContent = msg.serverContent as Record<string, unknown> | undefined;
        if (serverContent) {
          const outTrans = serverContent.outputTranscription as Record<string, unknown> | undefined;
          if (typeof outTrans?.text === "string" && outTrans.text) {
            hasTurnOutputTranscription = true;
            fullText += outTrans.text;
            maybeTriggerTurnPoint();
            params.callbacks.onTextDelta?.(outTrans.text, parsePointTag(fullText).spokenText);
          }
          const modelTurn = serverContent.modelTurn as Record<string, unknown> | undefined;
          const parts = (modelTurn?.parts as Array<Record<string, unknown>> | undefined) ?? [];
          for (const part of parts) {
            if (typeof part.text === "string" && part.text && !hasTurnOutputTranscription) {
              fullText += part.text;
              maybeTriggerTurnPoint();
              params.callbacks.onTextDelta?.(part.text, parsePointTag(fullText).spokenText);
            }
            const inline = part.inlineData as Record<string, unknown> | undefined;
            if (inline && typeof inline.data === "string" && inline.data) {
              usedNativeAudio = true;
              params.callbacks.onNativeAudioChunk?.(inline.data);
            }
          }
          if (serverContent.turnComplete === true) {
            break;
          }
        }

        const toolCall = msg.toolCall as Record<string, unknown> | undefined;
        if (toolCall && Array.isArray(toolCall.functionCalls)) {
          toolRounds += 1;
          if (toolRounds > MAX_REALTIME_TOOL_ROUNDS) {
            break;
          }
          const calls = toolCall.functionCalls as Array<Record<string, unknown>>;
          const responses: Array<{ id: string; name: string; response: { result: string } }> = [];
          for (const fc of calls) {
            if (params.signal?.aborted) break;
            const name = String(fc.name ?? "");
            const id = String(fc.id ?? `gem_${Date.now()}`);
            const args = parseArgsSafe(fc.args);
            const res = await params.callbacks.onToolCall(name, args);
            responses.push({
              id,
              name,
              response: { result: res.content },
            });
          }
          const needsFreshScreen = calls.some((fc) => {
            const n = String(fc.name ?? "");
            return (
              n === "capture_screen" ||
              n === "open_app" ||
              n === "open_url" ||
              n === "mouse_click" ||
              n === "mouse_drag" ||
              n === "mouse_scroll" ||
              n === "keyboard_type" ||
              n === "keyboard_hotkey"
            );
          });
          if (needsFreshScreen && !params.signal?.aborted) {
            // In Gemini Live, NEVER inject `clientContent` before `toolResponse` (breaks turn state!).
            // Send only the video frame via `realtimeInput.video` and embed fresh UI context inside `toolResponse`.
            const freshUiCtx = await pushTurnScreenContext({ videoOnly: true });
            if (freshUiCtx && responses.length > 0) {
              const last = responses[responses.length - 1];
              last.response = {
                result: last.response.result,
                updatedScreenContext: freshUiCtx,
              } as { result: string };
            }
          }
          if (params.signal?.aborted) break;
          await sock.ws.write(
            JSON.stringify({
              toolResponse: { functionResponses: responses },
            }),
          );
        }
      }
    } else {
      await sock.ws.write(
        JSON.stringify({
          type: "conversation.item.create",
          item: {
            type: "message",
            role: "user",
            content: [{ type: "input_text", text: params.userText }],
          },
        }),
      );
      await sock.ws.write(JSON.stringify({ type: "response.create" }));

      let pendingTools: Array<{ callId: string; name: string; args: Record<string, unknown> }> = [];

      while (true) {
        if (params.signal?.aborted) break;
        const raw = await sock.ws.read();
        if (raw === null) {
          realtimeConnected.set(false);
          activeSocket = null;
          if (!params.signal?.aborted && !fullText.trim() && !usedNativeAudio && toolRounds === 0) {
            if (reused && allowReconnect) {
              params.signal?.removeEventListener("abort", onAbort);
              return await runRealtimeTurn(params, false);
            }
            throw new Error("实时连接在回复前被服务端断开");
          }
          break;
        }
        const textFrame =
          typeof raw === "string" ? raw : new TextDecoder().decode(raw);
        let ev: Record<string, unknown>;
        try {
          ev = JSON.parse(textFrame) as Record<string, unknown>;
        } catch {
          continue;
        }

        const kind = String(ev.type ?? "");
        if (kind === "error") {
          const errObj = ev.error as Record<string, unknown> | undefined;
          throw new Error(String(errObj?.message || "实时模型返回错误"));
        }

        if (kind === "response.text.delta" || kind === "response.audio_transcript.delta") {
          const delta = typeof ev.delta === "string" ? ev.delta : "";
          if (delta) {
            fullText += delta;
            maybeTriggerTurnPoint();
            params.callbacks.onTextDelta?.(delta, parsePointTag(fullText).spokenText);
          }
        } else if (kind === "response.audio.delta" || kind === "response.output_audio.delta") {
          const d = typeof ev.delta === "string" ? ev.delta : typeof ev.data === "string" ? ev.data : "";
          if (d) {
            usedNativeAudio = true;
            params.callbacks.onNativeAudioChunk?.(d);
          }
        } else if (kind === "response.function_call_arguments.done") {
          pendingTools.push({
            callId: String(ev.call_id ?? `rt_${Date.now()}`),
            name: String(ev.name ?? ""),
            args: parseArgsSafe(ev.arguments),
          });
        } else if (kind === "response.done") {
          if (pendingTools.length > 0) {
            toolRounds += 1;
            if (toolRounds > MAX_REALTIME_TOOL_ROUNDS) {
              break;
            }
            const batch = pendingTools;
            pendingTools = [];
            const results: Array<{ callId: string; content: string }> = [];
            for (const tc of batch) {
              if (params.signal?.aborted) break;
              const res = await params.callbacks.onToolCall(tc.name, tc.args);
              results.push({ callId: tc.callId, content: res.content });
            }
            for (const r of results) {
              await sock.ws.write(
                JSON.stringify({
                  type: "conversation.item.create",
                  item: {
                    type: "function_call_output",
                    call_id: r.callId,
                    output: r.content,
                  },
                }),
              );
            }
            if (!params.signal?.aborted) {
              await pushTurnScreenContext();
            }
            await sock.ws.write(JSON.stringify({ type: "response.create" }));
            continue;
          }
          break;
        }
      }
    }

    return { text: fullText.trim(), usedNativeAudio };
  } catch (err) {
    await closeRealtimeSession();
    throw err;
  } finally {
    params.signal?.removeEventListener("abort", onAbort);
  }
}
