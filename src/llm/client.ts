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
  /** Populated when the provider returned malformed JSON for tool arguments. */
  parseError?: string;
  /** Original Gemini functionCall.id when provided by newer Gemini models. */
  geminiCallId?: string;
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

/** Pre-warms TLS session tickets for HTTP (and Realtime WS only when realtime mode is active). */
export function warmUpProviderTls(
  preset: ProviderPreset,
  creds: ProviderCredentials,
  includeRealtime = false,
): void {
  warmUpOrigin(normalizeBaseUrl(creds.baseUrl, preset.defaultBaseUrl));
  if (includeRealtime && preset.realtimeWsUrl) {
    warmUpOrigin(preset.realtimeWsUrl);
  }
}

/**
 * Converts ToolSpec[] into Gemini-compatible `functionDeclarations`.
 * Google Gemini REST (`generateContent`) and Live (`BidiGenerateContent`) APIs strictly reject
 * `parameters: { type: "object", properties: {} }` with HTTP 400, so parameterless tools MUST
 * omit the `parameters` key altogether.
 */
export function formatGeminiFunctionDeclarations(
  tools: ToolSpec[],
): Array<Record<string, unknown>> {
  return tools.map((t) => {
    const props = t.parameters?.properties ?? {};
    const hasProps = Object.keys(props).length > 0;
    if (!hasProps) {
      return {
        name: t.name,
        description: t.description,
      };
    }
    return {
      name: t.name,
      description: t.description,
      parameters: t.parameters,
    };
  });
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

const DEFAULT_REQUEST_TIMEOUT_MS = 90_000;
const MAX_TRANSIENT_RETRIES = 2;
const RETRYABLE_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

function normalizeBaseUrl(url: string, fallback: string): string {
  return (url || fallback).trim().replace(/\/+$/, "");
}

function parseToolArgs(raw: unknown): { args: Record<string, unknown>; parseError?: string } {
  if (raw === undefined || raw === null || raw === "") {
    return { args: {} };
  }
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return { args: raw as Record<string, unknown> };
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return { args: {} };
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return { args: parsed as Record<string, unknown> };
      }
      return {
        args: {},
        parseError: `Expected JSON object for tool arguments, got ${Array.isArray(parsed) ? "array" : typeof parsed}`,
      };
    } catch (err) {
      return {
        args: {},
        parseError: `Malformed JSON arguments: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  return { args: {}, parseError: `Unsupported arguments payload type: ${typeof raw}` };
}

function extractOpenAIText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      if (typeof item === "string") {
        parts.push(item);
      } else if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        if (typeof obj.text === "string") {
          parts.push(obj.text);
        }
      }
    }
    return parts.join("\n");
  }
  return "";
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new Error("Aborted"));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Aborted"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const secs = Number(headerVal.trim());
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(Math.max(Math.round(secs * 1000), 500), 10_000);
  }
  const dateMs = Date.parse(headerVal);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    if (delta > 0) return Math.min(delta, 10_000);
  }
  return null;
}

async function fetchJsonWithRetry(params: {
  url: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{ ok: boolean; status: number; data: Record<string, unknown> }> {
  const timeoutMs = params.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  let lastError: unknown = null;

  for (let attempt = 0; attempt <= MAX_TRANSIENT_RETRIES; attempt++) {
    if (params.signal?.aborted) {
      throw new Error("Aborted");
    }

    const reqCtrl = new AbortController();
    let timedOut = false;
    const onExternalAbort = () => reqCtrl.abort();
    params.signal?.addEventListener("abort", onExternalAbort, { once: true });
    const timer = setTimeout(() => {
      timedOut = true;
      reqCtrl.abort();
    }, timeoutMs);

    try {
      const resp = await fetch(params.url, {
        method: "POST",
        headers: params.headers,
        body: params.body,
        signal: reqCtrl.signal,
      });
      const data = (await resp.json().catch(() => ({}))) as Record<string, unknown>;

      if (resp.ok) {
        return { ok: true, status: resp.status, data };
      }

      if (RETRYABLE_HTTP_STATUSES.has(resp.status) && attempt < MAX_TRANSIENT_RETRIES) {
        const retryAfter = parseRetryAfterMs(resp.headers.get("retry-after"));
        const backoffMs = retryAfter ?? (attempt === 0 ? 900 : 2_200);
        await sleepAbortable(backoffMs, params.signal);
        continue;
      }

      return { ok: false, status: resp.status, data };
    } catch (err) {
      if (params.signal?.aborted) {
        throw err;
      }
      lastError = timedOut
        ? new Error(`模型请求超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`)
        : err;
      if (attempt < MAX_TRANSIENT_RETRIES) {
        const backoffMs = attempt === 0 ? 900 : 2_200;
        await sleepAbortable(backoffMs, params.signal);
        continue;
      }
      throw lastError;
    } finally {
      clearTimeout(timer);
      params.signal?.removeEventListener("abort", onExternalAbort);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError ?? "请求失败"));
}

/**
 * Formats internal messages for OpenAI-compatible Chat Completions API.
 * Strictly preserves contiguous `role: "tool"` blocks after an assistant `tool_calls` message
 * and flushes any tool screenshots as a single follow-up `user` message AFTER all tool outputs.
 */
export function formatOpenAIMessages(
  systemPrompt: string,
  messages: ChatMessage[],
): Record<string, unknown>[] {
  const apiMessages: Record<string, unknown>[] = [
    { role: "system", content: systemPrompt },
  ];

  let pendingToolImages: Array<{ toolName: string; img: ImageAttachment }> = [];
  const flushPendingToolImages = () => {
    if (pendingToolImages.length === 0) return;
    const parts: Record<string, unknown>[] = [];
    for (const entry of pendingToolImages) {
      const mime = detectImageMimeType(entry.img.base64, entry.img.mimeType);
      parts.push({
        type: "text",
        text: entry.img.label
          ? `[Tool ${entry.toolName}] ${entry.img.label}`
          : `[Tool ${entry.toolName} screenshot]`,
      });
      parts.push({
        type: "image_url",
        image_url: { url: `data:${mime};base64,${entry.img.base64}`, detail: "high" },
      });
    }
    apiMessages.push({ role: "user", content: parts });
    pendingToolImages = [];
  };

  for (const m of messages) {
    if (m.role !== "tool") {
      flushPendingToolImages();
    }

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
        for (const img of m.images) {
          pendingToolImages.push({ toolName: m.toolName, img });
        }
      }
    }
  }

  flushPendingToolImages();
  return apiMessages;
}

/**
 * Formats internal messages for Anthropic Messages API:
 * - Merges all contiguous `tool` results (and adjacent `user` turns) into ONE `role: "user"` message
 * - Ensures strict alternating `user`/`assistant` roles starting with `user`
 */
export function formatAnthropicMessages(messages: ChatMessage[]): Record<string, unknown>[] {
  const apiMessages: Array<{ role: "user" | "assistant"; content: Record<string, unknown>[] }> = [];

  const pushBlocks = (role: "user" | "assistant", blocks: Record<string, unknown>[]) => {
    if (blocks.length === 0) return;
    const prev = apiMessages[apiMessages.length - 1];
    if (prev && prev.role === role) {
      prev.content.push(...blocks);
    } else {
      apiMessages.push({ role, content: [...blocks] });
    }
  };

  for (const m of messages) {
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
      content.push({ type: "text", text: m.text || "继续。" });
      pushBlocks("user", content);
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
      pushBlocks("assistant", content);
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
      pushBlocks("user", [
        {
          type: "tool_result",
          tool_use_id: m.toolCallId,
          content: resultContent,
        },
      ]);
    }
  }

  if (apiMessages.length === 0 || apiMessages[0].role !== "user") {
    apiMessages.unshift({
      role: "user",
      content: [{ type: "text", text: "请基于已有上下文继续完成任务。" }],
    });
  }

  return apiMessages;
}

/**
 * Formats internal messages for Google Gemini `generateContent` API:
 * - Groups all contiguous `tool` responses into a single `role: "user"` turn so the count of
 *   `functionResponse` parts strictly equals the preceding model's `functionCall` parts
 * - Merges consecutive same-role turns and guarantees conversation starts with `role: "user"`
 */
export function formatGeminiContents(messages: ChatMessage[]): Record<string, unknown>[] {
  const contents: Array<{ role: "user" | "model"; parts: Record<string, unknown>[] }> = [];

  const pushParts = (role: "user" | "model", parts: Record<string, unknown>[]) => {
    if (parts.length === 0) return;
    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) {
      prev.parts.push(...parts);
    } else {
      contents.push({ role, parts: [...parts] });
    }
  };

  let i = 0;
  while (i < messages.length) {
    const m = messages[i];
    if (m.role === "user") {
      const parts: Record<string, unknown>[] = [{ text: m.text || "继续。" }];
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
      pushParts("user", parts);
      i += 1;
    } else if (m.role === "assistant") {
      const parts: Record<string, unknown>[] = [];
      if (m.text) {
        parts.push({ text: m.text });
      }
      for (const tc of m.toolCalls ?? []) {
        const fcObj: Record<string, unknown> = {
          name: tc.name,
          args: tc.arguments,
        };
        if (tc.geminiCallId) {
          fcObj.id = tc.geminiCallId;
        }
        const part: Record<string, unknown> = {
          functionCall: fcObj,
        };
        if (tc.thoughtSignature) {
          part.thoughtSignature = tc.thoughtSignature;
        }
        parts.push(part);
      }
      pushParts("model", parts);
      i += 1;
    } else if (m.role === "tool") {
      // Batch all contiguous tool responses into ONE user turn: functionResponses first, then media
      const fnParts: Record<string, unknown>[] = [];
      const mediaParts: Record<string, unknown>[] = [];
      while (i < messages.length && messages[i].role === "tool") {
        const tm = messages[i] as Extract<ChatMessage, { role: "tool" }>;
        fnParts.push({
          functionResponse: {
            name: tm.toolName,
            response: { result: tm.content },
          },
        });
        for (const img of tm.images ?? []) {
          const mime = detectImageMimeType(img.base64, img.mimeType);
          mediaParts.push({
            inlineData: {
              mimeType: mime,
              data: img.base64,
            },
          });
          if (img.label) {
            mediaParts.push({ text: img.label });
          }
        }
        i += 1;
      }
      pushParts("user", [...fnParts, ...mediaParts]);
    }
  }

  if (contents.length === 0 || contents[0].role !== "user") {
    contents.unshift({
      role: "user",
      parts: [{ text: "请基于已有上下文继续完成任务。" }],
    });
  }

  return contents;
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
  const apiMessages = formatOpenAIMessages(params.systemPrompt, params.messages);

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

  const { ok, status, data } = await fetchJsonWithRetry({
    url: `${params.baseUrl}/chat/completions`,
    headers,
    body: JSON.stringify(body),
    signal: params.signal,
  });

  if (!ok) {
    const errObj = data.error as Record<string, unknown> | undefined;
    const msg = errObj?.message || data.message || `HTTP ${status}`;
    throw new Error(String(msg));
  }

  const choices = data.choices as Array<Record<string, unknown>> | undefined;
  const first = choices?.[0]?.message as Record<string, unknown> | undefined;
  const text = extractOpenAIText(first?.content);
  const rawCalls = first?.tool_calls as Array<Record<string, unknown>> | undefined;

  const toolCalls: ToolCall[] = (rawCalls ?? []).map((tc, idx) => {
    const fn = tc.function as Record<string, unknown> | undefined;
    const parsed = parseToolArgs(fn?.arguments);
    return {
      id: typeof tc.id === "string" && tc.id ? tc.id : `call_${Date.now()}_${idx}`,
      name: typeof fn?.name === "string" ? fn.name.trim() : "",
      arguments: parsed.args,
      parseError: parsed.parseError,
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
  const apiMessages = formatAnthropicMessages(params.messages);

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

  const { ok, status, data } = await fetchJsonWithRetry({
    url: `${params.baseUrl}/messages`,
    headers: {
      "Content-Type": "application/json",
      "x-api-key": params.apiKey.trim(),
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
    signal: params.signal,
  });

  if (!ok) {
    const errObj = data.error as Record<string, unknown> | undefined;
    const msg = errObj?.message || `HTTP ${status}`;
    throw new Error(String(msg));
  }

  const blocks = (data.content as Array<Record<string, unknown>> | undefined) ?? [];
  const texts: string[] = [];
  const toolCalls: ToolCall[] = [];

  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.type === "text" && typeof b.text === "string") {
      texts.push(b.text);
    } else if (b.type === "tool_use") {
      const parsed = parseToolArgs(b.input);
      toolCalls.push({
        id: typeof b.id === "string" && b.id ? b.id : `toolu_${Date.now()}_${i}`,
        name: typeof b.name === "string" ? b.name.trim() : "",
        arguments: parsed.args,
        parseError: parsed.parseError,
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
  const contents = formatGeminiContents(params.messages);

  const body: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: params.systemPrompt }] },
    contents,
  };
  if (params.tools.length > 0) {
    body.tools = [
      {
        functionDeclarations: formatGeminiFunctionDeclarations(params.tools),
      },
    ];
  }

  const cleanModel = params.model.replace(/^models\//i, "").trim();
  const url = `${params.baseUrl}/models/${encodeURIComponent(cleanModel)}:generateContent?key=${encodeURIComponent(
    params.apiKey.trim(),
  )}`;

  const { ok, status, data } = await fetchJsonWithRetry({
    url,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: params.signal,
  });

  if (!ok) {
    const errObj = data.error as Record<string, unknown> | undefined;
    const msg = errObj?.message || `HTTP ${status}`;
    throw new Error(String(msg));
  }

  const candidates = (data.candidates as Array<Record<string, unknown>> | undefined) ?? [];
  const firstCandidate = candidates[0];
  const content = firstCandidate?.content as Record<string, unknown> | undefined;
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
      const parsed = parseToolArgs(fc.args);
      const rawId = typeof fc.id === "string" && fc.id.trim() ? fc.id.trim() : undefined;
      toolCalls.push({
        id: rawId ?? `gem_${Date.now()}_${i}`,
        name: typeof fc.name === "string" ? fc.name.trim() : "",
        arguments: parsed.args,
        parseError: parsed.parseError,
        geminiCallId: rawId,
        thoughtSignature:
          typeof part.thoughtSignature === "string" ? part.thoughtSignature : undefined,
      });
    }
  }

  if (texts.length === 0 && toolCalls.length === 0) {
    const finishReason = String(firstCandidate?.finishReason ?? "");
    const blockReason = String(
      (data.promptFeedback as Record<string, unknown> | undefined)?.blockReason ?? "",
    );
    if (blockReason) {
      throw new Error(`Gemini 拒绝处理该请求 (${blockReason})`);
    }
    if (finishReason && finishReason !== "STOP") {
      throw new Error(`Gemini 未返回有效内容 (${finishReason})`);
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
