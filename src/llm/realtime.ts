import { signal } from "nsh";
import { connect as wsConnect, type WebSocketConnection } from "websocket";
import type { ToolSpec } from "./client";
import type { ProviderCredentials, ProviderPreset } from "./providers";

/**
 * Native WebSocket Realtime Engine (OpenAI Realtime / Gemini Live / Qwen-Omni Realtime).
 * Keeps a persistent low-latency bidirectional socket open across turns — ZERO screenshots,
 * instant tool call execution, streaming text & optional native PCM24 audio playback.
 */

export const realtimeConnected = signal(false);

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

interface ActiveSocket {
  key: string;
  protocol: "openai-realtime" | "gemini-live" | "qwen-realtime";
  ws: WebSocketConnection;
}

let activeSocket: ActiveSocket | null = null;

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

function resolveRealtimeUrl(preset: ProviderPreset, creds: ProviderCredentials, model: string): string {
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

  // Derive ws/wss URL from custom OpenAI-compatible baseUrl
  const httpBase = (creds.baseUrl || preset.defaultBaseUrl).trim().replace(/\/+$/, "");
  const wsBase = httpBase.replace(/^https:\/\//i, "wss://").replace(/^http:\/\//i, "ws://");
  const endpoint = wsBase.endsWith("/realtime") ? wsBase : `${wsBase}/realtime`;
  return `${endpoint}?model=${encodeURIComponent(model)}`;
}

export function supportsNativeRealtime(preset: ProviderPreset): boolean {
  return Boolean(preset.realtimeProtocol);
}

export async function closeRealtimeSession(): Promise<void> {
  const cur = activeSocket;
  activeSocket = null;
  realtimeConnected.set(false);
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
  const headers: Record<string, string> = {};
  if (protocol !== "gemini-live" && params.creds.apiKey.trim()) {
    headers.Authorization = `Bearer ${params.creds.apiKey.trim()}`;
  }
  if (protocol === "openai-realtime" && params.preset.id === "openai") {
    headers["OpenAI-Beta"] = "realtime=v1";
  }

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

    // Wait briefly for Gemini setupComplete frame
    const setupFrame = await ws.read();
    if (setupFrame === null) {
      throw new Error("Gemini Live 握手被服务端关闭");
    }
  } else {
    // OpenAI Realtime & Qwen-Omni-Realtime session setup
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
 * Executes a single ultra-fast zero-screenshot turn over the persistent Realtime WebSocket.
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
      // OpenAI Realtime / Qwen-Omni-Realtime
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
        } else if (kind === "response.audio.delta") {
          if (typeof ev.delta === "string" && ev.delta) {
            audioChunks.push(ev.delta);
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
