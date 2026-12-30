import type { ChatMessage } from "../../../llm/protocol";



export type PlanStepStatus = "pending" | "in_progress" | "done" | "skipped";

export interface TaskPlanStep {
  title: string;
  status: PlanStepStatus;
}

export const COMPACT_TOKEN_THRESHOLD = 42_000;
export const COMPACT_MESSAGE_THRESHOLD = 36;
export const RECENT_KEEP_TARGET = 12;
export const FORCE_KEEP_TARGET = 4;

const MAX_RAW_IMAGES = 3;
/** Hysteresis high-water mark so KV prompt cache stays immutable across 10+ consecutive turns between trims. */
export const IMAGE_PRUNE_HIGH_WATER = 12;
/** Hysteresis thresholds for aged tool-output truncation so earlier steps stay byte-identical between trims. */
export const TOOL_PRUNE_HIGH_WATER = 12;
export const TOOL_TEXT_CHARS_HIGH_WATER = 48_000;
const FORCE_MAX_RAW_IMAGES = 1;
const RECENT_VERBATIM_TOOLS = 4;
const RECENT_TOOL_CHAR_CAP = 12_000;
const AGED_TOOL_CHAR_LIMIT = 1_600;
const FORCE_RECENT_TOOL_CHAR_CAP = 3_000;
const FORCE_AGED_TOOL_CHAR_LIMIT = 700;
export const SUMMARY_MAX_CHARS = 5_600;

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
 * Repairs conversation history so every assistant `toolCalls` batch is immediately followed by
 * matching `role: "tool"` responses for ALL toolCallIds, and no orphaned `tool` messages exist.
 * Essential after human-takeover pauses, mid-batch aborts, or follow-up continuations.
 */
export function sanitizeMessageHistory(messages: ChatMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  let i = 0;

  while (i < messages.length) {
    const m = messages[i];
    if (m.role === "tool") {
      // Orphaned tool result with no preceding assistant toolCalls -> drop safely
      i += 1;
      continue;
    }

    if (m.role === "assistant") {
      if (m.toolCalls && m.toolCalls.length > 0) {
        out.push(m);
        const expected = m.toolCalls;
        const expectedIds = new Set(expected.map((tc) => tc.id));
        const collected = new Map<string, Extract<ChatMessage, { role: "tool" }>>();

        let j = i + 1;
        while (j < messages.length && messages[j].role === "tool") {
          const tm = messages[j] as Extract<ChatMessage, { role: "tool" }>;
          if (expectedIds.has(tm.toolCallId) && !collected.has(tm.toolCallId)) {
            collected.set(tm.toolCallId, tm);
          }
          j += 1;
        }

        // Emit matching tool responses in the exact order of toolCalls, synthesizing any missing ones
        for (const tc of expected) {
          const existing = collected.get(tc.id);
          if (existing) {
            out.push(existing);
          } else {
            out.push({
              role: "tool",
              toolCallId: tc.id,
              toolName: tc.name,
              content: JSON.stringify({
                interrupted: true,
                note: "This tool call was interrupted or paused before execution.",
              }),
            });
          }
        }
        i = j;
        continue;
      }
      // Drop empty assistant messages with neither text nor toolCalls (prevents HTTP 400 after aborts)
      if (!m.text.trim()) {
        i += 1;
        continue;
      }
    }

    out.push(m);
    i += 1;
  }

  return out;
}

export function truncateMiddle(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const head = Math.floor(maxChars * 0.65);
  const tail = Math.max(120, maxChars - head - 48);
  return `${text.slice(0, head)}\n...[省略 ${text.length - head - tail} 字符]...\n${text.slice(-tail)}`;
}

/**
 * Tier 1: Prunes older heavy image blobs and oversized tool outputs with hysteresis so the
 * prompt prefix stays byte-identical across consecutive turns (preserving provider KV-cache
 * hit rates during long multi-step tasks) while still preventing unbounded payload growth.
 */
export function pruneEphemeralPayloads(
  messages: ChatMessage[],
  opts?: { aggressive?: boolean },
): ChatMessage[] {
  const aggressive = Boolean(opts?.aggressive);
  const maxImages = aggressive ? FORCE_MAX_RAW_IMAGES : MAX_RAW_IMAGES;
  const recentToolsLimit = aggressive ? 2 : RECENT_VERBATIM_TOOLS;
  const recentCharCap = aggressive ? FORCE_RECENT_TOOL_CHAR_CAP : RECENT_TOOL_CHAR_CAP;
  const agedCharCap = aggressive ? FORCE_AGED_TOOL_CHAR_LIMIT : AGED_TOOL_CHAR_LIMIT;

  // Hysteresis checks: only batch-trim older images or aged tool text once accumulated volume
  // crosses high-water marks (or when `aggressive` is set). This keeps the message prefix 100%
  // byte-identical across consecutive multi-step operations so provider KV caches stay hot.
  let totalImageMsgs = 0;
  let totalToolMsgs = 0;
  let totalToolChars = 0;
  let oversizedAgedTools = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "assistant" && m.images && m.images.length > 0) {
      totalImageMsgs += 1;
    }
    if (m.role === "tool") {
      totalToolMsgs += 1;
      totalToolChars += m.content.length;
      if (totalToolMsgs > recentToolsLimit && m.content.length > agedCharCap) {
        oversizedAgedTools += 1;
      }
    }
  }
  const shouldPruneImages = aggressive || totalImageMsgs >= IMAGE_PRUNE_HIGH_WATER;
  const shouldPruneAgedTools =
    aggressive ||
    oversizedAgedTools >= 6 ||
    totalToolChars >= TOOL_TEXT_CHARS_HIGH_WATER;

  let imageMsgsSeen = 0;
  let toolMsgsSeen = 0;
  const cloned = [...messages];

  for (let i = cloned.length - 1; i >= 0; i--) {
    const m = cloned[i];
    if (m.role === "user") {
      if (m.images && m.images.length > 0) {
        imageMsgsSeen += 1;
        if (shouldPruneImages && imageMsgsSeen > maxImages) {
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
        if (shouldPruneImages && imageMsgsSeen > maxImages) {
          nextImages = undefined;
        }
      }

      const charCap =
        toolMsgsSeen > recentToolsLimit && shouldPruneAgedTools
          ? agedCharCap
          : recentCharCap;
      if (nextContent.length > charCap) {
        nextContent = truncateMiddle(nextContent, charCap);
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
  if (messages.length <= Math.max(2, keepTailCount)) return 0;

  const safeIndices: number[] = [];
  for (let k = 1; k < messages.length; k++) {
    if (messages[k].role === "tool") continue;
    const prev = messages[k - 1];
    if (prev.role === "assistant" && (prev.toolCalls?.length ?? 0) > 0) {
      continue;
    }
    safeIndices.push(k);
  }

  if (safeIndices.length === 0) return 0;

  const target = Math.max(1, messages.length - keepTailCount);
  // Prefer a safe index closest to target; on ties, archive slightly more to save tokens
  let best = safeIndices[0];
  let bestDist = Math.abs(best - target);
  for (const idx of safeIndices) {
    const dist = Math.abs(idx - target);
    if (dist < bestDist || (dist === bestDist && idx > best)) {
      best = idx;
      bestDist = dist;
    }
  }

  return best;
}
