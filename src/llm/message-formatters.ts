/**
 * Cross-protocol message history sanitizer and wire-format serializers for:
 *  - OpenAI Chat Completions (`/chat/completions`)
 *  - OpenAI Responses API (`chatgpt.com/backend-api/codex/responses` & `/v1/responses`)
 *  - Anthropic Messages API (`/v1/messages`)
 *  - Google Gemini `generateContent` / `streamGenerateContent`
 *
 * Centralizing sanitization here ensures switching models/providers mid-session or
 * compacting conversation history NEVER leaves orphaned tool calls/outputs or sends
 * images to text-only models.
 */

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

/** Detects actual image MIME from base64 magic prefix so APIs never reject mismatched headers. */
export function detectImageMimeType(base64: string, fallback = "image/jpeg"): string {
  const head = base64.trim().slice(0, 12);
  if (head.startsWith("iVBORw0KGgo")) return "image/png";
  if (head.startsWith("/9j/")) return "image/jpeg";
  if (head.startsWith("R0lGOD")) return "image/gif";
  if (head.startsWith("UklGR")) return "image/webp";
  return fallback || "image/jpeg";
}

/**
 * Sanitizes internal conversation history before serializing for ANY wire protocol:
 *  1. Drops orphaned `role: "tool"` messages whose `toolCallId` does not match an immediately
 *     preceding `assistant.toolCalls` block (prevents HTTP 400 after compaction or model switch).
 *  2. Drops unmatched `toolCalls` from `assistant` messages when their corresponding tool result
 *     was truncated away (prevents strict OpenAI/Anthropic/Responses 400 rejections).
 *  3. Strips `images` when `allowImages === false` (text-only models), preserving a concise text
 *     placeholder so historical screenshots from a prior vision turn never cause HTTP 400.
 */
export function sanitizeChatHistory(
  messages: ChatMessage[],
  opts?: { allowImages?: boolean },
): ChatMessage[] {
  const allowImages = opts?.allowImages !== false;
  const paired: ChatMessage[] = [];

  let i = 0;
  while (i < messages.length) {
    const m = messages[i];
    if (m.role === "user") {
      if (!allowImages && m.images && m.images.length > 0) {
        const note = `[已省略 ${m.images.length} 张截图：当前模型不支持视觉输入]`;
        paired.push({
          role: "user",
          text: m.text.trim() ? `${m.text}\n${note}` : note,
        });
      } else {
        paired.push(m);
      }
      i += 1;
      continue;
    }

    if (m.role === "tool") {
      // Orphaned tool message without a preceding assistant tool_calls block -> drop safely
      i += 1;
      continue;
    }

    // m.role === "assistant"
    const rawCalls = m.toolCalls ?? [];
    if (rawCalls.length === 0) {
      if (m.text.trim()) {
        paired.push({ role: "assistant", text: m.text });
      }
      i += 1;
      continue;
    }

    // Collect contiguous following tool results and pair by call ID
    const followingTools: Array<Extract<ChatMessage, { role: "tool" }>> = [];
    let j = i + 1;
    while (j < messages.length && messages[j].role === "tool") {
      followingTools.push(messages[j] as Extract<ChatMessage, { role: "tool" }>);
      j += 1;
    }

    const callIdSet = new Set(rawCalls.map((tc) => tc.id).filter(Boolean));
    const matchedTools = followingTools.filter((tm) => callIdSet.has(tm.toolCallId));
    const matchedIdSet = new Set(matchedTools.map((tm) => tm.toolCallId));
    const validCalls = rawCalls.filter((tc) => matchedIdSet.has(tc.id));

    if (validCalls.length > 0) {
      paired.push({
        role: "assistant",
        text: m.text,
        toolCalls: validCalls,
      });
      for (const tm of matchedTools) {
        if (!allowImages && tm.images && tm.images.length > 0) {
          paired.push({
            role: "tool",
            toolCallId: tm.toolCallId,
            toolName: tm.toolName,
            content: tm.content
              ? `${tm.content}\n[已省略 ${tm.images.length} 张截图：当前模型不支持视觉输入]`
              : `[已省略 ${tm.images.length} 张截图：当前模型不支持视觉输入]`,
          });
        } else {
          paired.push(tm);
        }
      }
    } else if (m.text.trim()) {
      paired.push({ role: "assistant", text: m.text });
    }

    i = j;
  }

  return paired;
}

