import { callModel, type ChatMessage, type TokenUsage } from "../llm/client";
import type { ProviderCredentials, ProviderPreset } from "../llm/providers";

/**
 * Production-grade multi-tier rolling context manager (ChatGPT / Cursor style):
 *  - Tier 0: Protocol history sanitization (eliminates dangling tool_calls / orphan tool results)
 *  - Tier 1: Ephemeral payload pruning (keep latest 2 screenshots raw, bound verbose tool logs)
 *  - Tier 2: Proactive rolling semantic memory compaction (tool-pair-safe split + user-role anchor + LLM checkpoint + deterministic fallback)
 *  - Tier 3: Reactive context-overflow recovery on provider HTTP 400 token-limit errors
 */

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
const FORCE_MAX_RAW_IMAGES = 1;
const RECENT_VERBATIM_TOOLS = 4;
const RECENT_TOOL_CHAR_CAP = 12_000;
const AGED_TOOL_CHAR_LIMIT = 1_600;
const FORCE_RECENT_TOOL_CHAR_CAP = 3_000;
const FORCE_AGED_TOOL_CHAR_LIMIT = 700;
const SUMMARY_MAX_CHARS = 5_600;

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

function truncateMiddle(text: string, maxChars: number): string {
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

  // Hysteresis check: only trim images when aggressive OR when accumulated image count crosses
  // `IMAGE_PRUNE_HIGH_WATER`. This avoids mutating earlier turns on every single step.
  let totalImageMsgs = 0;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== "assistant" && m.images && m.images.length > 0) {
      totalImageMsgs += 1;
    }
  }
  const shouldPruneImages = aggressive || totalImageMsgs >= IMAGE_PRUNE_HIGH_WATER;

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

      const charCap = toolMsgsSeen > recentToolsLimit ? agedCharCap : recentCharCap;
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

/**
 * Deterministic structured local extractive checkpoint (zero API calls, 0ms latency, never fails).
 * Preserves user directives, key URLs/file paths/errors, active plan progress, and recent milestones
 * across arbitrary numbers of rolling compactions in unlimited-length tasks.
 */
