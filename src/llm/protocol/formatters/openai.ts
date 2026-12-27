import type { ChatMessage, ImageAttachment } from "../types";
import { detectImageMimeType, sanitizeChatHistory } from "./sanitize";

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