const GEMINI_ALLOWED_TYPES = new Set([
  "string",
  "number",
  "integer",
  "boolean",
  "array",
  "object",
]);

function resolveLocalRef(
  ref: string,
  defs: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  if (!defs || typeof ref !== "string") return undefined;
  const match = ref.match(/^#\/(?:\$defs|definitions)\/(.+)$/);
  if (!match) return undefined;
  const key = decodeURIComponent(match[1]);
  const target = defs[key];
  return target && typeof target === "object" && !Array.isArray(target)
    ? (target as Record<string, unknown>)
    : undefined;
}

/**
 * Recursively converts arbitrary JSON Schema (e.g. from third-party MCP servers) into the strict
 * OpenAPI 3.0 `Schema` subset accepted by Gemini REST (`generateContent`) and Gemini Live.
 */
export function sanitizeGeminiSchema(
  raw: unknown,
  defs?: Record<string, unknown>,
  depth = 0,
): Record<string, unknown> {
  if (depth > 10 || !raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { type: "string" };
  }
  const src = raw as Record<string, unknown>;
  const localDefs =
    (src.$defs as Record<string, unknown> | undefined) ??
    (src.definitions as Record<string, unknown> | undefined) ??
    defs;

  if (typeof src.$ref === "string") {
    const resolved = resolveLocalRef(src.$ref, localDefs);
    if (resolved) {
      const merged: Record<string, unknown> = { ...resolved };
      if (typeof src.description === "string" && !merged.description) {
        merged.description = src.description;
      }
      return sanitizeGeminiSchema(merged, localDefs, depth + 1);
    }
  }

  let nullable = src.nullable === true;
  let working: Record<string, unknown> = src;

  const union = Array.isArray(src.anyOf)
    ? src.anyOf
    : Array.isArray(src.oneOf)
      ? src.oneOf
      : null;
  if (union && union.length > 0 && !src.type) {
    let picked: Record<string, unknown> | null = null;
    for (const branch of union) {
      if (!branch || typeof branch !== "object" || Array.isArray(branch)) continue;
      const b = branch as Record<string, unknown>;
      if (b.type === "null") {
        nullable = true;
      } else if (!picked) {
        picked = b;
      }
    }
    if (picked) {
      working = {
        ...picked,
        ...(typeof src.description === "string" && !picked.description
          ? { description: src.description }
          : {}),
      };
    }
  }

  if (Array.isArray(working.allOf) && working.allOf.length > 0 && !working.type) {
    const mergedProps: Record<string, unknown> = {};
    const mergedReq: string[] = [];
    let firstDesc = typeof working.description === "string" ? working.description : undefined;
    for (const item of working.allOf) {
      const s = sanitizeGeminiSchema(item, localDefs, depth + 1);
      if (!firstDesc && typeof s.description === "string") firstDesc = s.description;
      if (s.properties && typeof s.properties === "object") {
        Object.assign(mergedProps, s.properties);
      }
      if (Array.isArray(s.required)) {
        for (const r of s.required) {
          if (typeof r === "string" && !mergedReq.includes(r)) mergedReq.push(r);
        }
      }
    }
    if (Object.keys(mergedProps).length > 0) {
      return {
        type: "object",
        ...(firstDesc ? { description: firstDesc.slice(0, 512) } : {}),
        ...(nullable ? { nullable: true } : {}),
        properties: mergedProps,
        ...(mergedReq.length > 0 ? { required: mergedReq } : {}),
      };
    }
  }

  let schemaType: string | undefined;
  if (typeof working.type === "string") {
    const lower = working.type.toLowerCase();
    if (GEMINI_ALLOWED_TYPES.has(lower)) schemaType = lower;
  } else if (Array.isArray(working.type)) {
    for (const t of working.type) {
      if (t === "null") {
        nullable = true;
      } else if (typeof t === "string" && !schemaType && GEMINI_ALLOWED_TYPES.has(t.toLowerCase())) {
        schemaType = t.toLowerCase();
      }
    }
  }

  if (!schemaType) {
    if (working.properties && typeof working.properties === "object") schemaType = "object";
    else if (working.items !== undefined) schemaType = "array";
    else schemaType = "string";
  }

  const out: Record<string, unknown> = { type: schemaType };

  if (typeof working.description === "string" && working.description.trim()) {
    out.description = working.description.trim().slice(0, 512);
  }
  if (nullable) {
    out.nullable = true;
  }

  if (working.const !== undefined) {
    out.type = "string";
    out.enum = [String(working.const)];
  } else if (Array.isArray(working.enum) && working.enum.length > 0) {
    out.type = "string";
    out.enum = working.enum.filter((v) => v !== null && v !== undefined).map(String);
    if ((out.enum as string[]).length === 0) delete out.enum;
  }

  if (out.type === "string") {
    if (typeof working.format === "string" && (working.format === "date-time" || working.format === "enum")) {
      out.format = working.format;
    }
    if (typeof working.minLength === "number" && Number.isFinite(working.minLength)) {
      out.minLength = Math.max(0, Math.round(working.minLength));
    }
    if (typeof working.maxLength === "number" && Number.isFinite(working.maxLength)) {
      out.maxLength = Math.max(0, Math.round(working.maxLength));
    }
    if (typeof working.pattern === "string" && working.pattern) {
      out.pattern = working.pattern;
    }
  } else if (out.type === "number" || out.type === "integer") {
    const minVal =
      typeof working.minimum === "number"
        ? working.minimum
        : typeof working.exclusiveMinimum === "number"
          ? working.exclusiveMinimum
          : undefined;
    const maxVal =
      typeof working.maximum === "number"
        ? working.maximum
        : typeof working.exclusiveMaximum === "number"
          ? working.exclusiveMaximum
          : undefined;
    if (minVal !== undefined && Number.isFinite(minVal)) out.minimum = minVal;
    if (maxVal !== undefined && Number.isFinite(maxVal)) out.maximum = maxVal;
  } else if (out.type === "array") {
    const itemRaw = Array.isArray(working.items) ? working.items[0] : working.items;
    out.items = sanitizeGeminiSchema(itemRaw, localDefs, depth + 1);
    if (typeof working.minItems === "number" && Number.isFinite(working.minItems)) {
      out.minItems = Math.max(0, Math.round(working.minItems));
    }
    if (typeof working.maxItems === "number" && Number.isFinite(working.maxItems)) {
      out.maxItems = Math.max(0, Math.round(working.maxItems));
    }
  } else if (out.type === "object") {
    const rawProps =
      working.properties && typeof working.properties === "object" && !Array.isArray(working.properties)
        ? (working.properties as Record<string, unknown>)
        : {};
    const cleanProps: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawProps)) {
      cleanProps[k] = sanitizeGeminiSchema(v, localDefs, depth + 1);
    }
    if (Object.keys(cleanProps).length > 0) {
      out.properties = cleanProps;
      if (Array.isArray(working.required)) {
        const cleanReq = working.required.filter(
          (r): r is string => typeof r === "string" && r in cleanProps,
        );
        if (cleanReq.length > 0) out.required = cleanReq;
      }
    }
  }

  return out;
}