export function buildLocalFallbackSummary(
  existingSummary: string,
  archivedMessages: ChatMessage[],
  opts?: { originalGoal?: string; plan?: TaskPlanStep[] },
): string {
  const sections: string[] = [];
  const goal = opts?.originalGoal?.trim();
  if (goal && !existingSummary.includes(goal.slice(0, 60))) {
    sections.push(`核心目标: ${goal.slice(0, 320)}`);
  }
  if (existingSummary.trim()) {
    sections.push(truncateMiddle(existingSummary.trim(), 2_400));
  }

  const userDirectives: string[] = [];
  const keyEntities = new Set<string>();
  const actionTrail: string[] = [];

  const extractEntities = (raw: string) => {
    const urlMatches = raw.match(/https?:\/\/[^\s"'<>)\]]{6,140}/g);
    if (urlMatches) {
      for (const u of urlMatches.slice(0, 4)) keyEntities.add(u);
    }
    const pathMatches = raw.match(/(?:~\/|\/Users\/|\/Applications\/|\/tmp\/)[^\s"'<>)\]]{3,100}/g);
    if (pathMatches) {
      for (const p of pathMatches.slice(0, 4)) keyEntities.add(p);
    }
  };

  for (const m of archivedMessages) {
    if (m.role === "user") {
      const firstLine = m.text
        .replace(/^(?:User request|User says \(voice\)):\s*/i, "")
        .split("\n")[0]
        .trim();
      if (firstLine && !firstLine.startsWith("[长任务上下文续接]")) {
        userDirectives.push(`- ${firstLine.slice(0, 200)}`);
        extractEntities(m.text);
      }
    } else if (m.role === "assistant") {
      if (m.text.trim()) {
        actionTrail.push(`- 助手: ${m.text.trim().replace(/\s+/g, " ").slice(0, 160)}`);
      }
      if (m.toolCalls && m.toolCalls.length > 0) {
        const names = m.toolCalls.map((tc) => tc.name).join(", ");
        actionTrail.push(`- 动作: ${names}`);
      }
    } else if (m.role === "tool") {
      extractEntities(m.content);
      const compactContent = m.content
        .replace(/\[Live screen frame:[^\]]*\]/g, "")
        .replace(/\s+/g, " ")
        .trim();
      if (compactContent) {
        actionTrail.push(`- ${m.toolName}: ${compactContent.slice(0, 150)}`);
      }
    }
  }

  if (userDirectives.length > 0) {
    sections.push(`阶段用户指令:\n${userDirectives.slice(-6).join("\n")}`);
  }
  if (keyEntities.size > 0) {
    sections.push(`关键路径与链接:\n${Array.from(keyEntities).slice(-10).map((e) => `- ${e}`).join("\n")}`);
  }
  if (opts?.plan && opts.plan.length > 0) {
    sections.push(`计划进度快照:\n${formatTaskPlanMarkdown(opts.plan)}`);
  }
  if (actionTrail.length > 0) {
    sections.push(`新增阶段记录:\n${actionTrail.slice(-18).join("\n")}`);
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

export function formatTaskPlanMarkdown(plan: TaskPlanStep[]): string {
  if (plan.length === 0) return "";
  return plan
    .map((step, i) => {
      const mark =
        step.status === "done"
          ? "[x]"
          : step.status === "in_progress"
            ? "[>]"
            : step.status === "skipped"
              ? "[-]"
              : "[ ]";
      return `${i + 1}. ${mark} ${step.title}`;
    })
    .join("\n");
}

export interface SplitSystemPrompt {
  staticPrefix: string;
  dynamicTail: string;
}

/**
 * Separates the immutable system prompt prefix (rules, identity, skills catalog, stable profile)
 * from per-turn dynamic state (active goal, plan progress, rolling memory, board summary,
 * task echoes) so OpenAI/Gemini implicit prefix caches and Anthropic explicit `cache_control`
 * breakpoints achieve maximum KV-cache reuse across multi-step desktop runs.
 */
export function buildSplitSystemPrompt(
  basePrompt: string,
  memorySummary: string,
  opts?: {
    originalGoal?: string;
    plan?: TaskPlanStep[];
    extraDynamicSections?: string[];
  },
): SplitSystemPrompt {
  const dynamicSections: string[] = [];

  const goal = opts?.originalGoal?.trim() ?? "";
  if (goal) {
    dynamicSections.push(
      [
        "## Original User Request (Authoritative Goal — Do Not Forget Any Sub-Requirement)",
        goal,
      ].join("\n"),
    );
  }

  const plan = opts?.plan ?? [];
  if (plan.length > 0) {
    dynamicSections.push(
      [
        "## Active Task Plan Progress",
        formatTaskPlanMarkdown(plan),
        "Continue from the current `[>]` / `[ ]` step and update progress via `update_plan` until every required step is `[x]` done.",
      ].join("\n"),
    );
  }

  const trimmed = memorySummary.trim();
  if (trimmed) {
    dynamicSections.push(
      [
        "---",
        "## Rolling Conversation Memory (Verified Earlier Context)",
        "The following structured memory preserves all key goals, facts, paths, decisions, and completed actions from earlier turns of this Agent session. Treat it as authoritative continuity and never ask the user to repeat information already recorded here:",
        trimmed,
      ].join("\n\n"),
    );
  }

  if (opts?.extraDynamicSections) {
    for (const s of opts.extraDynamicSections) {
      const clean = s.trim();
      if (clean) dynamicSections.push(clean);
    }
  }

  return {
    staticPrefix: basePrompt,
    dynamicTail: dynamicSections.join("\n\n"),
  };
}

export function buildEffectiveSystemPrompt(
  basePrompt: string,
  memorySummary: string,
  opts?: {
    originalGoal?: string;
    plan?: TaskPlanStep[];
    extraDynamicSections?: string[];
  },
): string {
  const split = buildSplitSystemPrompt(basePrompt, memorySummary, opts);
  return split.dynamicTail ? `${split.staticPrefix}\n\n${split.dynamicTail}` : split.staticPrefix;
}

export interface CompactResult {
  compacted: boolean;
  messages: ChatMessage[];
  memorySummary: string;
  compactedCount: number;
  archivedTranscript?: string;
  usage?: TokenUsage;
}

/**
 * Non-blocking LLM semantic refinement for a rolling memory checkpoint.
 * Used in real-time voice mode so the foreground loop continues with 0ms delay via deterministic
 * local compaction while the background model quietly upgrades the checkpoint quality.
 */
export async function refineCompactedSummaryAsync(params: {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  originalGoal?: string;
  existingSummary: string;
  archivedTranscript: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{ summary: string; usage?: TokenUsage } | null> {
  const compactionPrompt = [
    "You are the rolling memory compactor for Halo (a macOS desktop automation Agent).",
    "Merge the ORIGINAL GOAL, EXISTING MEMORY (if any), and NEW TURNS TO ARCHIVE into a single concise, high-signal structured checkpoint in Chinese (preserve exact file paths, app names, URLs, numbers, commands, error messages, and identifiers verbatim).",
    "Output ONLY these 4 concise sections (no preamble):",
    "1. 用户核心目标与约束（务必保留全部子要求与中途修改）",
    "2. 已完成操作与关键事实",
    "3. 当前桌面/任务状态与关键实体（路径、应用、变量、数据）",
    "4. 尚未完成的子目标与下一步线索",
  ].join("\n");

  const userInput = [
    params.originalGoal?.trim() ? `### ORIGINAL GOAL\n${params.originalGoal.trim()}` : "",
    params.existingSummary.trim()
      ? `### EXISTING MEMORY\n${params.existingSummary.trim()}`
      : "### EXISTING MEMORY\n(None yet)",
    `### NEW TURNS TO ARCHIVE\n${truncateMiddle(params.archivedTranscript, 14_000)}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  let compactTimeout: ReturnType<typeof setTimeout> | null = null;
  let compactCtrl: AbortController | null = null;
  let onParentAbort: (() => void) | null = null;
  try {
    let effectiveSignal = params.signal;
    const timeoutMs = params.timeoutMs ?? 12_000;
    if (timeoutMs > 0) {
      compactCtrl = new AbortController();
      if (params.signal?.aborted) {
        compactCtrl.abort(params.signal.reason);
      } else if (params.signal) {
        onParentAbort = () => compactCtrl?.abort(params.signal?.reason);
        params.signal.addEventListener("abort", onParentAbort, { once: true });
      }
      compactTimeout = setTimeout(() => compactCtrl?.abort("compaction_timeout"), timeoutMs);
      effectiveSignal = compactCtrl.signal;
    }

    const res = await callModel({
      preset: params.preset,
      creds: params.creds,
      systemPrompt: compactionPrompt,
      messages: [{ role: "user", text: userInput }],
      tools: [],
      thinkingLevelOverride: "minimal",
      signal: effectiveSignal,
    });
    const clean = truncateMiddle(res.text.trim(), SUMMARY_MAX_CHARS);
    return clean ? { summary: clean, usage: res.usage } : null;
  } catch {
    return null;
  } finally {
    if (compactTimeout) clearTimeout(compactTimeout);
    if (onParentAbort) params.signal?.removeEventListener("abort", onParentAbort);
  }
}

/**
 * Tier 2 & 3: Proactively or reactively folds older turns into a structured rolling memory
 * checkpoint so conversations of arbitrary length never overflow, never lose early goals,
 * and always maintain valid protocol boundaries across OpenAI, Anthropic, and Gemini.
 */
export async function compactConversationIfNeeded(params: {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  baseSystemPrompt: string;
  messages: ChatMessage[];
  existingSummary: string;
  compactedCount: number;
  originalGoal?: string;
  plan?: TaskPlanStep[];
  signal?: AbortSignal;
  force?: boolean;
  /** Optional timeout cap for LLM compaction call (falls back cleanly to deterministic summary). */
  compactionTimeoutMs?: number;
  /** When true (used in real-time voice mode), performs instant 0ms local extractive compaction instead of blocking 4-7s on an extra LLM round-trip. */
  preferLocalSummary?: boolean;
}): Promise<CompactResult> {
  const sanitized = sanitizeMessageHistory(params.messages);
  const pruned = pruneEphemeralPayloads(sanitized, { aggressive: Boolean(params.force) });
  const sysPrompt = buildEffectiveSystemPrompt(params.baseSystemPrompt, params.existingSummary, {
    originalGoal: params.originalGoal,
    plan: params.plan,
  });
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
  let compactUsage: TokenUsage | undefined;
  let compactTimeout: ReturnType<typeof setTimeout> | null = null;
  let compactCtrl: AbortController | null = null;
  let onParentAbort: (() => void) | null = null;
  if (!params.preferLocalSummary) {
    try {
      const compactionPrompt = [
        "You are the rolling memory compactor for Halo (a macOS desktop automation Agent).",
        "Merge the ORIGINAL GOAL, EXISTING MEMORY (if any), and NEW TURNS TO ARCHIVE into a single concise, high-signal structured checkpoint in Chinese (preserve exact file paths, app names, URLs, numbers, commands, error messages, and identifiers verbatim).",
        "Output ONLY these 4 concise sections (no preamble):",
        "1. 用户核心目标与约束（务必保留一句话里的全部子要求）",
        "2. 已完成操作与关键事实",
        "3. 当前桌面/任务状态与关键实体（路径、应用、变量、数据）",
        "4. 尚未完成的子目标与下一步线索",
      ].join("\n");

      const userInput = [
        params.originalGoal?.trim()
          ? `### ORIGINAL GOAL\n${params.originalGoal.trim()}`
          : "",
        params.existingSummary.trim()
          ? `### EXISTING MEMORY\n${params.existingSummary.trim()}`
          : "### EXISTING MEMORY\n(None yet)",
        `### NEW TURNS TO ARCHIVE\n${truncateMiddle(transcript, 14_000)}`,
      ]
        .filter(Boolean)
        .join("\n\n");

      let effectiveSignal = params.signal;
      if (params.compactionTimeoutMs && params.compactionTimeoutMs > 0) {
        compactCtrl = new AbortController();
        if (params.signal?.aborted) {
          compactCtrl.abort(params.signal.reason);
        } else if (params.signal) {
          onParentAbort = () => compactCtrl?.abort(params.signal?.reason);
          params.signal.addEventListener("abort", onParentAbort, { once: true });
        }
        compactTimeout = setTimeout(() => compactCtrl?.abort("compaction_timeout"), params.compactionTimeoutMs);
        effectiveSignal = compactCtrl.signal;
      }

      const res = await callModel({
        preset: params.preset,
        creds: params.creds,
        systemPrompt: compactionPrompt,
        messages: [{ role: "user", text: userInput }],
        tools: [],
        thinkingLevelOverride: "minimal",
        signal: effectiveSignal,
      });
      nextSummary = truncateMiddle(res.text.trim(), SUMMARY_MAX_CHARS);
      compactUsage = res.usage;
    } catch {
      nextSummary = "";
    } finally {
      if (compactTimeout) clearTimeout(compactTimeout);
      if (onParentAbort) params.signal?.removeEventListener("abort", onParentAbort);
    }
  }

  if (!nextSummary) {
    nextSummary = buildLocalFallbackSummary(params.existingSummary, toArchive, {
      originalGoal: params.originalGoal,
      plan: params.plan,
    });
  }

  // Ensure the post-compaction tail ALWAYS begins with a `user` turn so Anthropic and Gemini
  // never reject the conversation with "first message must be user".
  const normalizedTail: ChatMessage[] =
    tail.length > 0 && tail[0].role !== "user"
      ? [
          {
            role: "user",
            text: "[长任务上下文续接] 前序对话与操作已完整归档至系统提示词的 Rolling Conversation Memory 中。请结合下方最新进展继续完成所有未完成的子目标，不要重复已完成的动作。",
          },
          ...tail,
        ]
      : tail;

  return {
    compacted: true,
    messages: normalizedTail,
    memorySummary: nextSummary,
    compactedCount: params.compactedCount + toArchive.length,
    archivedTranscript: transcript,
    usage: compactUsage,
  };
}
