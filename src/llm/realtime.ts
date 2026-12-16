import { signal } from "nsh";
import { connect as wsConnect, type WebSocketConnection } from "websocket";
import { Native, type CapturedScreen } from "../native";
import type { ToolSpec } from "./client";
import type {
  ProviderCredentials,
  ProviderPreset,
  RealtimeProtocolKind,
  RealtimeVisionMode,
} from "./providers";

/**
 * Native WebSocket Realtime Engine (OpenAI Realtime / Gemini Live / Qwen-Omni Realtime).
 * Supports TWO capabilities:
 *   1. Full-Duplex Live Voice Session (`startLiveRealtimeSession`):
 *      - Live streaming PCM16 microphone input (16kHz / 24kHz) -> WebSocket
 *      - Dual screen-perception channel (switchable live!):
 *        * "stream": Zero-disk-IO ~1 FPS ScreenCaptureKit cursor-screen frame push
 *          (Gemini `realtimeInput.mediaChunks`, Qwen `input_image_buffer.append`, OpenAI `input_image`)
 *        * "ui_tree": Strictly zero-pixel Accessibility UI tree + frontmost app live sync
 *      - Live gapless PCM24 native audio playback via `halo-audio-out` with <10ms Server-VAD barge-in
 *      - Inline `[POINT:x,y:label]` visual cursor flight pointing + real-time function calling
 *   2. Single-Turn Text Realtime (`runRealtimeTurn`):
 *      - Persistent bidirectional socket for fast typed turns in realtime mode.
 */

export const realtimeConnected = signal(false);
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
  onNativeAudioBase64?: (pcm24Base64: string) => Promise<void>;
}

export interface RealtimeTurnResult {
  text: string;
  usedNativeAudio: boolean;
}

export interface LiveRealtimeCallbacks {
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
 * tag at the end of a model response so text can be spoken cleanly while coordinates fly the cursor.
 */
export function parsePointTag(rawText: string): ParsedPointTag {
  const re =
    /\[POINT:(?:none|(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?::([^\]:\s][^\]:]*?))?(?::screen(\d+))?)\]\s*$/i;
  const match = re.exec(rawText);
  if (!match) {
    return {
      spokenText: rawText.trim(),
      x: null,
      y: null,
      label: null,
      screenNumber: null,
    };
  }
  const spokenText = rawText.slice(0, match.index).trim();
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
}

let activeSocket: ActiveSocket | null = null;

interface LiveSessionState {
  id: number;
  protocol: RealtimeProtocolKind;
  ws: WebSocketConnection;
  stopped: boolean;
  micTimer: ReturnType<typeof setInterval> | null;
  visionTimer: ReturnType<typeof setInterval> | null;
  visionBusy: boolean;
  lastUiSignature: string;
  lastFrameScreen: CapturedScreen | null;
  lastOpenAiFrameSentAt: number;
  latestOpenAiFrame: string | null;
  visionModeGetter: () => RealtimeVisionMode;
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
  if (realtimeLiveActive()) {
    realtimeLiveStatus.set(next ? "实时通话 · 已静音" : "实时语音通话中");
    void Native.virtualCursor({
      cmd: "mode",
      mode: "live",
      label: next ? "已静音" : "实时语音通话中",
      follow: true,
    }).catch(() => undefined);
  }
  return next;
}

export function interruptRealtimeSpeech(): void {
  void Native.voiceStreamStopAudio().catch(() => undefined);
  if (liveSession && !liveSession.stopped && liveSession.protocol !== "gemini-live") {
    void liveSession.ws.write(JSON.stringify({ type: "response.cancel" })).catch(() => undefined);
  }
}

export async function stopLiveRealtimeSession(): Promise<void> {
  const cur = liveSession;
  liveSession = null;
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

  await Native.voiceStreamStop().catch(() => undefined);
  await Native.voiceStreamStopAudio().catch(() => undefined);
  await Native.virtualCursor({ cmd: "hide" }).catch(() => undefined);
}

