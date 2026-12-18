import { signal } from "nsh";
import { connect as wsConnect, type WebSocketConnection } from "websocket";
import { Native, type CapturedScreen, type UiTreeResult } from "../native";
import {
  extractGeminiTokenUsage,
  extractOpenAITokenUsage,
  formatGeminiFunctionDeclarations,
  type TokenUsage,
  type ToolSpec,
} from "./client";
import {
  REALTIME_VOICE_OPTIONS,
  type ProviderCredentials,
  type ProviderPreset,
  type RealtimeProtocolKind,
  type ThinkingLevel,
} from "./providers";

/**
 * Native WebSocket Full-Duplex Realtime Engine (OpenAI Realtime / Gemini Live / Qwen-Omni Realtime):
 *   - Live streaming PCM16 microphone input (16kHz / 24kHz) -> WebSocket (started in parallel with WS handshake)
 *   - Unified adaptive screen perception:
 *     * Always syncs compact Accessibility UI tree on change (exact logical coordinates & active window)
 *     * Smartly pushes lightweight cursor-screen JPEG frames on connect, speech start, UI change, or visual-only apps
 *   - Live gapless PCM24 native audio playback with <10ms Server-VAD barge-in
 *   - Inline `[POINT:x,y:label]` visual cursor flight pointing, real-time function calling, and live token usage tracking
 */

export type RealtimeInteractionMode = "live" | "ptt";

export const realtimeConnected = signal(false);
export const realtimeLiveConnecting = signal(false);
export const realtimeLiveActive = signal(false);
export const realtimeSessionMode = signal<"idle" | "live" | "ptt">("idle");
export const realtimePttHolding = signal(false);
export const realtimePttStandby = signal(false);
export const realtimeLiveStatus = signal<string>("未连接");
export const realtimeLiveMuted = signal(false);
export const realtimeLiveTranscript = signal<string>("");

export interface LiveToolCallContext {
  callId: string;
  delegationId?: string;
  onProgress?: (note: string, speakable?: boolean) => void;
}

export interface LiveToolCallResult {
  content: string;
  ok: boolean;
  cancelled?: boolean;
  stale?: boolean;
}

