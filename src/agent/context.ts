import { callModel, type ChatMessage } from "../llm/client";
import type { ProviderCredentials, ProviderPreset } from "../llm/providers";

/**
 * Production-grade multi-tier rolling context manager (ChatGPT / Cursor style):
 *  - Tier 1: Ephemeral payload pruning (keep latest 2 screenshots raw, trim aged verbose tool logs)
 *  - Tier 2: Proactive rolling semantic memory compaction (tool-pair-safe split + LLM checkpoint + deterministic fallback)
 *  - Tier 3: Reactive context-overflow recovery on provider HTTP 400 token-limit errors
 */

export const COMPACT_TOKEN_THRESHOLD = 24_000;
export const COMPACT_MESSAGE_THRESHOLD = 24;
export const RECENT_KEEP_TARGET = 10;
export const FORCE_KEEP_TARGET = 4;

const MAX_RAW_IMAGES = 2;
const RECENT_VERBATIM_TOOLS = 4;
const AGED_TOOL_CHAR_LIMIT = 1_600;
const SUMMARY_MAX_CHARS = 5_000;

/** Heuristic token estimator tuned for mixed CJK + ASCII + JSON + vision payloads. */
export function estimateTextTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3000 && code <= 0x30ff) ||
      (code >= 0xff00 && code <= 0xffef)
    ) {
      cjk += 1;
    } else {
      other += 1;
    }
  }
  return Math.ceil(cjk * 1.5 + other * 0.28);
}

export function estimateMessageTokens(m: ChatMessage): number {
  let tokens = 8;
  if (m.role === "user") {
    tokens += estimateTextTokens(m.text);
    if (m.images && m.images.length > 0) {
      tokens += m.images.length * 1_100;
    }
  } else if (m.role === "assistant") {
    tokens += estimateTextTokens(m.text);
    if (m.toolCalls && m.toolCalls.length > 0) {
      tokens += estimateTextTokens(JSON.stringify(m.toolCalls));
    }
  } else if (m.role === "tool") {
    tokens += estimateTextTokens(m.toolName) + estimateTextTokens(m.content);
    if (m.images && m.images.length > 0) {
      tokens += m.images.length * 1_100;
    }
  }
  return tokens;
}

export function estimateMessagesTokens(systemPrompt: string, messages: ChatMessage[]): number {
  let total = estimateTextTokens(systemPrompt) + 64;
  for (const m of messages) {
    total += estimateMessageTokens(m);
  }
  return total;
}

/**
 * Strips heavy raw base64 screenshots from persisted messages so trajectories remain
 * lightweight in local Storage while retaining all textual metadata & tool records.
 */
export function stripImagesForStorage(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) => {
    if (m.role === "user" && m.images && m.images.length > 0) {
      const note = m.text.includes("[截图已归档]") ? m.text : `${m.text}\n[截图已归档]`;
      return { role: "user", text: note };
    }
    if (m.role === "tool" && m.images && m.images.length > 0) {
      return {
        role: "tool",
        toolCallId: m.toolCallId,
        toolName: m.toolName,
        content: m.content,
      };
    }
    return m;
  });
}

function truncateMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.65);
  const tail = Math.max(120, maxChars - head - 48);
  return `${text.slice(0, head)}\n...[省略 ${text.length - head - tail} 字符]...\n${text.slice(-tail)}`;
}

/**
 * Tier 1: Prunes older heavy image blobs (keeping latest 2 raw) and trims aged verbose
 * tool outputs (keeping latest 4 verbatim) without altering message ordering or tool pairs.
 */
export function pruneEphemeralPayloads(messages: ChatMessage[]): ChatMessage[] {
  let imageMsgsSeen = 0;
  let toolMsgsSeen = 0;
  const cloned = [...messages];

  for (let i = cloned.length - 1; i >= 0; i--) {
    const m = cloned[i];
    if (m.role === "user") {
      if (m.images && m.images.length > 0) {
        imageMsgsSeen += 1;
        if (imageMsgsSeen > MAX_RAW_IMAGES) {
          cloned[i] = {
            role: "user",
            text: m.text.includes("[older screenshot omitted]")
              ? m.text
              : `${m.text}\n[older screenshot omitted]`,
          };
        }
      }
    } else if (m.role === "tool") {
      toolMsgsSeen += 1;
      let nextContent = m.content;
      let nextImages = m.images;

      if (m.images && m.images.length > 0) {
        imageMsgsSeen += 1;
        if (imageMsgsSeen > MAX_RAW_IMAGES) {
          nextImages = undefined;
        }
      }

      if (toolMsgsSeen > RECENT_VERBATIM_TOOLS && nextContent.length > AGED_TOOL_CHAR_LIMIT) {
        nextContent = truncateMiddle(nextContent, AGED_TOOL_CHAR_LIMIT);
      }

      if (nextContent !== m.content || nextImages !== m.images) {
        cloned[i] = {
          role: "tool",
          toolCallId: m.toolCallId,
          toolName: m.toolName,
          content: nextContent,
          images: nextImages,
        };
      }
    }
  }

  return cloned;
}