/**
 * Starts a TRUE Full-Duplex Realtime Voice Call with live dual-channel screen perception:
 *  - "stream": ~1 FPS ScreenCaptureKit zero-disk-IO memory frame stream (excludes Halo windows)
 *  - "ui_tree": Strictly zero-pixel Accessibility UI tree & frontmost window live sync
 */
export async function startLiveRealtimeSession(params: {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  systemPrompt: string;
  tools: ToolSpec[];
  visionMode: () => RealtimeVisionMode;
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

  await closeRealtimeSession();
  await stopLiveRealtimeSession();

  const sessionId = ++liveSessionSeq;
  realtimeLiveStatus.set("连接实时语音通道…");

  const url = resolveRealtimeUrl(params.preset, params.creds, model);
  const headers = buildRealtimeHeaders(protocol, params.preset, params.creds);
  const ws = await wsConnect(url, Object.keys(headers).length > 0 ? { headers } : undefined);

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
          inputAudioTranscription: {},
          outputAudioTranscription: {},
          systemInstruction: {
            parts: [{ text: params.systemPrompt }],
          },
          tools:
            params.tools.length > 0
              ? [
                  {
                    functionDeclarations: params.tools.map((t) => ({
                      name: t.name,
                      description: t.description,
                      parameters: t.parameters,
                    })),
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
            threshold: 0.5,
            silence_duration_ms: 700,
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
            threshold: 0.5,
            prefix_padding_ms: 300,
            silence_duration_ms: 650,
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

  const inputSampleRate = protocol === "openai-realtime" ? 24000 : 16000;
  try {
    await Native.voiceStreamStart(inputSampleRate);
  } catch (err) {
    try {
      await ws.close(1000, "mic failed");
    } catch {
      // Ignore
    }
    throw err;
  }

  const state: LiveSessionState = {
    id: sessionId,
    protocol,
    ws,
    stopped: false,
    micTimer: null,
    visionTimer: null,
    visionBusy: false,
    lastUiSignature: "",
    lastFrameScreen: null,
    lastOpenAiFrameSentAt: 0,
    latestOpenAiFrame: null,
    visionModeGetter: params.visionMode,
  };
  liveSession = state;
  realtimeConnected.set(true);
  realtimeLiveActive.set(true);
  realtimeLiveMuted.set(false);
  realtimeLiveTranscript.set("");
  realtimeLiveStatus.set(
    params.visionMode() === "stream"
      ? "实时语音通话 · 画面流"
      : "实时语音通话 · 零像素 UI 树",
  );

  // 1. Live Mic PCM16 Pump (~75ms poll -> zero-copy forward over WebSocket)
  state.micTimer = setInterval(() => {
    if (state.stopped || liveSession?.id !== sessionId) return;
    void (async () => {
      const polled = await Native.voiceStreamPoll().catch(() => null);
      if (!polled || state.stopped || realtimeLiveMuted() || polled.chunks.length === 0) {
        return;
      }
      for (const b64 of polled.chunks) {
        if (state.stopped) break;
        if (protocol === "gemini-live") {
          await state.ws
            .write(
              JSON.stringify({
                realtimeInput: {
                  mediaChunks: [
                    {
                      mimeType: `audio/pcm;rate=${inputSampleRate}`,
                      data: b64,
                    },
                  ],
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
    })();
  }, 75);

  // 2. Dual Screen-Perception Pump (~1.1s interval: ScreenCaptureKit memory frame OR zero-pixel AX UI tree)
  const pushVisionTick = async () => {
    if (state.stopped || state.visionBusy || liveSession?.id !== sessionId) return;
    state.visionBusy = true;
    try {
      const vMode = state.visionModeGetter();
      if (vMode === "stream") {
        // Lightweight cursor-screen memory frame (<=180KB JPEG, excludes Halo windows)
        const cap = await Native.captureScreen(768, false, {
          cursorOnly: true,
          quality: 0.62,
        }).catch(() => null);
        if (!cap || state.stopped) return;

        state.lastFrameScreen = cap.screens[0] ?? {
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

        if (protocol === "gemini-live") {
          await state.ws
            .write(
              JSON.stringify({
                realtimeInput: {
                  mediaChunks: [
                    {
                      mimeType: "image/jpeg",
                      data: cap.base64,
                    },
                  ],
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
          // OpenAI Realtime: cache latest lightweight frame and inject on speech start or every ~6s
          state.latestOpenAiFrame = cap.base64;
          const now = Date.now();
          if (now - state.lastOpenAiFrameSentAt > 6000) {
            state.lastOpenAiFrameSentAt = now;
            await state.ws
              .write(
                JSON.stringify({
                  type: "conversation.item.create",
                  item: {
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
      } else {
        // Strictly ZERO-PIXEL UI tree channel: sync frontmost app + Accessibility elements on change
        const tree = await Native.getUiTree(55).catch(() => null);
        if (!tree || state.stopped) return;
        const compactNodes = tree.nodes
          .slice(0, 35)
          .map((n) => `${n.role}:${n.title || n.value || ""}@(${Math.round(n.x ?? 0)},${Math.round(n.y ?? 0)})`)
          .join(" | ");
        const sig = `${tree.frontmostApp}|${tree.windowTitle}|${compactNodes.slice(0, 240)}`;
        if (sig === state.lastUiSignature) return;
        state.lastUiSignature = sig;

        const ctxText = `[Live Screen UI Context — zero-pixel AX tree]\nFrontmost app: ${tree.frontmostApp || "Desktop"} | Window: ${tree.windowTitle || "(untitled)"} | Screen: ${Math.round(tree.logicalWidth)}x${Math.round(tree.logicalHeight)}\nVisible controls: ${compactNodes.slice(0, 1400)}`;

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
          await state.ws
            .write(
              JSON.stringify({
                type: "conversation.item.create",
                item: {
                  type: "message",
                  role: "user",
                  content: [{ type: "input_text", text: ctxText }],
                },
              }),
            )
            .catch(() => undefined);
        }
      }
    } finally {
      state.visionBusy = false;
    }
  };

  void pushVisionTick();
  state.visionTimer = setInterval(() => {
    void pushVisionTick();
  }, 1100);

  // 3. Background WebSocket receive loop (native PCM24 streaming audio + transcripts + tools + barge-in)
  void (async () => {
    let assistantBuf = "";
    let pendingTools: Array<{ callId: string; name: string; args: Record<string, unknown> }> = [];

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
          const sc = msg.serverContent as Record<string, unknown> | undefined;
          if (sc) {
            if (sc.interrupted === true) {
              // Instant Barge-in stop when user speaks over model
              void Native.voiceStreamStopAudio().catch(() => undefined);
              assistantBuf = "";
            }
            const inTrans = sc.inputTranscription as Record<string, unknown> | undefined;
            if (typeof inTrans?.text === "string" && inTrans.text.trim()) {
              realtimeLiveTranscript.set(inTrans.text.trim());
              params.callbacks.onUserTranscript?.(inTrans.text.trim());
            }
            const outTrans = sc.outputTranscription as Record<string, unknown> | undefined;
            if (typeof outTrans?.text === "string" && outTrans.text) {
              assistantBuf += outTrans.text;
              params.callbacks.onAssistantText?.(assistantBuf, false);
            }
            const modelTurn = sc.modelTurn as Record<string, unknown> | undefined;
            const parts = (modelTurn?.parts as Array<Record<string, unknown>> | undefined) ?? [];
            for (const part of parts) {
              if (typeof part.text === "string" && part.text) {
                assistantBuf += part.text;
                params.callbacks.onAssistantText?.(assistantBuf, false);
              }
              const inline = part.inlineData as Record<string, unknown> | undefined;
              if (inline && typeof inline.data === "string" && inline.data) {
                void Native.voiceStreamPlayPcm(inline.data, 24000).catch(() => undefined);
              }
            }
            if (sc.turnComplete === true) {
              if (assistantBuf.trim()) {
                const parsed = parsePointTag(assistantBuf);
                params.callbacks.onAssistantText?.(parsed.spokenText, true);
                if (parsed.x !== null && parsed.y !== null) {
                  params.callbacks.onPointTag?.(parsed, state.lastFrameScreen);
                }
              }
              assistantBuf = "";
            }
          }

          const toolCall = msg.toolCall as Record<string, unknown> | undefined;
          if (toolCall && Array.isArray(toolCall.functionCalls)) {
            const calls = toolCall.functionCalls as Array<Record<string, unknown>>;
            const responses = await Promise.all(
              calls.map(async (fc) => {
                const name = String(fc.name ?? "");
                const id = String(fc.id ?? `gem_${Date.now()}`);
                const args = parseArgsSafe(fc.args);
                const res = await params.callbacks.onToolCall(name, args);
                return { id, name, response: { result: res.content } };
              }),
            );
            if (!state.stopped) {
              await state.ws
                .write(JSON.stringify({ toolResponse: { functionResponses: responses } }))
                .catch(() => undefined);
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
            // Instant Barge-in when user starts speaking!
            void Native.voiceStreamStopAudio().catch(() => undefined);
            realtimeLiveStatus.set("正在听你说话…");
            if (
              protocol === "openai-realtime" &&
              state.visionModeGetter() === "stream" &&
              state.latestOpenAiFrame &&
              Date.now() - state.lastOpenAiFrameSentAt > 1500
            ) {
              state.lastOpenAiFrameSentAt = Date.now();
              void state.ws
                .write(
                  JSON.stringify({
                    type: "conversation.item.create",
                    item: {
                      type: "message",
                      role: "user",
                      content: [
                        {
                          type: "input_image",
                          image_url: `data:image/jpeg;base64,${state.latestOpenAiFrame}`,
                        },
                      ],
                    },
                  }),
                )
                .catch(() => undefined);
            }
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
              params.callbacks.onAssistantText?.(assistantBuf, false);
            }
          } else if (kind === "response.audio.delta" || kind === "response.output_audio.delta") {
            const delta =
              typeof msg.delta === "string"
                ? msg.delta
                : typeof msg.data === "string"
                  ? msg.data
                  : "";
            if (delta) {
              realtimeLiveStatus.set("实时语音回复中");
              void Native.voiceStreamPlayPcm(delta, 24000).catch(() => undefined);
            }
          } else if (kind === "response.function_call_arguments.done") {
            pendingTools.push({
              callId: String(msg.call_id ?? `rt_${Date.now()}`),
              name: String(msg.name ?? ""),
              args: parseArgsSafe(msg.arguments),
            });
          } else if (kind === "response.done") {
            if (assistantBuf.trim()) {
              const parsed = parsePointTag(assistantBuf);
              params.callbacks.onAssistantText?.(parsed.spokenText, true);
              if (parsed.x !== null && parsed.y !== null) {
                params.callbacks.onPointTag?.(parsed, state.lastFrameScreen);
              }
            }
            assistantBuf = "";
            realtimeLiveStatus.set(
              state.visionModeGetter() === "stream"
                ? "实时语音通话 · 画面流"
                : "实时语音通话 · 零像素 UI 树",
            );

            if (pendingTools.length > 0 && !state.stopped) {
              const batch = pendingTools;
              pendingTools = [];
              const results = await Promise.all(
                batch.map(async (tc) => {
                  const res = await params.callbacks.onToolCall(tc.name, tc.args);
                  return { callId: tc.callId, content: res.content };
                }),
              );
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
}): Promise<ActiveSocket> {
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

  const key = `${params.preset.id}|${protocol}|${model}|${params.creds.baseUrl}`;
  if (activeSocket && activeSocket.key === key && activeSocket.ws.closeCode === null) {
    return activeSocket;
  }

  await closeRealtimeSession();

  const url = resolveRealtimeUrl(params.preset, params.creds, model);
  const headers = buildRealtimeHeaders(protocol, params.preset, params.creds);

  const ws = await wsConnect(url, Object.keys(headers).length > 0 ? { headers } : undefined);

  if (protocol === "gemini-live") {
    const modelPath = model.startsWith("models/") ? model : `models/${model}`;
    await ws.write(
      JSON.stringify({
        setup: {
          model: modelPath,
          generationConfig: {
            responseModalities: ["TEXT"],
          },
          systemInstruction: {
            parts: [{ text: params.systemPrompt }],
          },
          tools:
            params.tools.length > 0
              ? [
                  {
                    functionDeclarations: params.tools.map((t) => ({
                      name: t.name,
                      description: t.description,
                      parameters: t.parameters,
                    })),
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

  activeSocket = { key, protocol, ws };
  realtimeConnected.set(true);
  return activeSocket;
}

/**
 * Executes a single ultra-fast turn over the persistent Realtime WebSocket (for typed prompts).
 */
export async function runRealtimeTurn(params: {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  systemPrompt: string;
  userText: string;
  tools: ToolSpec[];
  signal?: AbortSignal;
  callbacks: RealtimeTurnCallbacks;
}): Promise<RealtimeTurnResult> {
  const sock = await ensureRealtimeSocket({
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
  const audioChunks: string[] = [];

  try {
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
          const modelTurn = serverContent.modelTurn as Record<string, unknown> | undefined;
          const parts = (modelTurn?.parts as Array<Record<string, unknown>> | undefined) ?? [];
          for (const part of parts) {
            if (typeof part.text === "string" && part.text) {
              fullText += part.text;
              params.callbacks.onTextDelta?.(part.text, fullText);
            }
            const inline = part.inlineData as Record<string, unknown> | undefined;
            if (inline && typeof inline.data === "string") {
              audioChunks.push(inline.data);
            }
          }
          if (serverContent.turnComplete === true) {
            break;
          }
        }

        const toolCall = msg.toolCall as Record<string, unknown> | undefined;
        if (toolCall && Array.isArray(toolCall.functionCalls)) {
          const calls = toolCall.functionCalls as Array<Record<string, unknown>>;
          const responses = await Promise.all(
            calls.map(async (fc) => {
              const name = String(fc.name ?? "");
              const id = String(fc.id ?? `gem_${Date.now()}`);
              const args = parseArgsSafe(fc.args);
              const res = await params.callbacks.onToolCall(name, args);
              return {
                id,
                name,
                response: { result: res.content },
              };
            }),
          );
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
            params.callbacks.onTextDelta?.(delta, fullText);
          }
        } else if (kind === "response.audio.delta" || kind === "response.output_audio.delta") {
          const d = typeof ev.delta === "string" ? ev.delta : typeof ev.data === "string" ? ev.data : "";
          if (d) {
            audioChunks.push(d);
          }
        } else if (kind === "response.function_call_arguments.done") {
          pendingTools.push({
            callId: String(ev.call_id ?? `rt_${Date.now()}`),
            name: String(ev.name ?? ""),
            args: parseArgsSafe(ev.arguments),
          });
        } else if (kind === "response.done") {
          if (pendingTools.length > 0) {
            const batch = pendingTools;
            pendingTools = [];
            const results = await Promise.all(
              batch.map(async (tc) => {
                const res = await params.callbacks.onToolCall(tc.name, tc.args);
                return { callId: tc.callId, content: res.content };
              }),
            );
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
            await sock.ws.write(JSON.stringify({ type: "response.create" }));
            continue;
          }
          break;
        }
      }
    }

    let usedNativeAudio = false;
    if (audioChunks.length > 0 && params.callbacks.onNativeAudioBase64) {
      await params.callbacks.onNativeAudioBase64(audioChunks.join(""));
      usedNativeAudio = true;
    }

    return { text: fullText.trim(), usedNativeAudio };
  } catch (err) {
    await closeRealtimeSession();
    throw err;
  } finally {
    params.signal?.removeEventListener("abort", onAbort);
  }
}