export interface LiveRealtimeCallbacks {
  onTurnStart?: () => void;
  onScreenFrame?: (screen: CapturedScreen) => void;
  onUserTranscriptDelta?: (partialText: string) => void;
  onUserTranscript?: (text: string) => void;
  onAssistantText?: (text: string, isFinal: boolean) => void;
  onToolCall: (
    name: string,
    args: Record<string, unknown>,
    ctx?: LiveToolCallContext,
  ) => Promise<LiveToolCallResult>;
  onPointTag?: (point: ParsedPointTag, screen: CapturedScreen | null) => void;
  onSystemNote?: (title: string, detail?: string, ok?: boolean) => void;
  onUsage?: (usage: TokenUsage) => void;
  onSessionStopped?: () => void;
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

let audioPlaySeq = 1;
let audioPlayChain: Promise<void> = Promise.resolve();

function enqueueStreamAudioPcm(base64Pcm: string, sampleRate = 24000, turnGen = audioPlaySeq): void {
  const mySeq = turnGen;
  audioPlayChain = audioPlayChain
    .then(async () => {
      if (mySeq !== audioPlaySeq) return;
      await Native.voiceStreamPlayPcm(base64Pcm, sampleRate, mySeq).catch(() => undefined);
    })
    .catch(() => undefined);
}

function flushStreamAudioQueue(): void {
  audioPlaySeq += 1;
  void Native.voiceStreamStopAudio().catch(() => undefined);
}

function formatCompactNodeList(nodes: UiTreeResult["nodes"], maxItems = 75): string {
  return nodes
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

function formatCompactUiNodes(tree: UiTreeResult, maxItems = 75): string {
  return formatCompactNodeList(tree.nodes, maxItems);
}

function formatCompactOverlayNodes(tree: UiTreeResult, maxPerOverlay = 35): string {
  const overlays = tree.systemOverlays ?? [];
  if (overlays.length === 0) return "";
  return overlays
    .filter((ov) => Array.isArray(ov.nodes) && ov.nodes.length > 0)
    .map(
      (ov) =>
        `[${ov.appName}${ov.hiddenFromScreenshot ? " (hidden from video by macOS)" : ""}]: ${formatCompactNodeList(ov.nodes, maxPerOverlay)}`,
    )
    .join("\n");
}

function buildCompactUiContextText(tree: UiTreeResult, compactNodes: string): string {
  const overlaySection = formatCompactOverlayNodes(tree, 35);
  return [
    `[Live Screen UI Context — logical display ${Math.round(tree.logicalWidth)}x${Math.round(tree.logicalHeight)}]`,
    `Frontmost app: ${tree.frontmostApp || "Desktop"} | Window: ${tree.windowTitle || "(untitled)"}`,
    `Coordinate rules: (1) For any control listed below (including Active System Overlays), pass its EXACT @(cx,cy) with coordinate_space="logical" (0px error). (2) For visual-only targets seen in the video frame, pass 0..1000 normalized coordinates (0=left/top, 1000=right/bottom) with coordinate_space="normalized".`,
    ...(overlaySection ? [`Active System Overlays:\n${overlaySection.slice(0, 1600)}`] : []),
    `Controls @(cx,cy)[wxh]: ${compactNodes.slice(0, 2800)}`,
  ].join("\n");
}

export type RealtimeFrameReason =
  | "init"
  | "speech"
  | "ui_change"
  | "sparse"
  | "periodic"
  | "tool_after";

/**
 * Computes minimum interval between Realtime visual frames, relaxing periodic/sparse heartbeats
 * automatically when concurrent macOS screen recording is detected to prevent CPU/GPU contention.
 */
export function resolveRealtimeFrameIntervalMs(
  reason: RealtimeFrameReason,
  recordingActive: boolean,
): number {
  if (reason === "init" || reason === "tool_after") return 0;
  if (reason === "speech") return recordingActive ? 1200 : 1000;
  if (reason === "ui_change") return recordingActive ? 1600 : 1200;
  if (reason === "sparse") return recordingActive ? 3000 : 2000;
  return recordingActive ? 5000 : 3200;
}

export function shouldRefreshStaticVideoFrame(params: {
  reason: RealtimeFrameReason;
  nowMs: number;
  lastVideoUploadedAt: number;
  recordingActive: boolean;
}): boolean {
  if (params.reason === "init" || params.reason === "tool_after") return true;
  const elapsed = params.nowMs - params.lastVideoUploadedAt;
  if (params.reason === "speech") {
    return elapsed >= 1100;
  }
  return elapsed >= (params.recordingActive ? 6000 : 4000);
}

interface LiveSessionState {
  id: number;
  protocol: RealtimeProtocolKind;
  useOpenAiLive?: boolean;
  interactionMode: RealtimeInteractionMode;
  inputSampleRate: number;
  ws: WebSocketConnection;
  stopped: boolean;
  micTimer: ReturnType<typeof setInterval> | null;
  micBusy: boolean;
  visionTimer: ReturnType<typeof setInterval> | null;
  visionBusy: boolean;
  pttWarmIdleTimer: ReturnType<typeof setTimeout> | null;
  lastUiSignature: string;
  lastFrameScreen: CapturedScreen | null;
  lastFrameSentAt: number;
  lastVideoUploadedAt: number;
  lastFrameHash: string;
  recordingActive: boolean;
  lastLogicalWidth: number;
  lastCursorLabel: string;
  lastCursorMode: string;
  screenPermWarned: boolean;
  lastOpenAiImageItemId: string | null;
  openAiItemSeq: number;
  requestVisualFrame: (reason: RealtimeFrameReason) => Promise<void>;
  setLiveStatus: (label: string, mode?: "live" | "spinner" | "pointer", forceCursor?: boolean) => void;
  interruptCurrentTurn: (userIsSpeaking: boolean, notifyServerCancel?: boolean) => void;
  beginPttPress: () => void;
  commitPttRelease: () => Promise<void>;
  cancelPttTurn: () => void;
  onMuteChanged: (muted: boolean) => void;
  setToolStatusLabel: (label: string) => void;
  onSessionStopped?: () => void;
}

function friendlyLiveToolLabel(name: string): string {
  switch (name) {
    case "delegate_desktop_task":
      return "精准操控中…";
    case "capture_screen":
      return "查看屏幕…";
    case "get_ui_tree":
      return "识别界面…";
    case "mouse_click":
      return "点击目标…";
    case "mouse_move":
      return "移动光标…";
    case "mouse_drag":
      return "拖拽中…";
    case "mouse_scroll":
      return "滚动页面…";
    case "keyboard_type":
      return "输入文字…";
    case "keyboard_hotkey":
      return "按下快捷键…";
    case "open_app":
    case "open_url":
    case "open_path":
      return "打开中…";
    case "web_search":
    case "web_fetch":
      return "联网查找…";
    case "annotate_screen":
      return "画圈标注…";
    case "clipboard_read":
    case "clipboard_write":
      return "处理剪贴板…";
    case "load_skill":
      return "加载技能…";
    case "run_shell":
      return "处理中…";
    default:
      if (name.startsWith("memory_")) return "整理记忆…";
      if (name.startsWith("mcp__")) return "调用扩展工具…";
      return "执行操作…";
  }
}

let liveSession: LiveSessionState | null = null;
let liveSessionSeq = 0;
let pendingPttCommitAfterConnect = false;
let pendingPttCancelDuringConnect = false;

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

export function isGeminiInteractionsLiveModel(model: string): boolean {
  const low = model.trim().toLowerCase();
  return low.includes("duplex") || low.includes("interactions");
}

export function isOpenAiLiveModel(model: string): boolean {
  return model.trim().toLowerCase().startsWith("gpt-live");
}

export function isQwenFullDuplexModel(model: string): boolean {
  return /^qwen(3\.8|4).*omni.*realtime/i.test(model.trim());
}

export function isFullDuplexRealtimeModel(protocol: RealtimeProtocolKind, model: string): boolean {
  return (
    (protocol === "gemini-live" && isGeminiInteractionsLiveModel(model)) ||
    (protocol === "openai-realtime" && isOpenAiLiveModel(model)) ||
    (protocol === "qwen-realtime" && isQwenFullDuplexModel(model))
  );
}

export function buildGeminiInteractionFunctionResultPayload(params: {
  callId: string;
  name: string;
  content: string;
  ok: boolean;
  updatedScreenContext?: string;
}): Record<string, unknown> {
  let resultObj: Record<string, unknown>;
  try {
    const parsed = JSON.parse(params.content) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      resultObj = { ...(parsed as Record<string, unknown>) };
    } else {
      resultObj = { output: params.content };
    }
  } catch {
    resultObj = { output: params.content };
  }
  const screenCtx = params.updatedScreenContext?.trim();
  if (screenCtx) {
    resultObj.screen_context = screenCtx;
  }
  return {
    event_type: "function_result",
    call_id: params.callId,
    name: params.name,
    is_error: !params.ok,
    result: resultObj,
  };
}

export function buildOpenAiDelegationInstruction(params: {
  rawPrompt: string;
  currentTranscript: string;
  lastUtterance: string;
  recentTurns: string[];
}): string {
  const raw = params.rawPrompt.trim();
  if (raw) return raw;
  const primary = params.currentTranscript.trim() || params.lastUtterance.trim();
  const contextLines = params.recentTurns
    .filter((t) => !primary || !t.includes(primary))
    .slice(-4);
  if (primary) {
    return contextLines.length > 0
      ? `${primary}\n\n最近对话参考:\n${contextLines.join("\n")}`
      : primary;
  }
  if (contextLines.length > 0) {
    return contextLines.join("\n");
  }
  return "观察当前屏幕并完成用户刚才提出的桌面操作";
}

export function mapGeminiDuplexThinkingLevel(level?: ThinkingLevel): "low" | "medium" | "high" {
  if (level === "high") return "high";
  if (level === "medium") return "medium";
  return "low";
}

export function resolveQwenRealtimeVoice(model: string, voice?: string): string {
  const cleanVoice = voice?.trim() || "";
  const isOpenAiVoice =
    !cleanVoice || REALTIME_VOICE_OPTIONS.some((v) => v.id === cleanVoice.toLowerCase());
  if (isOpenAiVoice) {
    return isQwenFullDuplexModel(model) ? "Tina" : "Cherry";
  }
  return cleanVoice;
}

export function extractInteractionFunctionCall(msg: Record<string, unknown>): {
  callId: string;
  name: string;
  args: Record<string, unknown>;
} {
  const step =
    msg.step && typeof msg.step === "object" && !Array.isArray(msg.step)
      ? (msg.step as Record<string, unknown>)
      : null;
  const nested =
    msg.function_call && typeof msg.function_call === "object" && !Array.isArray(msg.function_call)
      ? (msg.function_call as Record<string, unknown>)
      : step?.function_call &&
          typeof step.function_call === "object" &&
          !Array.isArray(step.function_call)
        ? (step.function_call as Record<string, unknown>)
        : null;
  const callId = String(
    msg.call_id ?? msg.id ?? step?.call_id ?? step?.id ?? nested?.id ?? `int_${Date.now()}`,
  );
  const name = String(msg.name ?? step?.name ?? nested?.name ?? "").trim();
  const rawArgs =
    msg.args ??
    msg.arguments ??
    step?.args ??
    step?.arguments ??
    nested?.args ??
    nested?.arguments;
  return {
    callId,
    name,
    args: parseArgsSafe(rawArgs),
  };
}

export function resolveRealtimeUrl(
  preset: ProviderPreset,
  creds: ProviderCredentials,
  model: string,
): string {
  if (preset.realtimeProtocol === "gemini-live") {
    const httpBase = (creds.baseUrl || "").trim().replace(/\/+$/, "");
    const isCustomBase =
      Boolean(httpBase) && httpBase !== "https://generativelanguage.googleapis.com/v1beta";
    if (isGeminiInteractionsLiveModel(model)) {
      if (isCustomBase) {
        const wsBase = httpBase.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");
        const endpoint = wsBase.endsWith("/interactions/live")
          ? wsBase
          : `${wsBase}/interactions/live`;
        return `${endpoint}?key=${encodeURIComponent(creds.apiKey.trim())}`;
      }
      return `wss://generativelanguage.googleapis.com/v1beta/interactions/live?key=${encodeURIComponent(creds.apiKey.trim())}`;
    }
    const base = isCustomBase
      ? `${httpBase.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://")}/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent`
      : preset.realtimeWsUrl ||
        "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
    return `${base}?key=${encodeURIComponent(creds.apiKey.trim())}`;
  }

  if (preset.realtimeProtocol === "qwen-realtime") {
    const httpBase = (creds.baseUrl || "").trim().replace(/\/+$/, "");
    const isCustomBase = Boolean(httpBase) && httpBase !== preset.defaultBaseUrl;
    if (isCustomBase) {
      const wsRoot = httpBase
        .replace(/\/compatible-mode\/v1$/i, "")
        .replace(/\/v1$/i, "")
        .replace(/^https:\/\//i, "wss://")
        .replace(/^http:\/\//i, "ws://");
      const endpoint = wsRoot.endsWith("/api-ws/v1/realtime")
        ? wsRoot
        : `${wsRoot}/api-ws/v1/realtime`;
      const sep = endpoint.includes("?") ? "&" : "?";
      return `${endpoint}${sep}model=${encodeURIComponent(model)}`;
    }
    const base = preset.realtimeWsUrl || "wss://dashscope.aliyuncs.com/api-ws/v1/realtime";
    const sep = base.includes("?") ? "&" : "?";
    return `${base}${sep}model=${encodeURIComponent(model)}`;
  }

  if (preset.realtimeProtocol === "openai-realtime" && isOpenAiLiveModel(model)) {
    const httpBase = (creds.baseUrl || preset.defaultBaseUrl).trim().replace(/\/+$/, "");
    if (!httpBase || httpBase === "https://api.openai.com/v1") {
      return "wss://api.openai.com/v1/live/sessions";
    }
    const wsBase = httpBase.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");
    return wsBase.endsWith("/live/sessions") ? wsBase : `${wsBase}/live/sessions`;
  }

  if (preset.realtimeProtocol === "openai-realtime" && preset.id === "openai") {
    const httpBase = (creds.baseUrl || preset.defaultBaseUrl).trim().replace(/\/+$/, "");
    const wsBase = httpBase.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");
    const endpoint = wsBase.endsWith("/realtime") ? wsBase : `${wsBase}/realtime`;
    return `${endpoint}?model=${encodeURIComponent(model)}`;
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
  model: string,
): Record<string, string> {
  const headers: Record<string, string> = {};
  if (protocol !== "gemini-live" && creds.apiKey.trim()) {
    headers.Authorization = `Bearer ${creds.apiKey.trim()}`;
  }
  if (protocol === "openai-realtime" && preset.id === "openai" && !isOpenAiLiveModel(model)) {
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
  void Native.voiceStreamSetMuted(next).catch(() => undefined);
  if (realtimeLiveActive() && liveSession && !liveSession.stopped) {
    liveSession.onMuteChanged(next);
  }
  return next;
}

export function setRealtimeLiveToolStatus(label: string): void {
  if (realtimeLiveActive() && liveSession && !liveSession.stopped) {
    liveSession.setToolStatusLabel(label);
  }
}

export function sendRealtimeLiveContextNote(
  content: string,
  opts?: { speakable?: boolean; delegationId?: string | null },
): void {
  if (!liveSession || liveSession.stopped || !liveSession.useOpenAiLive) return;
  const clean = content.replace(/\s+/g, " ").trim().slice(0, 450);
  if (!clean) return;
  const eventType = opts?.speakable ? "session.commentary.append" : "session.thinking.append";
  void liveSession.ws
    .write(
      JSON.stringify({
        type: eventType,
        delegation_id: opts?.delegationId ?? null,
        content: clean,
      }),
    )
    .catch(() => undefined);
}

export function buildRealtimeSessionSetupPayload(params: {
  protocol: RealtimeProtocolKind;
  model: string;
  systemPrompt: string;
  tools: ToolSpec[];
  interactionMode: RealtimeInteractionMode;
  voice?: string;
  thinkingLevel?: ThinkingLevel;
}): Record<string, unknown> {
  const cleanModel = params.model.replace(/^models\//i, "").trim();
  const isPtt = params.interactionMode === "ptt";
  const voice = params.voice?.trim() || "coral";

  if (params.protocol === "gemini-live" && isGeminiInteractionsLiveModel(params.model)) {
    return {
      event_type: "interaction.create",
      model: cleanModel,
      store: false,
      system_instruction: params.systemPrompt,
      response_modalities: ["audio"],
      generation_config: {
        thinking_level: mapGeminiDuplexThinkingLevel(params.thinkingLevel),
      },
      ...(params.tools.length > 0
        ? {
            tools: formatGeminiFunctionDeclarations(params.tools).map((decl) => ({
              type: "function",
              name: decl.name,
              description: decl.description,
              ...(decl.parameters ? { parameters: decl.parameters } : {}),
            })),
          }
        : {}),
    };
  }

  if (params.protocol === "gemini-live") {
    const modelPath = params.model.startsWith("models/") ? params.model : `models/${params.model}`;
    return {
      setup: {
        model: modelPath,
        generationConfig: {
          responseModalities: ["AUDIO"],
        },
        realtimeInputConfig: {
          automaticActivityDetection: isPtt
            ? { disabled: true }
            : {
                disabled: false,
                startOfSpeechSensitivity: "START_SENSITIVITY_HIGH",
                endOfSpeechSensitivity: "END_SENSITIVITY_LOW",
                prefixPaddingMs: 200,
                silenceDurationMs: 550,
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
    };
  }

  if (params.protocol === "qwen-realtime") {
    const qwenVoice = resolveQwenRealtimeVoice(cleanModel, params.voice);
    return {
      type: "session.update",
      session: {
        modalities: ["text", "audio"],
        instructions: params.systemPrompt,
        voice: qwenVoice,
        input_audio_format: "pcm16",
        output_audio_format: "pcm16",
        turn_detection: isPtt
          ? null
          : isQwenFullDuplexModel(cleanModel)
            ? {
                type: "semantic_vad",
                threshold: 0.5,
                silence_duration_ms: 600,
              }
            : {
                type: "server_vad",
                threshold: 0.5,
                silence_duration_ms: 550,
              },
        tools: params.tools.map((t) => ({
          type: "function",
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        })),
        tool_choice: "auto",
      },
    };
  }

  if (params.protocol === "openai-realtime" && isOpenAiLiveModel(params.model)) {
    return {
      type: "session.start",
      event_id: `evt_start_${Date.now()}`,
      session: {
        model: cleanModel,
        instructions: params.systemPrompt,
        audio: {
          format: {
            type: "audio/pcm",
            rate: 24000,
          },
          output: {
            voice,
          },
        },
        delegation: {
          type: "client",
        },
      },
    };
  }

  return {
    type: "session.update",
    session: {
      modalities: ["text", "audio"],
      instructions: params.systemPrompt,
      voice,
      input_audio_format: "pcm16",
      output_audio_format: "pcm16",
      input_audio_transcription: { model: "whisper-1" },
      turn_detection: isPtt
        ? null
        : {
            type: "server_vad",
            threshold: 0.5,
            prefix_padding_ms: 300,
            silence_duration_ms: 550,
          },
      tools: params.tools.map((t) => ({
        type: "function",
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      })),
      tool_choice: "auto",
    },
  };
}

export function beginRealtimePttPress(): void {
  if (liveSession && !liveSession.stopped) {
    liveSession.beginPttPress();
  }
}

export async function commitRealtimePttRelease(): Promise<void> {
  if (liveSession && !liveSession.stopped) {
    await liveSession.commitPttRelease();
    return;
  }
  if (realtimeLiveConnecting()) {
    pendingPttCommitAfterConnect = true;
    realtimePttHolding.set(false);
  }
}

export function cancelRealtimePttTurn(): void {
  if (liveSession && !liveSession.stopped) {
    liveSession.cancelPttTurn();
    return;
  }
  if (realtimeLiveConnecting()) {
    pendingPttCancelDuringConnect = true;
    realtimePttHolding.set(false);
    void stopLiveRealtimeSession();
  }
}

export function interruptRealtimeSpeech(): void {
  if (liveSession && !liveSession.stopped) {
    liveSession.interruptCurrentTurn(false, true);
    return;
  }
  flushStreamAudioQueue();
}

export async function stopLiveRealtimeSession(): Promise<void> {
  const wasConnecting = realtimeLiveConnecting();
  const cur = liveSession;
  liveSession = null;
  liveSessionSeq += 1;
  pendingPttCommitAfterConnect = false;
  pendingPttCancelDuringConnect = false;
  realtimeLiveConnecting.set(false);
  realtimeLiveActive.set(false);
  realtimeConnected.set(false);
  realtimeSessionMode.set("idle");
  realtimePttHolding.set(false);
  realtimePttStandby.set(false);
  realtimeLiveMuted.set(false);
  realtimeLiveTranscript.set("");
  realtimeLiveStatus.set("未连接");

  if (cur) {
    cur.stopped = true;
    try {
      cur.onSessionStopped?.();
    } catch {
      // Ignore
    }
    if (cur.micTimer) clearInterval(cur.micTimer);
    if (cur.visionTimer) clearInterval(cur.visionTimer);
    if (cur.pttWarmIdleTimer) clearTimeout(cur.pttWarmIdleTimer);
    if (cur.useOpenAiLive) {
      try {
        await cur.ws.write(JSON.stringify({ type: "session.close" }));
      } catch {
        // Ignore
      }
    }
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
      Native.stopCaptureStream().catch(() => undefined),
      Native.voiceStreamSetMuted(false).catch(() => undefined),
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
  interactionMode?: RealtimeInteractionMode;
  voice?: string;
  thinkingLevel?: ThinkingLevel;
  callbacks: LiveRealtimeCallbacks;
}): Promise<void> {
  const interactionMode: RealtimeInteractionMode = params.interactionMode ?? "live";
  const protocol = params.preset.realtimeProtocol;
  if (!protocol) {
    throw new Error(`${params.preset.shortName} 暂不支持实时语音，请切换 OpenAI、Gemini 或千问`);
  }

  const model = (
    params.creds.realtimeModel ||
    params.preset.defaultRealtimeModel ||
    params.creds.model
  ).trim();
  if (!model) {
    throw new Error("请先在 Agent 设置中选择实时语音模型");
  }
  if (!params.creds.apiKey.trim() && params.preset.id !== "custom") {
    throw new Error(`请先在 Agent 设置中填写 ${params.preset.shortName} 的 API 密钥`);
  }

  if (liveSession || realtimeLiveConnecting()) {
    await stopLiveRealtimeSession();
  }

  pendingPttCommitAfterConnect = false;
  pendingPttCancelDuringConnect = false;

  const sessionId = ++liveSessionSeq;
  realtimeLiveConnecting.set(true);
  realtimeSessionMode.set(interactionMode);
  realtimePttHolding.set(interactionMode === "ptt");
  realtimePttStandby.set(false);
  realtimeLiveStatus.set(interactionMode === "ptt" ? "聆听中…" : "连接中…");
  void Native.virtualCursor({
    cmd: "mode",
    mode: interactionMode === "ptt" ? "live" : "spinner",
    label: interactionMode === "ptt" ? "聆听中…" : "连接中…",
    follow: true,
  }).catch(() => undefined);

  const url = resolveRealtimeUrl(params.preset, params.creds, model);
  const headers = buildRealtimeHeaders(protocol, params.preset, params.creds, model);
  const useGeminiInteractions =
    protocol === "gemini-live" && isGeminiInteractionsLiveModel(model);
  const useOpenAiLive =
    protocol === "openai-realtime" && isOpenAiLiveModel(model);
  const useQwenFullDuplex =
    protocol === "qwen-realtime" && isQwenFullDuplexModel(model);
  const requiresContinuousSilenceClock = useGeminiInteractions || useOpenAiLive;
  const isFullDuplexStream = useGeminiInteractions || useOpenAiLive || useQwenFullDuplex;
  const inputSampleRate = protocol === "openai-realtime" ? 24000 : 16000;

  const connectAndSetupWs = async (): Promise<WebSocketConnection> => {
    const ws = await connectWebSocketWithTimeout(url, headers);
    try {
      const setupPayload = buildRealtimeSessionSetupPayload({
        protocol,
        model,
        systemPrompt: params.systemPrompt,
        tools: params.tools,
        interactionMode,
        voice: params.voice,
        thinkingLevel: params.thinkingLevel ?? params.creds.thinkingLevel,
      });
      await ws.write(JSON.stringify(setupPayload));

      if (protocol === "gemini-live" || useOpenAiLive) {
        const setupFrame = await ws.read();
        if (setupFrame === null) {
          throw new Error("实时语音连接被关闭，请检查语音模型名称、密钥与网络");
        }
        try {
          const setupText =
            typeof setupFrame === "string" ? setupFrame : new TextDecoder().decode(setupFrame);
          const parsedSetup = JSON.parse(setupText) as { error?: { message?: string } };
          if (parsedSetup?.error?.message) {
            throw new Error(parsedSetup.error.message);
          }
        } catch (parseErr) {
          if (parseErr instanceof Error && !(parseErr instanceof SyntaxError)) {
            throw parseErr;
          }
        }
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
    if (!ws || liveSessionSeq !== sessionId || pendingPttCancelDuringConnect) {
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
      pendingPttCommitAfterConnect = false;
      pendingPttCancelDuringConnect = false;
      realtimeLiveConnecting.set(false);
      realtimeSessionMode.set("idle");
      realtimePttHolding.set(false);
      realtimePttStandby.set(false);
      realtimeLiveStatus.set("未连接");
      void Native.virtualCursor({ cmd: "hide" }).catch(() => undefined);
    }
    throw err;
  }

  const uploadVisualBase64 = async (base64: string) => {
    if (!base64 || state.stopped || useOpenAiLive) return;
    state.lastVideoUploadedAt = Date.now();
    if (useGeminiInteractions) {
      await state.ws
        .write(
          JSON.stringify({
            event_type: "input.video.append",
            data: base64,
            mime_type: "image/jpeg",
          }),
        )
        .catch(() => undefined);
    } else if (protocol === "gemini-live") {
      await state.ws
        .write(
          JSON.stringify({
            realtimeInput: {
              video: {
                mimeType: "image/jpeg",
                data: base64,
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
            image: base64,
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
                  image_url: `data:image/jpeg;base64,${base64}`,
                },
              ],
            },
          }),
        )
        .catch(() => undefined);
    }
  };

  let frameBusy = false;
  const pushVisualFrame = async (reason: RealtimeFrameReason) => {
    if (state.stopped || frameBusy || liveSession?.id !== sessionId) return;
    // Pause background realtime screen capture while a delegated Control task or desktop tool is active
    // so we never compete with Control Model's own capture_screen + concurrent screen recording.
    if (activeToolCalls > 0 && reason !== "tool_after" && reason !== "init") return;

    const now = Date.now();
    const minInterval = resolveRealtimeFrameIntervalMs(reason, state.recordingActive);
    if (now - state.lastFrameSentAt < minInterval) return;

    frameBusy = true;
    try {
      // Capture via persistent damage-driven SCStream cache with perceptual frame dedup.
      // Keep live video frames lightweight (~1024px @ Q=0.62 -> ~35-65KB) so JPEG uploads
      // never cause WebSocket head-of-line blocking on real-time 40ms audio chunks!
      const targetMaxWidth = 1024;
      const forceEncode = reason === "init" || reason === "tool_after";
      let captureErrText = "";
      const cap = await Native.captureScreen(targetMaxWidth, false, {
        cursorOnly: true,
        quality: state.recordingActive ? 0.56 : 0.62,
        useStreamCache: true,
        prevFrameHash: state.lastFrameHash || undefined,
        skipIfUnchanged: !forceEncode,
      }).catch((err: unknown) => {
        captureErrText = err instanceof Error ? err.message : String(err ?? "");
        return null;
      });
      if (!cap || state.stopped) {
        const isPermDenied = /permission|denied|declined/i.test(captureErrText);
        if (!cap && isPermDenied && !state.screenPermWarned) {
          state.screenPermWarned = true;
          params.callbacks.onSystemNote?.(
            "未获取到屏幕画面，当前仅使用界面结构感知",
            "如需让 Halo 看懂图片、图表或复杂页面，请在权限中心开启「屏幕录制」。",
            true,
          );
        }
        return;
      }

      if (typeof cap.recordingActive === "boolean") {
        state.recordingActive = cap.recordingActive;
      }
      if (cap.logicalWidth > 0) {
        state.lastLogicalWidth = cap.logicalWidth;
      }
      if (cap.frameHash) {
        state.lastFrameHash = cap.frameHash;
      }

      // Skip JPEG re-encoding on static screens, but still push a lightweight heartbeat from cached
      // base64 so continuous video streams (Gemini Duplex / Qwen) never think screen sharing stopped.
      if (cap.unchanged) {
        const nowUnchanged = Date.now();
        state.lastFrameSentAt = nowUnchanged;
        if (
          !useOpenAiLive &&
          state.lastFrameScreen?.base64 &&
          shouldRefreshStaticVideoFrame({
            reason,
            nowMs: nowUnchanged,
            lastVideoUploadedAt: state.lastVideoUploadedAt,
            recordingActive: state.recordingActive,
          })
        ) {
          await uploadVisualBase64(state.lastFrameScreen.base64);
        }
        return;
      }

      state.lastFrameSentAt = Date.now();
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

      if (useOpenAiLive) {
        return;
      }

      await uploadVisualBase64(cap.base64);
    } finally {
      frameBusy = false;
    }
  };

  const setLiveStatus = (
    label: string,
    mode?: "live" | "spinner" | "pointer",
    forceCursor = false,
  ) => {
    if (state.stopped || liveSession?.id !== sessionId) return;
    realtimeLiveStatus.set(label);
    // While desktop control tools are actively moving/clicking, do not pull the virtual cursor
    // back to the user's physical mouse via `follow: true`.
    if (activeToolCalls > 0) {
      return;
    }
    const resolvedMode: "live" | "spinner" | "pointer" =
      mode ?? (label.endsWith("…") || label.endsWith("...") ? "spinner" : "pointer");
    if (!forceCursor && state.lastCursorLabel === label && state.lastCursorMode === resolvedMode) {
      return;
    }
    state.lastCursorLabel = label;
    state.lastCursorMode = resolvedMode;
    void Native.virtualCursor({
      cmd: "mode",
      mode: resolvedMode,
      label,
      follow: true,
    }).catch(() => undefined);
  };

  // Authoritative event-driven realtime state machine (drives BOTH main panel & virtual cursor)
  let serverAudioOpen = false;
  let localAudioPlaying = false;
  let suppressCurrentAudioTurn = interactionMode === "ptt" && requiresContinuousSilenceClock;
  let suppressAudioUntilMs = 0;
  const isAudioSuppressed = () =>
    suppressCurrentAudioTurn || (isFullDuplexStream && suppressAudioUntilMs > Date.now());
  let activeOpenAiResponseId: string | null = null;
  let suppressedOpenAiResponseId: string | null = null;
  let localUserSpeaking = false;
  let serverSpeechActive = false;
  let spokeInCurrentUtterance = false;
  let waitingForModelReply = false;
  let thinkingUntilMs = 0;
  let activeToolCalls = 0;
  let activeToolLabel = "";
  let lastAudioSentAt = Date.now();
  let resetAssistantTurnHook: (() => void) | null = null;
  let pttGateOpen = interactionMode === "ptt";
  let pttSentAudioBytes = 0;
  let pttCommitInFlight = false;

  const clearPttWarmIdleTimer = () => {
    if (state.pttWarmIdleTimer) {
      clearTimeout(state.pttWarmIdleTimer);
      state.pttWarmIdleTimer = null;
    }
  };

  const schedulePttWarmIdleClose = () => {
    clearPttWarmIdleTimer();
    if (interactionMode !== "ptt" || state.stopped) return;
    state.pttWarmIdleTimer = setTimeout(() => {
      if (
        !state.stopped &&
        liveSession?.id === sessionId &&
        !pttGateOpen &&
        !waitingForModelReply &&
        !serverAudioOpen &&
        !localAudioPlaying &&
        activeToolCalls === 0
      ) {
        void stopLiveRealtimeSession();
      }
    }, 45_000);
  };

  const sendPcmChunkToWs = async (b64: string) => {
    if (state.stopped) return;
    lastAudioSentAt = Date.now();
    if (interactionMode === "ptt") {
      // Base64 decoded byte estimate
      pttSentAudioBytes += Math.floor((b64.length * 3) / 4);
    }
    if (useOpenAiLive) {
      await state.ws
        .write(
          JSON.stringify({
            type: "session.input_audio.append",
            audio: b64,
          }),
        )
        .catch(() => undefined);
    } else if (useGeminiInteractions) {
      await state.ws
        .write(
          JSON.stringify({
            event_type: "input.audio.append",
            data: b64,
          }),
        )
        .catch(() => undefined);
    } else if (protocol === "gemini-live") {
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
  };

  const beginNewAssistantAudioTurn = () => {
    audioPlaySeq += 1;
    suppressCurrentAudioTurn = false;
    suppressAudioUntilMs = 0;
    suppressedOpenAiResponseId = null;
  };

  const isModelCurrentlySpeaking = () =>
    !isAudioSuppressed() &&
    (isFullDuplexStream ? localAudioPlaying : serverAudioOpen || localAudioPlaying);

  const syncLiveStatus = (forceCursor = false) => {
    if (state.stopped || liveSession?.id !== sessionId) return;
    if (realtimeLiveMuted()) {
      setLiveStatus("已静音", "pointer", forceCursor);
      return;
    }
    if (interactionMode === "ptt" && pttGateOpen) {
      clearPttWarmIdleTimer();
      realtimePttStandby.set(false);
      setLiveStatus("聆听中…", "live", forceCursor);
      return;
    }
    if (activeToolCalls > 0) {
      clearPttWarmIdleTimer();
      realtimePttStandby.set(false);
      setLiveStatus(activeToolLabel || "操控中…", "spinner", forceCursor);
      return;
    }
    if (isModelCurrentlySpeaking()) {
      clearPttWarmIdleTimer();
      realtimePttStandby.set(false);
      setLiveStatus("说话中…", "live", forceCursor);
      return;
    }
    if (waitingForModelReply) {
      clearPttWarmIdleTimer();
      realtimePttStandby.set(false);
      setLiveStatus("思考中…", "spinner", forceCursor);
      return;
    }
    if (interactionMode === "ptt") {
      realtimePttStandby.set(true);
      realtimeLiveStatus.set("待命中");
      state.lastCursorLabel = "";
      state.lastCursorMode = "";
      void Native.virtualCursor({ cmd: "hide" }).catch(() => undefined);
      schedulePttWarmIdleClose();
      return;
    }
    if (localUserSpeaking || serverSpeechActive) {
      setLiveStatus("聆听中…", "live", forceCursor);
      return;
    }
    setLiveStatus("对话中", "live", forceCursor);
  };

  const triggerBargeIn = (userIsSpeaking: boolean, notifyServerCancel = true) => {
    if (state.stopped || liveSession?.id !== sessionId) return;
    flushStreamAudioQueue();
    serverAudioOpen = false;
    localAudioPlaying = false;
    if (isFullDuplexStream) {
      if (interactionMode === "ptt" && pttGateOpen) {
        suppressCurrentAudioTurn = true;
        suppressAudioUntilMs = 0;
      } else {
        suppressCurrentAudioTurn = false;
        suppressAudioUntilMs = Date.now() + 260;
      }
    } else {
      suppressCurrentAudioTurn = true;
      suppressAudioUntilMs = 0;
    }
    suppressedOpenAiResponseId = activeOpenAiResponseId;
    waitingForModelReply = false;
    thinkingUntilMs = 0;
    if (userIsSpeaking) {
      localUserSpeaking = true;
      spokeInCurrentUtterance = true;
    }
    resetAssistantTurnHook?.();
    params.callbacks.onTurnStart?.();
    if (notifyServerCancel && protocol !== "gemini-live" && !useOpenAiLive) {
      void state.ws
        .write(JSON.stringify({ type: "response.cancel" }))
        .catch(() => undefined);
    }
    syncLiveStatus(true);
  };

  const beginPttPress = () => {
    if (state.stopped || liveSession?.id !== sessionId) return;
    if (interactionMode === "live") {
      if (realtimeLiveMuted()) {
        realtimeLiveMuted.set(false);
        void Native.voiceStreamSetMuted(false).catch(() => undefined);
      }
      triggerBargeIn(true, true);
      return;
    }
    clearPttWarmIdleTimer();
    realtimePttStandby.set(false);
    realtimePttHolding.set(true);
    pttGateOpen = true;
    pttSentAudioBytes = 0;
    triggerBargeIn(true, true);
    if (protocol === "gemini-live" && !useGeminiInteractions) {
      void state.ws
        .write(JSON.stringify({ realtimeInput: { activityStart: {} } }))
        .catch(() => undefined);
    }
    void pushVisualFrame("speech");
    syncLiveStatus(true);
  };

  const commitPttRelease = async () => {
    if (state.stopped || liveSession?.id !== sessionId || interactionMode !== "ptt" || pttCommitInFlight) {
      return;
    }
    pttCommitInFlight = true;
    realtimePttHolding.set(false);
    try {
      // Flush trailing mic chunks before closing the PTT gate
      const tail = await Native.voiceStreamPoll().catch(() => null);
      if (tail && tail.chunks.length > 0 && !state.stopped) {
        for (const b64 of tail.chunks) {
          await sendPcmChunkToWs(b64);
        }
      }
      pttGateOpen = false;
      if (isFullDuplexStream) {
        suppressCurrentAudioTurn = false;
        suppressAudioUntilMs = 0;
      }
      localUserSpeaking = false;
      spokeInCurrentUtterance = false;

      if (pttSentAudioBytes <= 0) {
        waitingForModelReply = false;
        thinkingUntilMs = 0;
        syncLiveStatus(true);
        return;
      }

      if (requiresContinuousSilenceClock && pttSentAudioBytes > 0) {
        // Burst trailing silence frames so continuous full-duplex VAD detects end-of-utterance immediately
        for (let i = 0; i < 6; i += 1) {
          if (state.stopped) break;
          await writeSilenceKeepalive();
        }
      } else if (!useOpenAiLive && (protocol === "openai-realtime" || protocol === "qwen-realtime")) {
        // Ensure >= 150ms buffered audio to avoid empty commit errors
        const minBytes120ms = Math.round(inputSampleRate * 2 * 0.12);
        const targetBytes150ms = Math.round(inputSampleRate * 2 * 0.15);
        if (pttSentAudioBytes < minBytes120ms) {
          const padBytes = Math.max(640, targetBytes150ms - pttSentAudioBytes);
          const padB64 = btoa("\0".repeat(padBytes));
          await sendPcmChunkToWs(padB64);
        }
        await state.ws
          .write(JSON.stringify({ type: "input_audio_buffer.commit" }))
          .catch(() => undefined);
        await state.ws
          .write(
            JSON.stringify({
              type: "response.create",
              response: { modalities: ["text", "audio"] },
            }),
          )
          .catch(() => undefined);
      } else if (protocol === "gemini-live" && !useGeminiInteractions) {
        await state.ws
          .write(JSON.stringify({ realtimeInput: { activityEnd: {} } }))
          .catch(() => undefined);
      }

      waitingForModelReply = true;
      thinkingUntilMs = Date.now() + 12_000;
      syncLiveStatus(true);
    } finally {
      pttCommitInFlight = false;
    }
  };

  const cancelPttTurn = () => {
    if (state.stopped || liveSession?.id !== sessionId) return;
    realtimePttHolding.set(false);
    pttGateOpen = false;
    pttSentAudioBytes = 0;
    suppressCurrentAudioTurn = false;
    suppressAudioUntilMs = 0;
    localUserSpeaking = false;
    spokeInCurrentUtterance = false;
    waitingForModelReply = false;
    thinkingUntilMs = 0;
    if (protocol !== "gemini-live" && !useOpenAiLive) {
      void state.ws
        .write(JSON.stringify({ type: "input_audio_buffer.clear" }))
        .catch(() => undefined);
    }
    syncLiveStatus(true);
  };

  const state: LiveSessionState = {
    id: sessionId,
    protocol,
    useOpenAiLive,
    interactionMode,
    inputSampleRate,
    ws,
    stopped: false,
    micTimer: null,
    micBusy: false,
    visionTimer: null,
    visionBusy: false,
    pttWarmIdleTimer: null,
    lastUiSignature: "",
    lastFrameScreen: null,
    lastFrameSentAt: 0,
    lastVideoUploadedAt: 0,
    lastFrameHash: "",
    recordingActive: false,
    lastLogicalWidth: 0,
    lastCursorLabel: "",
    lastCursorMode: "",
    screenPermWarned: false,
    lastOpenAiImageItemId: null,
    openAiItemSeq: 0,
    requestVisualFrame: pushVisualFrame,
    setLiveStatus,
    interruptCurrentTurn: triggerBargeIn,
    beginPttPress,
    commitPttRelease,
    cancelPttTurn,
    onMuteChanged: (muted) => {
      if (muted) {
        localUserSpeaking = false;
        spokeInCurrentUtterance = false;
      }
      syncLiveStatus(true);
    },
    setToolStatusLabel: (label) => {
      if (activeToolCalls > 0 && label.trim()) {
        activeToolLabel = label.trim();
        syncLiveStatus();
      }
    },
    onSessionStopped: params.callbacks.onSessionStopped,
  };
  liveSession = state;
  realtimeLiveConnecting.set(false);
  realtimeConnected.set(true);
  realtimeLiveActive.set(true);
  realtimeLiveMuted.set(false);
  realtimeLiveTranscript.set("");
  if (interactionMode === "ptt" && protocol === "gemini-live" && !useGeminiInteractions) {
    void state.ws
      .write(JSON.stringify({ realtimeInput: { activityStart: {} } }))
      .catch(() => undefined);
  }
  syncLiveStatus(true);

  // Precomputed 100ms silent mono PCM16 keeps full-duplex timelines strictly 1:1 paced while muted/gated.
  const silent100msB64 = useOpenAiLive
    ? btoa("\0".repeat(4800)) // 24kHz mono 100ms
    : useGeminiInteractions
      ? btoa("\0".repeat(3200)) // 16kHz mono 100ms
      : "";

  const writeSilenceKeepalive = async () => {
    if (!silent100msB64) return;
    if (useOpenAiLive) {
      await state.ws
        .write(JSON.stringify({ type: "session.input_audio.append", audio: silent100msB64 }))
        .catch(() => undefined);
    } else if (useGeminiInteractions) {
      await state.ws
        .write(JSON.stringify({ event_type: "input.audio.append", data: silent100msB64 }))
        .catch(() => undefined);
    }
  };

  // 1. Continuous 1:1 Real-Time Mic PCM16 Pump (~30ms poll -> unbroken AEC3 audio stream over WS)
  state.micTimer = setInterval(() => {
    if (state.stopped || state.micBusy || liveSession?.id !== sessionId) return;
    state.micBusy = true;
    void (async () => {
      try {
        const polled = await Native.voiceStreamPoll().catch(() => null);
        if (!polled || state.stopped) {
          return;
        }

        const now = Date.now();
        // Sync true CoreAudio speaker playback status directly
        const nextLocalPlaying = !isAudioSuppressed() && Boolean(polled.speaking);
        if (nextLocalPlaying !== localAudioPlaying) {
          localAudioPlaying = nextLocalPlaying;
          syncLiveStatus();
        }

        // Safety network-stall fuse for "思考中…"
        if (waitingForModelReply && thinkingUntilMs > 0 && now > thinkingUntilMs) {
          waitingForModelReply = false;
          thinkingUntilMs = 0;
          syncLiveStatus();
        }

        // When muted or PTT gate is closed, never forward live mic audio
        if (realtimeLiveMuted() || (interactionMode === "ptt" && !pttGateOpen)) {
          if (localUserSpeaking) {
            localUserSpeaking = false;
            spokeInCurrentUtterance = false;
            syncLiveStatus();
          }
          if (requiresContinuousSilenceClock && now - lastAudioSentAt >= 100) {
            lastAudioSentAt = now;
            await writeSilenceKeepalive();
          }
          return;
        }

        // Non-gating local speech activity hint (drives UI status & visual frame refresh only;
        // never blocks audio or prematurely un-suppresses an interrupted server audio turn).
        if (polled.gateOpen) {
          if (!localUserSpeaking) {
            localUserSpeaking = true;
            waitingForModelReply = false;
            thinkingUntilMs = 0;
            syncLiveStatus();
          }
          if (polled.chunks.length > 0) {
            spokeInCurrentUtterance = true;
          }
        } else if (localUserSpeaking) {
          localUserSpeaking = false;
          if (
            spokeInCurrentUtterance &&
            !serverAudioOpen &&
            !localAudioPlaying &&
            activeToolCalls === 0
          ) {
            waitingForModelReply = true;
            thinkingUntilMs = now + 10_000;
          }
          spokeInCurrentUtterance = false;
          syncLiveStatus();
        }

        if (polled.chunks.length === 0) {
          // Pure fallback keepalive if CoreAudio hasn't delivered a chunk for >= 120ms
          if (requiresContinuousSilenceClock && now - lastAudioSentAt >= 120) {
            lastAudioSentAt = now;
            await writeSilenceKeepalive();
          }
          return;
        }
        // Refresh visual screen context when user begins speaking
        if (polled.gateOpen && polled.level > 0.12) {
          void state.requestVisualFrame("speech");
        }
        for (const b64 of polled.chunks) {
          if (state.stopped) break;
          await sendPcmChunkToWs(b64);
        }
      } finally {
        state.micBusy = false;
      }
    })();
  }, 30);

  // 2. Lightweight Adaptive Screen Perception Pump:
  //    - Monitors frontmost app/window cheaply (no heavy 100-node AX walk or 3.5KB text-turn spam
  //      that bloats Realtime context or invalidates OpenAI KV cache!)
  //    - Streams compact ~1024px JPEG visual frames on init, app/window change, speech, and tool end
  let isFirstTick = true;
  let lastOpenAiAxSyncAt = 0;
  const pushOpenAiLiveScreenContext = async (frontApp?: { appName: string; windowTitle: string } | null) => {
    if (!useOpenAiLive || state.stopped) return;
    const f = frontApp ?? (await Native.getFrontmostInfo().catch(() => null));
    if (!f || state.stopped) return;
    const titlePart = f.windowTitle ? ` - ${f.windowTitle}` : "";
    let controlsHint = "";
    const now = Date.now();
    if (now - lastOpenAiAxSyncAt >= 3000) {
      lastOpenAiAxSyncAt = now;
      const tree = await Native.getUiTree(25, { includeSystemOverlays: true }).catch(() => null);
      if (tree && !state.stopped) {
        const labels = tree.nodes
          .map((n) => (n.title || n.value || "").replace(/\s+/g, " ").trim())
          .filter(Boolean)
          .slice(0, 14);
        if (labels.length > 0) {
          controlsHint = ` | 界面控件: ${labels.join(", ").slice(0, 260)}`;
        }
      }
    }
    const content = `[屏幕共享已开启] 当前前台窗口: ${f.appName}${titlePart}${controlsHint}`.slice(0, 420);
    await state.ws
      .write(
        JSON.stringify({
          type: "session.thinking.append",
          delegation_id: null,
          content,
        }),
      )
      .catch(() => undefined);
  };

  const pushVisionTick = async () => {
    if (state.stopped || state.visionBusy || liveSession?.id !== sessionId) return;
    // Do not run background screen captures while a tool / delegated Control task is running.
    if (activeToolCalls > 0) return;
    state.visionBusy = true;
    try {
      const front = await Native.getFrontmostInfo().catch(() => null);
      if (state.stopped) return;

      let uiChanged = false;
      if (front) {
        if (typeof front.displayWidth === "number" && front.displayWidth > 0) {
          state.lastLogicalWidth = front.displayWidth;
        }
        const sig = `${front.appName}|${front.windowTitle}`;
        if (sig !== state.lastUiSignature) {
          state.lastUiSignature = sig;
          uiChanged = true;
        }
      }

      if (isFirstTick) {
        isFirstTick = false;
        await state.requestVisualFrame("init");
        if (useOpenAiLive) {
          await pushOpenAiLiveScreenContext(front);
        }
        if (interactionMode === "ptt" && pendingPttCommitAfterConnect) {
          pendingPttCommitAfterConnect = false;
          await state.commitPttRelease();
        }
      } else if (interactionMode === "ptt" && !pttGateOpen) {
        return;
      } else if (useOpenAiLive) {
        if (uiChanged && front) {
          await pushOpenAiLiveScreenContext(front);
        }
        return;
      } else if (uiChanged) {
        // OpenAI Realtime mutates conversation items for images; avoid mid-speech background item churn
        if (protocol !== "openai-realtime" || (!localUserSpeaking && !isModelCurrentlySpeaking())) {
          await state.requestVisualFrame("ui_change");
        }
      } else if (protocol !== "openai-realtime") {
        // Native video-stream protocols (Gemini Live / Duplex / Qwen) support lightweight periodic frames
        await state.requestVisualFrame("periodic");
      }
    } finally {
      state.visionBusy = false;
    }
  };

  void pushVisionTick();
  state.visionTimer = setInterval(() => {
    void pushVisionTick();
  }, 1500);

  // 3. Background WebSocket receive loop (native PCM24 streaming audio + transcripts + tools + barge-in)
  void (async () => {
    let userTranscriptBuf = "";
    let lastNonEmptyUserUtterance = "";
    let lastDelegationTranscript = "";
    let inputTranscriptInFlight = false;
    const inputTranscriptWaiters: Array<() => void> = [];
    const resolveTranscriptWaiters = () => {
      if (inputTranscriptWaiters.length === 0) return;
      for (const resolve of inputTranscriptWaiters.splice(0, inputTranscriptWaiters.length)) {
        resolve();
      }
    };
    const waitForInputTranscriptSettle = (timeoutMs = 380): Promise<void> =>
      new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(finish, timeoutMs);
        inputTranscriptWaiters.push(finish);
      });
    const recentTranscriptTurns: string[] = [];
    const pushRecentTurn = (speaker: "用户" | "助手", text: string) => {
      const clean = text.replace(/\s+/g, " ").trim();
      if (!clean) return;
      recentTranscriptTurns.push(`${speaker}: ${clean}`);
      if (recentTranscriptTurns.length > 4) {
        recentTranscriptTurns.splice(0, recentTranscriptTurns.length - 4);
      }
    };
    let assistantBuf = "";
    let hasOutputTranscriptionThisTurn = false;
    let pointFiredThisTurn = false;
    let inFlightTools: Array<{
      callId: string;
      name: string;
      promise: Promise<LiveToolCallResult>;
    }> = [];
    const startRealtimeToolEagerly = (
      callId: string,
      name: string,
      args: Record<string, unknown>,
    ) => {
      if (!name || state.stopped || liveSession?.id !== sessionId) return;
      if (inFlightTools.some((tc) => tc.callId === callId)) return;
      activeToolCalls += 1;
      activeToolLabel = friendlyLiveToolLabel(name);
      waitingForModelReply = false;
      thinkingUntilMs = 0;
      syncLiveStatus(true);
      const promise = params.callbacks
        .onToolCall(name, args, {
          callId,
          onProgress: (note) => {
            if (state.stopped || liveSession?.id !== sessionId) return;
            const cleanNote = note.trim().slice(0, 18);
            if (cleanNote) {
              activeToolLabel = cleanNote;
              syncLiveStatus();
            }
          },
        })
        .catch((err): LiveToolCallResult => ({
          content: JSON.stringify({ error: err instanceof Error ? err.message : String(err) }),
          ok: false,
        }));
      inFlightTools.push({ callId, name, promise });
    };
    let lastGeminiUsage: TokenUsage | null = null;
    const interactionTranscriptSources = new Map<string, string>();
    let interactionOutputRate = 24000;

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
        lastNonEmptyUserUtterance = merged;
        pushRecentTurn("用户", merged);
        realtimeLiveTranscript.set(merged);
        params.callbacks.onUserTranscript?.(merged);
      }
    };

    const resetAssistantTurn = () => {
      if (assistantBuf.trim()) {
        const parsed = parsePointTag(assistantBuf);
        if (parsed.spokenText) {
          params.callbacks.onAssistantText?.(parsed.spokenText, true);
        }
      }
      assistantBuf = "";
      hasOutputTranscriptionThisTurn = false;
      pointFiredThisTurn = false;
    };
    resetAssistantTurnHook = resetAssistantTurn;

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

        if (useOpenAiLive) {
          const evType = String(msg.type ?? "");
          if (evType === "error") {
            const errObj = msg.error as Record<string, unknown> | undefined;
            const errText = String(errObj?.message || "OpenAI Live 会话返回错误");
            params.callbacks.onSystemNote?.("实时通道提示", errText, false);
          } else if (evType === "session.output_audio.delta") {
            const delta =
              typeof msg.delta === "string"
                ? msg.delta
                : typeof msg.audio === "string"
                  ? msg.audio
                  : "";
            if (delta && !isAudioSuppressed()) {
              flushUserTranscript();
              waitingForModelReply = false;
              thinkingUntilMs = 0;
              enqueueStreamAudioPcm(delta, 24000, audioPlaySeq);
            }
          } else if (evType === "session.input_transcript.delta") {
            const delta = typeof msg.delta === "string" ? msg.delta : "";
            if (delta) {
              inputTranscriptInFlight = true;
              userTranscriptBuf += delta;
              lastNonEmptyUserUtterance = userTranscriptBuf.trim() || lastNonEmptyUserUtterance;
              const partial = userTranscriptBuf.trim();
              realtimeLiveTranscript.set(partial);
              params.callbacks.onUserTranscriptDelta?.(partial);
            }
          } else if (
            evType === "session.input_transcript.completed" ||
            evType === "session.input_transcript.done"
          ) {
            inputTranscriptInFlight = false;
            const tr = typeof msg.transcript === "string" ? msg.transcript.trim() : "";
            if (tr) userTranscriptBuf = tr;
            flushUserTranscript();
            resolveTranscriptWaiters();
          } else if (evType === "session.interrupted") {
            flushStreamAudioQueue();
            serverAudioOpen = false;
            localAudioPlaying = false;
            waitingForModelReply = false;
            thinkingUntilMs = 0;
            resetAssistantTurn();
            syncLiveStatus(true);
          } else if (evType === "session.output_audio.done" || evType === "session.response.done") {
            serverAudioOpen = false;
            waitingForModelReply = false;
            thinkingUntilMs = 0;
            syncLiveStatus();
          } else if (evType === "session.output_transcript.delta") {
            const delta = typeof msg.delta === "string" ? msg.delta : "";
            if (delta && !isAudioSuppressed()) {
              flushUserTranscript();
              assistantBuf += delta;
              maybeTriggerStreamingPoint();
              params.callbacks.onAssistantText?.(parsePointTag(assistantBuf).spokenText, false);
            }
          } else if (
            evType === "session.output_transcript.completed" ||
            evType === "session.output_transcript.done"
          ) {
            if (assistantBuf.trim()) {
              const parsed = parsePointTag(assistantBuf);
              pushRecentTurn("助手", parsed.spokenText);
              params.callbacks.onAssistantText?.(parsed.spokenText, true);
              if (!pointFiredThisTurn && parsed.x !== null && parsed.y !== null) {
                params.callbacks.onPointTag?.(parsed, state.lastFrameScreen);
              }
            }
            assistantBuf = "";
            pointFiredThisTurn = false;
          } else if (evType === "session.delegation.created") {
            const delObj = msg.delegation as Record<string, unknown> | undefined;
            const delegationId = String(delObj?.id ?? msg.delegation_id ?? "");
            const rawPrompt = String(
              delObj?.prompt ??
                delObj?.request ??
                delObj?.instruction ??
                msg.content ??
                "",
            ).trim();
            activeToolCalls += 1;
            activeToolLabel = "精准操控中…";
            waitingForModelReply = false;
            thinkingUntilMs = 0;
            syncLiveStatus(true);
            if (delegationId) {
              void state.ws
                .write(
                  JSON.stringify({
                    type: "session.thinking.append",
                    delegation_id: delegationId,
                    content: "正在查看屏幕并操控电脑执行…",
                  }),
                )
                .catch(() => undefined);
            }
            void (async () => {
              try {
                if (
                  !rawPrompt &&
                  (inputTranscriptInFlight ||
                    (!userTranscriptBuf.trim() && lastNonEmptyUserUtterance === lastDelegationTranscript))
                ) {
                  await waitForInputTranscriptSettle(180);
                }
                if (state.stopped || liveSession?.id !== sessionId) return;
                const currentTranscript = userTranscriptBuf.trim();
                flushUserTranscript();
                lastDelegationTranscript = lastNonEmptyUserUtterance;
                const instruction = buildOpenAiDelegationInstruction({
                  rawPrompt,
                  currentTranscript,
                  lastUtterance: lastNonEmptyUserUtterance,
                  recentTurns: recentTranscriptTurns,
                });
                let lastThinkingAt = 0;
                const onProgress = (note: string, speakable = false) => {
                  if (state.stopped || liveSession?.id !== sessionId) return;
                  const cleanNote = note.replace(/\s+/g, " ").trim().slice(0, 420);
                  if (!cleanNote) return;
                  const now = Date.now();
                  if (!speakable && now - lastThinkingAt < 850) return;
                  if (!speakable) lastThinkingAt = now;
                  void state.ws
                    .write(
                      JSON.stringify({
                        type: speakable ? "session.commentary.append" : "session.thinking.append",
                        delegation_id: delegationId || null,
                        content: cleanNote,
                      }),
                    )
                    .catch(() => undefined);
                };
                const res = await params.callbacks.onToolCall(
                  "delegate_desktop_task",
                  { instruction },
                  {
                    callId: delegationId || `dlg_${Date.now()}`,
                    delegationId: delegationId || undefined,
                    onProgress,
                  },
                );
                if (state.stopped || liveSession?.id !== sessionId) return;
                await pushOpenAiLiveScreenContext(null);
                if (res.stale) {
                  return;
                }
                if (res.cancelled) {
                  if (delegationId) {
                    await state.ws
                      .write(
                        JSON.stringify({
                          type: "session.thinking.append",
                          delegation_id: delegationId,
                          content: "已按用户要求停止当前桌面操作。",
                        }),
                      )
                      .catch(() => undefined);
                  }
                  return;
                }
                let summaryText = res.content;
                try {
                  const parsed = JSON.parse(res.content) as { summary?: string; error?: string };
                  summaryText = parsed.summary || parsed.error || res.content;
                } catch {
                  // keep raw content
                }
                const concise = summaryText.replace(/\s+/g, " ").trim().slice(0, 450) || "已完成桌面操作";
                if (delegationId) {
                  if (localAudioPlaying) {
                    flushStreamAudioQueue();
                    beginNewAssistantAudioTurn();
                    localAudioPlaying = false;
                  }
                  await state.ws
                    .write(
                      JSON.stringify({
                        type: "session.commentary.append",
                        delegation_id: delegationId,
                        content: concise,
                      }),
                    )
                    .catch(() => undefined);
                }
              } finally {
                activeToolCalls = Math.max(0, activeToolCalls - 1);
                if (activeToolCalls === 0) {
                  activeToolLabel = "";
                }
                syncLiveStatus(true);
              }
            })();
          } else if (evType === "session.closed") {
            break;
          }
        } else if (useGeminiInteractions) {
          const evType = String(msg.event_type ?? "");
          if (evType === "error") {
            const errObj = msg.error as Record<string, unknown> | undefined;
            const errText = String(errObj?.message || "实时语音通道返回错误");
            params.callbacks.onSystemNote?.("实时通道提示", errText, false);
          } else if (evType === "output.audio.start") {
            const mime = String(msg.mime_type ?? "");
            const rateMatch = /rate=(\d+)/i.exec(mime);
            if (rateMatch) {
              const r = Number(rateMatch[1]);
              if (Number.isFinite(r) && r >= 8000 && r <= 48000) {
                interactionOutputRate = r;
              }
            }
            // Explicit new-turn server boundary: advance turn generation and admit playback immediately
            beginNewAssistantAudioTurn();
            waitingForModelReply = false;
            thinkingUntilMs = 0;
            syncLiveStatus();
          } else if (evType === "output.audio.append") {
            const data = typeof msg.data === "string" ? msg.data : "";
            if (data) {
              if (isAudioSuppressed()) {
                continue;
              }
              flushUserTranscript();
              waitingForModelReply = false;
              thinkingUntilMs = 0;
              enqueueStreamAudioPcm(data, interactionOutputRate, audioPlaySeq);
            }
          } else if (evType === "output.audio.stop") {
            serverAudioOpen = false;
            suppressCurrentAudioTurn = false;
            const wasInterrupted =
              msg.interrupted === true ||
              String(msg.reason ?? "").toLowerCase().includes("interrupt");
            if (wasInterrupted) {
              flushStreamAudioQueue();
              localAudioPlaying = false;
              resetAssistantTurn();
            }
            syncLiveStatus(true);
          } else if (
            evType === "output.audio.interrupted" ||
            evType === "interaction.interrupted" ||
            evType === "turn.interrupted"
          ) {
            flushStreamAudioQueue();
            serverAudioOpen = false;
            localAudioPlaying = false;
            suppressCurrentAudioTurn = false;
            waitingForModelReply = false;
            thinkingUntilMs = 0;
            resetAssistantTurn();
            syncLiveStatus(true);
          } else if (evType === "output.transcript.start") {
            const tid = String(msg.transcript_id ?? "");
            const src = String(msg.source ?? "model");
            if (tid) interactionTranscriptSources.set(tid, src);
            if (src === "user") {
              params.callbacks.onTurnStart?.();
              void state.requestVisualFrame("speech");
              syncLiveStatus();
            } else {
              flushUserTranscript();
              assistantBuf = "";
              pointFiredThisTurn = false;
            }
          } else if (evType === "output.transcript.delta") {
            const tid = String(msg.transcript_id ?? "");
            const src = interactionTranscriptSources.get(tid) ?? "model";
            const tType = String(msg.transcription_type ?? "final");
            const delta = typeof msg.text === "string" ? msg.text : "";
            if (delta && tType !== "interim") {
              if (src === "user") {
                userTranscriptBuf += delta;
                const partial = userTranscriptBuf.trim();
                realtimeLiveTranscript.set(partial);
                params.callbacks.onUserTranscriptDelta?.(partial);
              } else if (!isAudioSuppressed()) {
                flushUserTranscript();
                assistantBuf += delta;
                maybeTriggerStreamingPoint();
                params.callbacks.onAssistantText?.(parsePointTag(assistantBuf).spokenText, false);
              }
            }
          } else if (evType === "output.transcript.stop") {
            const tid = String(msg.transcript_id ?? "");
            const src = interactionTranscriptSources.get(tid) ?? "model";
            interactionTranscriptSources.delete(tid);
            if (src === "user") {
              flushUserTranscript();
              if (!serverAudioOpen && !localAudioPlaying && activeToolCalls === 0) {
                waitingForModelReply = true;
                thinkingUntilMs = Date.now() + 10_000;
              }
              syncLiveStatus();
            } else {
              if (assistantBuf.trim()) {
                const parsed = parsePointTag(assistantBuf);
                params.callbacks.onAssistantText?.(parsed.spokenText, true);
                if (!pointFiredThisTurn && parsed.x !== null && parsed.y !== null) {
                  params.callbacks.onPointTag?.(parsed, state.lastFrameScreen);
                }
              }
              assistantBuf = "";
              pointFiredThisTurn = false;
            }
          } else if (evType === "interaction.status_update") {
            const rawStatus = String(msg.status ?? "").toLowerCase();
            if (rawStatus === "idle") {
              serverAudioOpen = false;
              suppressCurrentAudioTurn = false;
              waitingForModelReply = false;
              thinkingUntilMs = 0;
              syncLiveStatus();
            } else if (
              (rawStatus === "in_progress" || rawStatus === "thinking" || rawStatus === "processing") &&
              !serverAudioOpen &&
              !localAudioPlaying &&
              !localUserSpeaking &&
              activeToolCalls === 0
            ) {
              waitingForModelReply = true;
              thinkingUntilMs = Date.now() + 12_000;
              syncLiveStatus();
            }
            const u = msg.usage as Record<string, unknown> | undefined;
            if (u && typeof u === "object") {
              const inTok = Number(u.total_input_tokens ?? 0) || 0;
              const outTok =
                (Number(u.total_output_tokens ?? 0) || 0) +
                (Number(u.total_thought_tokens ?? 0) || 0);
              const totTok = Number(u.total_tokens ?? 0) || inTok + outTok;
              const cacheTok = Number(u.total_cached_tokens ?? 0) || 0;
              if (totTok > 0) {
                const curUsage: TokenUsage = {
                  inputTokens: inTok,
                  outputTokens: outTok,
                  totalTokens: totTok,
                  cachedTokens: cacheTok,
                };
                if (lastGeminiUsage && curUsage.totalTokens >= lastGeminiUsage.totalTokens) {
                  const deltaTot = curUsage.totalTokens - lastGeminiUsage.totalTokens;
                  if (deltaTot > 0) {
                    params.callbacks.onUsage?.({
                      inputTokens: Math.max(0, curUsage.inputTokens - lastGeminiUsage.inputTokens),
                      outputTokens: Math.max(
                        0,
                        curUsage.outputTokens - lastGeminiUsage.outputTokens,
                      ),
                      totalTokens: deltaTot,
                      cachedTokens: Math.max(
                        0,
                        (curUsage.cachedTokens ?? 0) - (lastGeminiUsage.cachedTokens ?? 0),
                      ),
                    });
                  }
                } else {
                  params.callbacks.onUsage?.(curUsage);
                }
                lastGeminiUsage = curUsage;
              }
            }
          } else if (
            evType === "function_call" ||
            (evType === "step.start" &&
              (msg.step as Record<string, unknown> | undefined)?.type === "function_call")
          ) {
            const { callId, name, args } = extractInteractionFunctionCall(msg);
            if (!name) continue;
            activeToolCalls += 1;
            activeToolLabel = friendlyLiveToolLabel(name);
            waitingForModelReply = false;
            thinkingUntilMs = 0;
            flushUserTranscript();
            syncLiveStatus(true);
            void (async () => {
              let cancelledOrStale = false;
              try {
                const res = await params.callbacks.onToolCall(name, args, {
                  callId,
                  onProgress: (note) => {
                    if (state.stopped || liveSession?.id !== sessionId) return;
                    const cleanNote = note.trim().slice(0, 18);
                    if (cleanNote) {
                      activeToolLabel = cleanNote;
                      syncLiveStatus();
                    }
                  },
                });
                if (state.stopped || liveSession?.id !== sessionId) return;
                cancelledOrStale = Boolean(res.cancelled || res.stale);
                const touchedUi = [
                  "capture_screen",
                  "delegate_desktop_task",
                  "open_app",
                  "open_url",
                  "mouse_click",
                  "mouse_drag",
                  "mouse_scroll",
                  "keyboard_type",
                  "keyboard_hotkey",
                ].includes(name);
                let updatedScreenContext = "";
                if (touchedUi && !cancelledOrStale) {
                  await state.requestVisualFrame("tool_after");
                  const front = await Native.getFrontmostInfo().catch(() => null);
                  if (front) {
                    updatedScreenContext = `Frontmost app: ${front.appName || "Desktop"} | Window: ${front.windowTitle || "(untitled)"}`;
                  }
                  if (localAudioPlaying) {
                    flushStreamAudioQueue();
                    beginNewAssistantAudioTurn();
                    localAudioPlaying = false;
                  }
                }
                await state.ws
                  .write(
                    JSON.stringify(
                      buildGeminiInteractionFunctionResultPayload({
                        callId,
                        name,
                        content: res.content,
                        ok: res.ok,
                        updatedScreenContext,
                      }),
                    ),
                  )
                  .catch(() => undefined);
              } finally {
                activeToolCalls = Math.max(0, activeToolCalls - 1);
                if (activeToolCalls === 0) {
                  activeToolLabel = "";
                  if (name !== "annotate_screen" && !cancelledOrStale) {
                    waitingForModelReply = true;
                    thinkingUntilMs = Date.now() + 12_000;
                  }
                }
                syncLiveStatus(true);
              }
            })();
          }
        } else if (protocol === "gemini-live") {
          const gemUsage = extractGeminiTokenUsage(msg);
          if (gemUsage) {
            if (lastGeminiUsage && gemUsage.totalTokens >= lastGeminiUsage.totalTokens) {
              const deltaIn = Math.max(0, gemUsage.inputTokens - lastGeminiUsage.inputTokens);
              const deltaOut = Math.max(0, gemUsage.outputTokens - lastGeminiUsage.outputTokens);
              const deltaTot = Math.max(0, gemUsage.totalTokens - lastGeminiUsage.totalTokens);
              const deltaCache = Math.max(0, (gemUsage.cachedTokens ?? 0) - (lastGeminiUsage.cachedTokens ?? 0));
              if (deltaTot > 0) {
                params.callbacks.onUsage?.({
                  inputTokens: deltaIn,
                  outputTokens: deltaOut,
                  totalTokens: deltaTot,
                  cachedTokens: deltaCache,
                });
              }
            } else {
              params.callbacks.onUsage?.(gemUsage);
            }
            lastGeminiUsage = gemUsage;
          }

          const va = msg.voiceActivity as Record<string, unknown> | undefined;
          if (va?.voiceActivityType === "ACTIVITY_START") {
            serverSpeechActive = true;
            waitingForModelReply = false;
            thinkingUntilMs = 0;
            params.callbacks.onTurnStart?.();
            void state.requestVisualFrame("speech");
            syncLiveStatus();
          } else if (va?.voiceActivityType === "ACTIVITY_END") {
            serverSpeechActive = false;
            if (suppressCurrentAudioTurn && !localUserSpeaking) {
              beginNewAssistantAudioTurn();
            }
            if (!serverAudioOpen && !localAudioPlaying && activeToolCalls === 0) {
              waitingForModelReply = true;
              thinkingUntilMs = Date.now() + 10_000;
            }
            syncLiveStatus();
          }

          const sc = msg.serverContent as Record<string, unknown> | undefined;
          if (sc) {
            if (sc.interrupted === true) {
              // Instant Barge-in stop confirmed by Gemini Live server
              serverAudioOpen = false;
              localAudioPlaying = false;
              suppressCurrentAudioTurn = false;
              waitingForModelReply = false;
              thinkingUntilMs = 0;
              flushStreamAudioQueue();
              resetAssistantTurn();
              syncLiveStatus(true);
            }
            const inTrans = sc.inputTranscription as Record<string, unknown> | undefined;
            if (typeof inTrans?.text === "string" && inTrans.text) {
              userTranscriptBuf += inTrans.text;
              const partial = userTranscriptBuf.trim();
              realtimeLiveTranscript.set(partial);
              params.callbacks.onUserTranscriptDelta?.(partial);
            }
            const outTrans = sc.outputTranscription as Record<string, unknown> | undefined;
            if (typeof outTrans?.text === "string" && outTrans.text && !suppressCurrentAudioTurn) {
              flushUserTranscript();
              hasOutputTranscriptionThisTurn = true;
              assistantBuf += outTrans.text;
              maybeTriggerStreamingPoint();
              params.callbacks.onAssistantText?.(parsePointTag(assistantBuf).spokenText, false);
            }
            const modelTurn = sc.modelTurn as Record<string, unknown> | undefined;
            const parts = (modelTurn?.parts as Array<Record<string, unknown>> | undefined) ?? [];
            for (const part of parts) {
              if (
                typeof part.text === "string" &&
                part.text &&
                !hasOutputTranscriptionThisTurn &&
                !suppressCurrentAudioTurn
              ) {
                flushUserTranscript();
                assistantBuf += part.text;
                maybeTriggerStreamingPoint();
                params.callbacks.onAssistantText?.(parsePointTag(assistantBuf).spokenText, false);
              }
              const inline = part.inlineData as Record<string, unknown> | undefined;
              if (inline && typeof inline.data === "string" && inline.data) {
                if (suppressCurrentAudioTurn) {
                  continue;
                }
                if (!serverAudioOpen) {
                  beginNewAssistantAudioTurn();
                }
                flushUserTranscript();
                serverAudioOpen = true;
                waitingForModelReply = false;
                thinkingUntilMs = 0;
                syncLiveStatus();
                enqueueStreamAudioPcm(inline.data, 24000, audioPlaySeq);
              }
            }
            if (sc.turnComplete === true) {
              serverAudioOpen = false;
              suppressCurrentAudioTurn = false;
              waitingForModelReply = false;
              thinkingUntilMs = 0;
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
              syncLiveStatus(true);
            }
          }

          const toolCall = msg.toolCall as Record<string, unknown> | undefined;
          if (toolCall && Array.isArray(toolCall.functionCalls)) {
            const calls = toolCall.functionCalls as Array<Record<string, unknown>>;
            activeToolCalls += 1;
            activeToolLabel = friendlyLiveToolLabel(String(calls[0]?.name ?? ""));
            waitingForModelReply = false;
            thinkingUntilMs = 0;
            flushUserTranscript();
            syncLiveStatus(true);
            void (async () => {
              const responses: Array<{ id: string; name: string; response: { result: string } }> = [];
              let calledCircle = false;
              let allCancelledOrStale = true;
              try {
                for (const fc of calls) {
                  if (state.stopped || liveSession?.id !== sessionId) break;
                  const name = String(fc.name ?? "");
                  const id = String(fc.id ?? `gem_${Date.now()}`);
                  const args = parseArgsSafe(fc.args);
                  activeToolLabel = friendlyLiveToolLabel(name);
                  syncLiveStatus();
                  const res = await params.callbacks.onToolCall(name, args, {
                    callId: id,
                    onProgress: (note) => {
                      if (state.stopped || liveSession?.id !== sessionId) return;
                      const cleanNote = note.trim().slice(0, 18);
                      if (cleanNote) {
                        activeToolLabel = cleanNote;
                        syncLiveStatus();
                      }
                    },
                  });
                  if (!res.cancelled && !res.stale) {
                    allCancelledOrStale = false;
                  }
                  responses.push({ id, name, response: { result: res.content } });
                }
                if (!state.stopped && liveSession?.id === sessionId) {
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
                  calledCircle = calls.some((fc) => String(fc.name ?? "") === "annotate_screen");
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
                activeToolCalls = Math.max(0, activeToolCalls - 1);
                if (activeToolCalls === 0) {
                  activeToolLabel = "";
                  if (!calledCircle && !allCancelledOrStale) {
                    waitingForModelReply = true;
                    thinkingUntilMs = Date.now() + 12_000;
                  }
                }
                syncLiveStatus(true);
              }
            })();
          }
        } else {
          // OpenAI Realtime & Qwen-Omni-Realtime event protocol
          const kind = String(msg.type ?? "");
          if (kind === "error") {
            const errObj = msg.error as Record<string, unknown> | undefined;
            const errCode = String(errObj?.code ?? "");
            const errText = String(errObj?.message || "实时语音通道返回错误");
            if (errCode === "response_cancel_not_active" || /no active response/i.test(errText)) {
              continue;
            }
            params.callbacks.onSystemNote?.("实时通道提示", errText, false);
          } else if (kind === "input_audio_buffer.speech_started") {
            // Instant Barge-in when verified speaker starts speaking + refresh live screen frame!
            serverSpeechActive = true;
            triggerBargeIn(false, false);
            void state.requestVisualFrame("speech");
          } else if (kind === "input_audio_buffer.speech_stopped") {
            serverSpeechActive = false;
            if (suppressCurrentAudioTurn && !localUserSpeaking) {
              beginNewAssistantAudioTurn();
            }
            if (!serverAudioOpen && !localAudioPlaying && activeToolCalls === 0) {
              waitingForModelReply = true;
              thinkingUntilMs = Date.now() + 10_000;
            }
            syncLiveStatus();
          } else if (kind === "response.created") {
            const respObj = msg.response as Record<string, unknown> | undefined;
            const respId = typeof respObj?.id === "string" ? respObj.id : null;
            if (respId) {
              activeOpenAiResponseId = respId;
            }
            // Genuine new response ID clears previous-turn barge-in suppression immediately
            if (
              (!localUserSpeaking && !serverSpeechActive) ||
              (respId && suppressedOpenAiResponseId && respId !== suppressedOpenAiResponseId)
            ) {
              beginNewAssistantAudioTurn();
            }
          } else if (kind === "conversation.item.input_audio_transcription.delta") {
            const delta = typeof msg.delta === "string" ? msg.delta : "";
            if (delta) {
              userTranscriptBuf += delta;
              lastNonEmptyUserUtterance = userTranscriptBuf.trim() || lastNonEmptyUserUtterance;
              const partial = userTranscriptBuf.trim();
              realtimeLiveTranscript.set(partial);
              params.callbacks.onUserTranscriptDelta?.(partial);
            }
          } else if (kind === "conversation.item.input_audio_transcription.completed") {
            const tr = typeof msg.transcript === "string" ? msg.transcript.trim() : "";
            if (tr) {
              userTranscriptBuf = "";
              lastNonEmptyUserUtterance = tr;
              pushRecentTurn("用户", tr);
              realtimeLiveTranscript.set(tr);
              params.callbacks.onUserTranscript?.(tr);
            }
          } else if (
            kind === "response.text.delta" ||
            kind === "response.audio_transcript.delta"
          ) {
            const delta = typeof msg.delta === "string" ? msg.delta : "";
            if (delta && !suppressCurrentAudioTurn) {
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
              const respId = typeof msg.response_id === "string" ? msg.response_id : null;
              if (
                suppressCurrentAudioTurn &&
                respId &&
                suppressedOpenAiResponseId &&
                respId !== suppressedOpenAiResponseId
              ) {
                activeOpenAiResponseId = respId;
                beginNewAssistantAudioTurn();
              }
              if (suppressCurrentAudioTurn) {
                continue;
              }
              if (!serverAudioOpen) {
                beginNewAssistantAudioTurn();
              }
              serverAudioOpen = true;
              waitingForModelReply = false;
              thinkingUntilMs = 0;
              syncLiveStatus();
              enqueueStreamAudioPcm(delta, 24000, audioPlaySeq);
            }
          } else if (kind === "response.audio.done" || kind === "response.output_audio.done") {
            serverAudioOpen = false;
            syncLiveStatus();
          } else if (kind === "response.function_call_arguments.done") {
            const callId = String(msg.call_id ?? `rt_${Date.now()}`);
            const name = String(msg.name ?? "").trim();
            if (name) {
              startRealtimeToolEagerly(callId, name, parseArgsSafe(msg.arguments));
            }
          } else if (kind === "response.output_item.done") {
            const item = msg.item as Record<string, unknown> | undefined;
            if (item?.type === "function_call") {
              const callId = String(item.call_id ?? item.id ?? `rt_${Date.now()}`);
              const name = String(item.name ?? "").trim();
              if (name) {
                startRealtimeToolEagerly(callId, name, parseArgsSafe(item.arguments));
              }
            }
          } else if (kind === "response.done") {
            serverAudioOpen = false;
            suppressCurrentAudioTurn = false;
            suppressedOpenAiResponseId = null;
            waitingForModelReply = false;
            thinkingUntilMs = 0;
            const respObj = msg.response as Record<string, unknown> | undefined;
            if (respObj && typeof respObj === "object") {
              const rtUsage = extractOpenAITokenUsage(respObj);
              if (rtUsage) {
                params.callbacks.onUsage?.(rtUsage);
              }
            }
            if (assistantBuf.trim()) {
              const parsed = parsePointTag(assistantBuf);
              pushRecentTurn("助手", parsed.spokenText);
              params.callbacks.onAssistantText?.(parsed.spokenText, true);
              if (!pointFiredThisTurn && parsed.x !== null && parsed.y !== null) {
                params.callbacks.onPointTag?.(parsed, state.lastFrameScreen);
              }
            }
            assistantBuf = "";
            pointFiredThisTurn = false;

            if (inFlightTools.length > 0 && !state.stopped) {
              const batch = inFlightTools;
              inFlightTools = [];
              syncLiveStatus(true);
              void (async () => {
                let calledCircle = false;
                let hasActiveResult = false;
                try {
                  const results: Array<{ callId: string; content: string }> = [];
                  for (const tc of batch) {
                    const res = await tc.promise;
                    if (!res.stale) {
                      hasActiveResult = true;
                    }
                    results.push({ callId: tc.callId, content: res.content });
                  }
                  if (!state.stopped && liveSession?.id === sessionId) {
                    calledCircle = batch.some((tc) => tc.name === "annotate_screen");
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
                    if (useQwenFullDuplex && localAudioPlaying && touchedUi && hasActiveResult) {
                      flushStreamAudioQueue();
                      beginNewAssistantAudioTurn();
                      localAudioPlaying = false;
                    }
                    if (calledCapture) {
                      await state.requestVisualFrame("tool_after");
                    } else if (touchedUi && hasActiveResult) {
                      await new Promise((r) => setTimeout(r, 40));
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
                    if (hasActiveResult) {
                      await state.ws.write(JSON.stringify({ type: "response.create" })).catch(() => undefined);
                    }
                  }
                } finally {
                  activeToolCalls = Math.max(0, activeToolCalls - batch.length);
                  if (activeToolCalls === 0) {
                    activeToolLabel = "";
                    if (!calledCircle && hasActiveResult) {
                      waitingForModelReply = true;
                      thinkingUntilMs = Date.now() + 12_000;
                    }
                  }
                  syncLiveStatus(true);
                }
              })();
            } else {
              syncLiveStatus(true);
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