export function formatGeminiFunctionDeclarations(
  tools: ToolSpec[],
): Array<Record<string, unknown>> {
  return tools.map((t) => {
    const sanitized = sanitizeGeminiSchema(t.parameters);
    const props = (sanitized.properties as Record<string, unknown> | undefined) ?? {};
    const hasProps = Object.keys(props).length > 0;
    const desc = (t.description || t.name).trim().slice(0, 512);
    if (!hasProps) {
      return {
        name: t.name,
        description: desc,
      };
    }
    return {
      name: t.name,
      description: desc,
      parameters: sanitized,
    };
  });
}

/**
 * Formats internal messages for OpenAI-compatible Chat Completions API.
 * Strictly preserves contiguous `role: "tool"` blocks after an assistant `tool_calls` message
 * and flushes any tool screenshots as a single follow-up `user` message AFTER all tool outputs.
 */
export function formatOpenAIMessages(
  systemPrompt: string,
  messages: ChatMessage[],
  systemPromptDynamic?: string,
  opts?: { allowImages?: boolean },
): Record<string, unknown>[] {
  const safeMessages = sanitizeChatHistory(messages, opts);
  const apiMessages: Record<string, unknown>[] = [
    { role: "system", content: systemPrompt },
  ];

  const pushUserMessage = (content: string | Record<string, unknown>[]) => {
    const prev = apiMessages[apiMessages.length - 1];
    if (prev && prev.role === "user") {
      const prevContent = prev.content;
      if (typeof prevContent === "string" && typeof content === "string") {
        prev.content = prevContent && content ? `${prevContent}\n\n${content}` : prevContent || content;
        return;
      }
      const prevParts: Record<string, unknown>[] =
        typeof prevContent === "string"
          ? prevContent
            ? [{ type: "text", text: prevContent }]
            : []
          : Array.isArray(prevContent)
            ? [...(prevContent as Record<string, unknown>[])]
            : [];
      const nextParts: Record<string, unknown>[] =
        typeof content === "string"
          ? content
            ? [{ type: "text", text: content }]
            : []
          : content;
      prev.content = [...prevParts, ...nextParts];
      return;
    }
    apiMessages.push({ role: "user", content });
  };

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
    pushUserMessage(parts);
    pendingToolImages = [];
  };

  for (const m of safeMessages) {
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
        pushUserMessage(parts);
      } else {
        pushUserMessage(m.text);
      }
    } else if (m.role === "assistant") {
      const hasTools = Boolean(m.toolCalls && m.toolCalls.length > 0);
      if (!m.text.trim() && !hasTools) {
        continue;
      }
      const msg: Record<string, unknown> = {
        role: "assistant",
        content: m.text || null,
      };
      if (hasTools && m.toolCalls) {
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

  const dynTail = systemPromptDynamic?.trim() ?? "";
  if (dynTail) {
    pushUserMessage(`[Runtime Context]\n${dynTail}`);
  }

  return apiMessages;
}

/**
 * Formats internal messages into OpenAI Responses API `input` items (`chatgpt.com/backend-api/codex/responses`
 * and `/v1/responses`), preserving multi-tool calls, screenshots (`input_image`), and dynamic runtime context.
 */
export function formatOpenAIResponsesInput(
  messages: ChatMessage[],
  systemPromptDynamic?: string,
  opts?: { allowImages?: boolean },
): Record<string, unknown>[] {
  const safeMessages = sanitizeChatHistory(messages, opts);
  const inputItems: Record<string, unknown>[] = [];
  let pendingToolImages: Array<{ toolName: string; img: ImageAttachment }> = [];

  const pushUserParts = (parts: Record<string, unknown>[]) => {
    if (parts.length === 0) return;
    const prev = inputItems[inputItems.length - 1];
    if (prev && prev.type === "message" && prev.role === "user" && Array.isArray(prev.content)) {
      prev.content = [...(prev.content as Record<string, unknown>[]), ...parts];
      return;
    }
    inputItems.push({
      type: "message",
      role: "user",
      content: parts,
    });
  };

  const flushPendingToolImages = () => {
    if (pendingToolImages.length === 0) return;
    const parts: Record<string, unknown>[] = [];
    for (const entry of pendingToolImages) {
      const mime = detectImageMimeType(entry.img.base64, entry.img.mimeType);
      parts.push({
        type: "input_text",
        text: entry.img.label
          ? `[Tool ${entry.toolName}] ${entry.img.label}`
          : `[Tool ${entry.toolName} screenshot]`,
      });
      parts.push({
        type: "input_image",
        image_url: `data:${mime};base64,${entry.img.base64}`,
      });
    }
    pushUserParts(parts);
    pendingToolImages = [];
  };

  for (const m of safeMessages) {
    if (m.role !== "tool") {
      flushPendingToolImages();
    }
    if (m.role === "user") {
      const parts: Record<string, unknown>[] = [];
      if (m.text.trim() || !m.images || m.images.length === 0) {
        parts.push({ type: "input_text", text: m.text || " " });
      }
      if (m.images && m.images.length > 0) {
        for (const img of m.images) {
          const mime = detectImageMimeType(img.base64, img.mimeType);
          if (img.label) {
            parts.push({ type: "input_text", text: img.label });
          }
          parts.push({
            type: "input_image",
            image_url: `data:${mime};base64,${img.base64}`,
          });
        }
      }
      pushUserParts(parts);
    } else if (m.role === "assistant") {
      const hasTools = Boolean(m.toolCalls && m.toolCalls.length > 0);
      if (!m.text.trim() && !hasTools) continue;
      if (m.text.trim()) {
        inputItems.push({
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: m.text }],
        });
      }
      if (hasTools && m.toolCalls) {
        for (const tc of m.toolCalls) {
          inputItems.push({
            type: "function_call",
            call_id: tc.id,
            name: tc.name,
            arguments: JSON.stringify(tc.arguments ?? {}),
          });
        }
      }
    } else if (m.role === "tool") {
      inputItems.push({
        type: "function_call_output",
        call_id: m.toolCallId,
        output: m.content || "",
      });
      if (m.images && m.images.length > 0) {
        for (const img of m.images) {
          pendingToolImages.push({ toolName: m.toolName, img });
        }
      }
    }
  }

  flushPendingToolImages();

  const dynTail = systemPromptDynamic?.trim() ?? "";
  if (dynTail) {
    pushUserParts([{ type: "input_text", text: `[Runtime Context]\n${dynTail}` }]);
  }

  if (inputItems.length === 0) {
    pushUserParts([{ type: "input_text", text: "继续。" }]);
  }

  return inputItems;
}