/**
 * Finds the safest split index `k` (`0 < k < messages.length`) so that:
 * - `messages[0..k]` can be folded into the rolling memory summary
 * - `messages[k..]` starts on a valid turn boundary (never on an orphaned `tool` result
 *   and never separating an assistant `toolCalls` message from its `tool` responses).
 * Returns `0` when no safe split exists.
 */
export function findSafeSplitIndex(messages: ChatMessage[], keepTailCount: number): number {
  if (messages.length <= keepTailCount + 2) return 0;

  let candidate = Math.max(2, messages.length - keepTailCount);

  // Move forward past any trailing tool results so we never start the tail on a `tool` message
  while (candidate < messages.length - 1 && messages[candidate].role === "tool") {
    candidate += 1;
  }

  // If moving forward pushed us to the very end, walk backward to find a safe user or plain-assistant boundary
  if (candidate >= messages.length - 1) {
    candidate = Math.max(2, messages.length - keepTailCount);
    while (candidate > 0 && messages[candidate].role === "tool") {
      candidate -= 1;
    }
    // Also do not split right after an assistant message that still has tool responses following it
    if (
      candidate > 0 &&
      candidate < messages.length &&
      messages[candidate - 1].role === "assistant" &&
      (messages[candidate - 1] as Extract<ChatMessage, { role: "assistant" }>).toolCalls?.length
    ) {
      candidate -= 1;
    }
  }

  if (candidate <= 1 || candidate >= messages.length) return 0;
  // Final safety check: tail must not begin with a tool result
  if (messages[candidate].role === "tool") return 0;
  return candidate;
}

function serializeTurnsForSummary(messages: ChatMessage[]): string {
  const lines: string[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      lines.push(`User: ${truncateMiddle(m.text.trim(), 700)}`);
    } else if (m.role === "assistant") {
      const parts: string[] = [];
      if (m.text.trim()) parts.push(truncateMiddle(m.text.trim(), 600));
      if (m.toolCalls && m.toolCalls.length > 0) {
        const calls = m.toolCalls
          .map((tc) => `${tc.name}(${truncateMiddle(JSON.stringify(tc.arguments), 160)})`)
          .join(", ");
        parts.push(`[Calls: ${calls}]`);
      }
      if (parts.length > 0) lines.push(`Assistant: ${parts.join(" ")}`);
    } else if (m.role === "tool") {
      lines.push(`Tool(${m.toolName}): ${truncateMiddle(m.content, 360)}`);
    }
  }
  return lines.join("\n");
}

/** Deterministic local extractive summary fallback (zero API calls, never fails). */
export function buildLocalFallbackSummary(
  existingSummary: string,
  archivedMessages: ChatMessage[],
): string {
  const sections: string[] = [];
  if (existingSummary.trim()) {
    sections.push(truncateMiddle(existingSummary.trim(), 2_200));
  }
  const bulletLines: string[] = [];
  for (const m of archivedMessages) {
    if (m.role === "user") {
      const clean = m.text.replace(/^User request:\s*/i, "").split("\n")[0].trim();
      if (clean) bulletLines.push(`- 用户要求: ${clean.slice(0, 180)}`);
    } else if (m.role === "assistant" && m.text.trim()) {
      bulletLines.push(`- 助手进展: ${m.text.trim().slice(0, 180)}`);
    } else if (m.role === "tool") {
      bulletLines.push(`- 工具 ${m.toolName}: ${m.content.slice(0, 140)}`);
    }
  }
  if (bulletLines.length > 0) {
    sections.push(`新增阶段记录:\n${bulletLines.slice(-18).join("\n")}`);
  }
  return truncateMiddle(sections.join("\n\n"), SUMMARY_MAX_CHARS);
}

