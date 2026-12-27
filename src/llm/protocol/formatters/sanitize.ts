import type { ChatMessage, ToolSpec } from "../types";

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