function sanitizeAnthropicToolId(rawId: string): string {
  const clean = rawId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  return clean || "toolu_0";
}

/**
 * Formats internal messages for Anthropic Messages API:
 * - Merges all contiguous `tool` results (and adjacent `user` turns) into ONE `role: "user"` message
 * - Ensures strict alternating `user`/`assistant` roles starting with `user`
 * - Sanitizes `tool_use.id` / `tool_result.tool_use_id` to `^[a-zA-Z0-9_-]+$`
 */
export function formatAnthropicMessages(
  messages: ChatMessage[],
  opts?: { allowImages?: boolean },
): Record<string, unknown>[] {
  const safeMessages = sanitizeChatHistory(messages, opts);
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

  for (const m of safeMessages) {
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
          id: sanitizeAnthropicToolId(tc.id),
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
          tool_use_id: sanitizeAnthropicToolId(m.toolCallId),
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
export function formatGeminiContents(
  messages: ChatMessage[],
  systemPromptDynamic?: string,
  opts?: { allowImages?: boolean },
): Record<string, unknown>[] {
  const safeMessages = sanitizeChatHistory(messages, opts);
  const contents: Array<{ role: "user" | "model"; parts: Record<string, unknown>[] }> = [];
  const callIdToGeminiId = new Map<string, string>();
  for (const m of safeMessages) {
    if (m.role === "assistant") {
      for (const tc of m.toolCalls ?? []) {
        if (tc.geminiCallId) {
          callIdToGeminiId.set(tc.id, tc.geminiCallId);
        }
      }
    }
  }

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
  while (i < safeMessages.length) {
    const m = safeMessages[i];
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
      const fnParts: Record<string, unknown>[] = [];
      const mediaParts: Record<string, unknown>[] = [];
      while (i < safeMessages.length && safeMessages[i].role === "tool") {
        const tm = safeMessages[i] as Extract<ChatMessage, { role: "tool" }>;
        const gemId = callIdToGeminiId.get(tm.toolCallId);
        const fnResp: Record<string, unknown> = {
          name: tm.toolName,
          response: { result: tm.content },
        };
        if (gemId) {
          fnResp.id = gemId;
        }
        fnParts.push({ functionResponse: fnResp });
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

  const dynTail = systemPromptDynamic?.trim() ?? "";
  if (dynTail) {
    pushParts("user", [{ text: `[Runtime Context]\n${dynTail}` }]);
  }

  return contents;
}