export function isContextOverflowError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  return (
    msg.includes("context_length_exceeded") ||
    msg.includes("maximum context length") ||
    msg.includes("prompt is too long") ||
    msg.includes("too many tokens") ||
    msg.includes("exceeds the context") ||
    msg.includes("token limit") ||
    msg.includes("input is too long") ||
    msg.includes("context window") ||
    msg.includes("request too large")
  );
}

export function buildEffectiveSystemPrompt(basePrompt: string, memorySummary: string): string {
  const trimmed = memorySummary.trim();
  if (!trimmed) return basePrompt;
  return [
    basePrompt,
    "---",
    "## Rolling Conversation Memory (Verified Earlier Context)",
    "The following structured memory preserves all key goals, facts, paths, decisions, and completed actions from earlier turns of this Agent session. Treat it as authoritative continuity and never ask the user to repeat information already recorded here:",
    trimmed,
  ].join("\n\n");
}

export interface CompactResult {
  compacted: boolean;
  messages: ChatMessage[];
  memorySummary: string;
  compactedCount: number;
}

/**
 * Tier 2 & 3: Proactively or reactively folds older turns into a structured rolling memory
 * checkpoint so conversations of arbitrary length never overflow and never lose early goals.
 */
export async function compactConversationIfNeeded(params: {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  baseSystemPrompt: string;
  messages: ChatMessage[];
  existingSummary: string;
  compactedCount: number;
  signal?: AbortSignal;
  force?: boolean;
}): Promise<CompactResult> {
  const pruned = pruneEphemeralPayloads(params.messages);
  const sysPrompt = buildEffectiveSystemPrompt(params.baseSystemPrompt, params.existingSummary);
  const estTokens = estimateMessagesTokens(sysPrompt, pruned);

  const shouldCompact =
    Boolean(params.force) ||
    estTokens >= COMPACT_TOKEN_THRESHOLD ||
    pruned.length >= COMPACT_MESSAGE_THRESHOLD;

  if (!shouldCompact) {
    return {
      compacted: false,
      messages: pruned,
      memorySummary: params.existingSummary,
      compactedCount: params.compactedCount,
    };
  }

  const keepTail = params.force ? FORCE_KEEP_TARGET : RECENT_KEEP_TARGET;
  const splitIdx = findSafeSplitIndex(pruned, keepTail);
  if (splitIdx <= 0) {
    return {
      compacted: false,
      messages: pruned,
      memorySummary: params.existingSummary,
      compactedCount: params.compactedCount,
    };
  }

  const toArchive = pruned.slice(0, splitIdx);
  const tail = pruned.slice(splitIdx);
  const transcript = serializeTurnsForSummary(toArchive);

  let nextSummary = "";
  try {
    const compactionPrompt = [
      "You are the rolling memory compactor for Halo (a macOS desktop automation Agent).",
      "Merge the EXISTING MEMORY (if any) and the NEW TURNS TO ARCHIVE into a single concise, high-signal structured checkpoint in Chinese (preserve exact file paths, app names, URLs, commands, error messages, and identifiers verbatim).",
      "Output ONLY these 4 concise sections (no preamble):",
      "1. 用户核心目标与约束",
      "2. 已完成操作与关键事实",
      "3. 当前桌面/任务状态与关键实体（路径、应用、变量）",
      "4. 待办或后续上下文线索",
    ].join("\n");

    const userInput = [
      params.existingSummary.trim()
        ? `### EXISTING MEMORY\n${params.existingSummary.trim()}`
        : "### EXISTING MEMORY\n(None yet)",
      `### NEW TURNS TO ARCHIVE\n${truncateMiddle(transcript, 14_000)}`,
    ].join("\n\n");

    const res = await callModel({
      preset: params.preset,
      creds: params.creds,
      systemPrompt: compactionPrompt,
      messages: [{ role: "user", text: userInput }],
      tools: [],
      signal: params.signal,
    });
    nextSummary = truncateMiddle(res.text.trim(), SUMMARY_MAX_CHARS);
  } catch {
    nextSummary = "";
  }

  if (!nextSummary) {
    nextSummary = buildLocalFallbackSummary(params.existingSummary, toArchive);
  }

  return {
    compacted: true,
    messages: tail,
    memorySummary: nextSummary,
    compactedCount: params.compactedCount + toArchive.length,
  };
}
