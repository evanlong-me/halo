import type { ProviderCredentials, ProviderPreset } from "./providers";

export interface ToolSpec {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  thoughtSignature?: string;
}

export interface ImageAttachment {
  base64: string;
  mimeType: string;
  label?: string;
}

/** Detects actual image MIME from base64 magic prefix so APIs never reject mismatched headers. */
export function detectImageMimeType(base64: string, fallback = "image/jpeg"): string {
  const head = base64.trim().slice(0, 12);
  if (head.startsWith("iVBORw0KGgo")) return "image/png";
  if (head.startsWith("/9j/")) return "image/jpeg";
  if (head.startsWith("R0lGOD")) return "image/gif";
  if (head.startsWith("UklGR")) return "image/webp";
  return fallback || "image/jpeg";
}

const warmedOrigins = new Set<string>();

function warmUpOrigin(rawUrl: string): void {
  try {
    const httpUrl = rawUrl.replace(/^wss:\/\//i, "https://").replace(/^ws:\/\//i, "http://");
    const origin = new URL(httpUrl).origin;
    if (warmedOrigins.has(origin)) return;
    warmedOrigins.add(origin);
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    void fetch(`${origin}/`, { method: "HEAD", signal: ctrl.signal })
      .catch(() => undefined)
      .finally(() => clearTimeout(timer));
  } catch {
    // Ignore invalid URL during typing
  }
}

/** Pre-warms TLS session tickets for both HTTP and Realtime WebSocket hosts. */
export function warmUpProviderTls(preset: ProviderPreset, creds: ProviderCredentials): void {
  warmUpOrigin(normalizeBaseUrl(creds.baseUrl, preset.defaultBaseUrl));
  if (preset.realtimeWsUrl) {
    warmUpOrigin(preset.realtimeWsUrl);
  }
}

export type ChatMessage =
  | {
      role: "user";
      text: string;
      images?: ImageAttachment[];
    }
  | {
      role: "assistant";
      text: string;
      toolCalls?: ToolCall[];
    }
  | {
      role: "tool";
      toolCallId: string;
      toolName: string;
      content: string;
      images?: ImageAttachment[];
    };

export interface ModelResponse {
  text: string;
  toolCalls: ToolCall[];
}

function normalizeBaseUrl(url: string, fallback: string): string {
  const raw = (url || fallback).trim().replace(/\/+$/, "");
  return raw;
}

function parseJsonSafe(raw: unknown): Record<string, unknown> {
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

async function callOpenAI(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  signal?: AbortSignal;
}): Promise<ModelResponse> {
  const apiMessages: Record<string, unknown>[] = [
    { role: "system", content: params.systemPrompt },
  ];

  for (const m of params.messages) {
    if (m.role === "user") {
      if (m.images && m.images.length > 0) {
        const parts: Record<string, unknown>[] = [{ type: "text", text: m.text }];
        for (const img of m.images) {
          const mime = detectImageMimeType(img.base64, img.mimeType);
          if (img.label) {
            parts.push({ type: "text", text: img.label });
          }
          parts.push({
            type: "image_url",
            image_url: { url: `data:${mime};base64,${img.base64}`, detail: "high" },
          });
        }
        apiMessages.push({ role: "user", content: parts });
      } else {
        apiMessages.push({ role: "user", content: m.text });
      }
    } else if (m.role === "assistant") {
      const msg: Record<string, unknown> = {
        role: "assistant",
        content: m.text || null,
      };
      if (m.toolCalls && m.toolCalls.length > 0) {
        msg.tool_calls = m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: {
            name: tc.name,
            arguments: JSON.stringify(tc.arguments),
          },
        }));
      }
      apiMessages.push(msg);
    } else if (m.role === "tool") {
      apiMessages.push({
        role: "tool",
        tool_call_id: m.toolCallId,
        content: m.content,
      });
      if (m.images && m.images.length > 0) {
        const parts: Record<string, unknown>[] = [
          { type: "text", text: `[Tool ${m.toolName} screenshot]` },
        ];
        for (const img of m.images) {
          parts.push({
            type: "image_url",
            image_url: { url: `data:${img.mimeType};base64,${img.base64}`, detail: "high" },
          });
        }
        apiMessages.push({ role: "user", content: parts });
      }
    }
  }

  const body: Record<string, unknown> = {
    model: params.model,
    messages: apiMessages,
  };
  if (params.tools.length > 0) {
    body.tools = params.tools.map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters,
      },
    }));
    body.tool_choice = "auto";
  }

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (params.apiKey.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  }

  const resp = await fetch(`${params.baseUrl}/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: params.signal,
  });

  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    const errObj = data.error as Record<string, unknown> | undefined;
    const msg = errObj?.message || data.message || `HTTP ${resp.status}`;
    throw new Error(String(msg));
  }

  const choices = data.choices as Array<Record<string, unknown>> | undefined;
  const first = choices?.[0]?.message as Record<string, unknown> | undefined;
  const text = typeof first?.content === "string" ? first.content : "";
  const rawCalls = first?.tool_calls as Array<Record<string, unknown>> | undefined;

  const toolCalls: ToolCall[] = (rawCalls ?? []).map((tc, idx) => {
    const fn = tc.function as Record<string, unknown> | undefined;
    return {
      id: typeof tc.id === "string" ? tc.id : `call_${Date.now()}_${idx}`,
      name: typeof fn?.name === "string" ? fn.name : "",
      arguments: parseJsonSafe(fn?.arguments),
    };
  });

  return { text, toolCalls };
}

async function callAnthropic(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  signal?: AbortSignal;
}): Promise<ModelResponse> {
  const apiMessages: Record<string, unknown>[] = [];

  for (const m of params.messages) {
    if (m.role === "user") {
      const content: Record<string, unknown>[] = [];
      for (const img of m.images ?? []) {
        const mime = detectImageMimeType(img.base64, img.mimeType);
        content.push({
          type: "image",
          source: {
            type: "base64",
            media_type: mime,
            data: img.base64,
          },
        });
        if (img.label) {
          content.push({ type: "text", text: img.label });
        }
      }
      content.push({ type: "text", text: m.text });
      apiMessages.push({ role: "user", content });
    } else if (m.role === "assistant") {
      const content: Record<string, unknown>[] = [];
      if (m.text) {
        content.push({ type: "text", text: m.text });
      }
      for (const tc of m.toolCalls ?? []) {
        content.push({
          type: "tool_use",
          id: tc.id,
          name: tc.name,
          input: tc.arguments,
        });
      }
      if (content.length > 0) {
        apiMessages.push({ role: "assistant", content });
      }
    } else if (m.role === "tool") {
      const resultContent: Record<string, unknown>[] = [{ type: "text", text: m.content }];
      for (const img of m.images ?? []) {
        const mime = detectImageMimeType(img.base64, img.mimeType);
        resultContent.push({
          type: "image",
          source: {
            type: "base64",
            media_type: mime,
            data: img.base64,
          },
        });
        if (img.label) {
          resultContent.push({ type: "text", text: img.label });
        }
      }
      apiMessages.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: m.toolCallId,
            content: resultContent,
          },
        ],
      });
    }
  }

  const body: Record<string, unknown> = {
    model: params.model,
    max_tokens: 4096,
    system: params.systemPrompt,
    messages: apiMessages,
  };
  if (params.tools.length > 0) {
    body.tools = params.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
    }));
  }

  const resp = await fetch(`${params.baseUrl}/messages`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": params.apiKey.trim(),
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
    signal: params.signal,
  });

  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    const errObj = data.error as Record<string, unknown> | undefined;
    const msg = errObj?.message || `HTTP ${resp.status}`;
    throw new Error(String(msg));
  }

  const blocks = (data.content as Array<Record<string, unknown>> | undefined) ?? [];
  const texts: string[] = [];
  const toolCalls: ToolCall[] = [];

  for (const b of blocks) {
    if (b.type === "text" && typeof b.text === "string") {
      texts.push(b.text);
    } else if (b.type === "tool_use") {
      toolCalls.push({
        id: typeof b.id === "string" ? b.id : `toolu_${Date.now()}`,
        name: typeof b.name === "string" ? b.name : "",
        arguments: parseJsonSafe(b.input),
      });
    }
  }

  return { text: texts.join("\n"), toolCalls };
}

async function callGemini(params: {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  signal?: AbortSignal;
}): Promise<ModelResponse> {
  const contents: Record<string, unknown>[] = [];

  for (const m of params.messages) {
    if (m.role === "user") {
      const parts: Record<string, unknown>[] = [{ text: m.text }];
      for (const img of m.images ?? []) {
        const mime = detectImageMimeType(img.base64, img.mimeType);
        parts.push({
          inlineData: {
            mimeType: mime,
            data: img.base64,
          },
        });
        if (img.label) {
          parts.push({ text: img.label });
        }
      }
      contents.push({ role: "user", parts });
    } else if (m.role === "assistant") {
      const parts: Record<string, unknown>[] = [];
      if (m.text) {
        parts.push({ text: m.text });
      }
      for (const tc of m.toolCalls ?? []) {
        const part: Record<string, unknown> = {
          functionCall: {
            name: tc.name,
            args: tc.arguments,
          },
        };
        if (tc.thoughtSignature) {
          part.thoughtSignature = tc.thoughtSignature;
        }
        parts.push(part);
      }
      if (parts.length > 0) {
        contents.push({ role: "model", parts });
      }
    } else if (m.role === "tool") {
      const parts: Record<string, unknown>[] = [
        {
          functionResponse: {
            name: m.toolName,
            response: { result: m.content },
          },
        },
      ];
      for (const img of m.images ?? []) {
        const mime = detectImageMimeType(img.base64, img.mimeType);
        parts.push({
          inlineData: {
            mimeType: mime,
            data: img.base64,
          },
        });
        if (img.label) {
          parts.push({ text: img.label });
        }
      }
      contents.push({ role: "user", parts });
    }
  }

  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: params.systemPrompt }] },
    contents,
  };
  if (params.tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: params.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: t.parameters,
        })),
      },
    ];
  }

  const url = `${params.baseUrl}/models/${encodeURIComponent(params.model)}:generateContent?key=${encodeURIComponent(
    params.apiKey.trim(),
  )}`;

  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: params.signal,
  });

  const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;
  if (!resp.ok) {
    const errObj = data.error as Record<string, unknown> | undefined;
    const msg = errObj?.message || `HTTP ${resp.status}`;
    throw new Error(String(msg));
  }

  const candidates = (data.candidates as Array<Record<string, unknown>> | undefined) ?? [];
  const content = candidates[0]?.content as Record<string, unknown> | undefined;
  const parts = (content?.parts as Array<Record<string, unknown>> | undefined) ?? [];

  const texts: string[] = [];
  const toolCalls: ToolCall[] = [];

  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (typeof part.text === "string" && !part.thought) {
      texts.push(part.text);
    }
    if (part.functionCall && typeof part.functionCall === "object") {
      const fc = part.functionCall as Record<string, unknown>;
      toolCalls.push({
        id: `gem_${Date.now()}_${i}`,
        name: typeof fc.name === "string" ? fc.name : "",
        arguments: parseJsonSafe(fc.args),
        thoughtSignature: typeof part.thoughtSignature === "string" ? part.thoughtSignature : undefined,
      });
    }
  }

  return { text: texts.join("\n"), toolCalls };
}

export async function callModel(params: {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  systemPrompt: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  signal?: AbortSignal;
}): Promise<ModelResponse> {
  const baseUrl = normalizeBaseUrl(params.creds.baseUrl, params.preset.defaultBaseUrl);
  const model = (params.creds.model || params.preset.defaultModel).trim();
  if (!model) {
    throw new Error("请先填写模型名称");
  }
  if (!params.creds.apiKey.trim() && params.preset.id !== "custom") {
    throw new Error(`请先配置 ${params.preset.shortName} 的 API Key`);
  }

  if (params.preset.protocol === "anthropic") {
    return callAnthropic({
      baseUrl,
      apiKey: params.creds.apiKey,
      model,
      systemPrompt: params.systemPrompt,
      messages: params.messages,
      tools: params.tools,
      signal: params.signal,
    });
  }
  if (params.preset.protocol === "gemini") {
    return callGemini({
      baseUrl,
      apiKey: params.creds.apiKey,
      model,
      systemPrompt: params.systemPrompt,
      messages: params.messages,
      tools: params.tools,
      signal: params.signal,
    });
  }
  return callOpenAI({
    baseUrl,
    apiKey: params.creds.apiKey,
    model,
    systemPrompt: params.systemPrompt,
    messages: params.messages,
    tools: params.tools,
    signal: params.signal,
  });
}

export async function testConnection(
  preset: ProviderPreset,
  creds: ProviderCredentials,
): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const start = Date.now();
  try {
    const res = await callModel({
      preset,
      creds,
      systemPrompt: "Reply with OK only.",
      messages: [{ role: "user", text: "ping" }],
      tools: [],
    });
    const latencyMs = Date.now() - start;
    return {
      ok: true,
      latencyMs,
      message: res.text.trim().slice(0, 60) || "OK",
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}
