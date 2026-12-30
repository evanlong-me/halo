import { callModel, type ChatMessage, type TokenUsage } from "../../../llm/protocol";
import { getBackgroundProvider, hasCredentialsAuth, isProviderUsingOAuth, type ProviderCredentials, type ProviderPreset } from "../../../llm/providers";
import { sanitizeMessageHistory, SUMMARY_MAX_CHARS, truncateMiddle, COMPACT_MESSAGE_THRESHOLD, COMPACT_TOKEN_THRESHOLD, estimateMessagesTokens, findSafeSplitIndex, FORCE_KEEP_TARGET, pruneEphemeralPayloads, RECENT_KEEP_TARGET, type TaskPlanStep } from "./history";
import { buildEffectiveSystemPrompt, formatTaskPlanMarkdown } from "./prompt";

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

  // Anchor the rolling memory checkpoint directly inside `messages[0]` so post-compaction steps
  // stay 100% pure append-only with zero moving `systemPromptDynamic` tail (preserving KV cache).
  const checkpointText = nextSummary.trim()
    ? `[长任务上下文续接 — Rolling Conversation Memory]\n${nextSummary.trim()}\n\n请结合上方已归档的前序上下文与下方最新进展继续完成所有未完成的子目标，不要重复已完成的动作。`
    : "[长任务上下文续接] 前序对话与操作已归档。请结合下方最新进展继续完成所有未完成的子目标，不要重复已完成的动作。";
  const normalizedTail: ChatMessage[] =
    tail.length > 0 && tail[0].role === "user"
      ? [
          {
            role: "user",
            text: `${checkpointText}\n\n${tail[0].text}`,
            ...(tail[0].images ? { images: tail[0].images } : {}),
          },
          ...tail.slice(1),
        ]
      : [{ role: "user", text: checkpointText }, ...tail];

  return {
    compacted: true,
    messages: normalizedTail,
    memorySummary: nextSummary,
    compactedCount: params.compactedCount + toArchive.length,
    archivedTranscript: transcript,
    usage: compactUsage,
  };
}
