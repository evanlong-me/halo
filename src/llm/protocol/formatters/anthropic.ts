import type { ChatMessage, ToolSpec } from "../types";
import { detectImageMimeType, sanitizeChatHistory } from "./sanitize";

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
  opts?: { allowImages?: boolean; enableCacheControl?: boolean },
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

  // Rolling conversation breakpoint so multi-turn history & screenshots hit Anthropic prompt cache.
  if (opts?.enableCacheControl && apiMessages.length > 0) {
    const lastMsg = apiMessages[apiMessages.length - 1];
    if (lastMsg.content.length > 0) {
      const lastIdx = lastMsg.content.length - 1;
      lastMsg.content[lastIdx] = {
        ...lastMsg.content[lastIdx],
        cache_control: { type: "ephemeral" },
      };
    }
  }

  return apiMessages;
}

/**
 * Formats internal messages for Google Gemini `generateContent` API:
 * - Groups all contiguous `tool` responses into a single `role: "user"` turn so the count of
 *   `functionResponse` parts strictly equals the preceding model's `functionCall` parts
 * - Merges consecutive same-role turns and guarantees conversation starts with `role: "user"`
 */


/**
 * Builds Anthropic `system` blocks and `tools` with explicit `cache_control: { type: "ephemeral" }`
 * on the stable static prefix and the final tool declaration.
 */
export function buildAnthropicCachedPayloadParts(params: {
  staticSystem: string;
  dynamicSystem?: string;
  tools: ToolSpec[];
  enableCacheControl: boolean;
}): {
  system: string | Array<Record<string, unknown>>;
  tools?: Array<Record<string, unknown>>;
} {
  const staticTrim = params.staticSystem.trim();
  const dynTrim = params.dynamicSystem?.trim() ?? "";
  let system: string | Array<Record<string, unknown>>;
  if (!params.enableCacheControl) {
    system = dynTrim ? `${staticTrim}\n\n${dynTrim}` : params.staticSystem;
  } else {
    const blocks: Array<Record<string, unknown>> = [
      {
        type: "text",
        text: staticTrim || params.staticSystem,
        cache_control: { type: "ephemeral" },
      },
    ];
    if (dynTrim) {
      blocks.push({ type: "text", text: dynTrim });
    }
    system = blocks;
  }

  let tools: Array<Record<string, unknown>> | undefined;
  if (params.tools.length > 0) {
    tools = params.tools.map((t, i) => ({
      name: t.name,
      description: t.description,
      input_schema: t.parameters,
      ...(params.enableCacheControl && i === params.tools.length - 1
        ? { cache_control: { type: "ephemeral" } }
        : {}),
    }));
  }
  return { system, tools };
}
