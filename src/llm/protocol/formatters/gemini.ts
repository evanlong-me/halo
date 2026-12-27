import type { ChatMessage, ToolSpec } from "../types";
import { detectImageMimeType, sanitizeChatHistory, sanitizeGeminiSchema } from "./sanitize";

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
