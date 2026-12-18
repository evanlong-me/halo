/**
 * Sessionless Continuous Companion Flow for Halo.
 *
 * Instead of forcing users to manually manage ChatGPT-style "New Conversation" threads,
 * Halo operates as a single continuous desktop companion backed by two silent mechanisms:
 *
 *  1. Automatic Task Slicing (`decideTaskRouting`):
 *     Determines in <1ms whether a new voice/quick utterance is a natural continuation of the
 *     immediately preceding task (within a short active window, same app, or explicit follow-up)
 *     or an independent new task trajectory.
 *  2. Ephemeral Working-Memory Echo (`WorkingMemoryEcho`):
 *     When slicing into a clean new task (dropping heavy screenshots & tool transcripts),
 *     carries a tiny ~100-token decaying echo of the last 1–2 recent tasks (10 min TTL) so
 *     cross-task natural references ("把刚才查的那个存进知识库") still work effortlessly,
 *     while unrelated tasks stay 100% crisp and isolated.
 */

export type FlowAgentStatus = "idle" | "running" | "paused" | "error";

export const SAME_APP_CONTINUE_WINDOW_MS = 90_000; // 90s natural continuation in same app
export const EXPLICIT_FOLLOWUP_WINDOW_MS = 180_000; // 3m for explicit anaphora / corrections
export const INDEPENDENT_OPENER_COOLDOWN_MS = 15_000; // 15s grace before standalone openers slice
export const WORKING_MEMORY_ECHO_TTL_MS = 10 * 60 * 1000; // 10m ephemeral working-memory echo
export const MAX_WORKING_MEMORY_ECHOES = 2;
export const HUD_WAKE_HOME_IDLE_MS = 90_000; // return hidden HUD to clean Home after 90s idle

export interface WorkingMemoryEcho {
  sessionId: string;
  prompt: string;
  outcome: string;
  app: string;
  completedAt: number;
}

export interface SoftResetIntent {
  isReset: boolean;
  remainingPrompt: string;
}

export interface TaskRoutingInput {
  prompt: string;
  hasActiveLiveContext: boolean;
  liveContextStatus: FlowAgentStatus;
  lastCompletedAt: number;
  lastCompletedApp: string;
  currentFrontmostApp: string;
  nowMs: number;
  forceNewTask?: boolean;
}

export type TaskRoutingReason =
  | "force_new"
  | "no_active_context"
  | "paused_or_running"
  | "explicit_followup_signal"
  | "idle_timeout"
  | "app_switched"
  | "standalone_opener"
  | "same_app_recent";

export interface TaskRoutingDecision {
  action: "continue" | "new_task";
  reason: TaskRoutingReason;
}

const STANDALONE_RESET_RE =
  /^(?:(?:算了[，,、\s]*)?(?:新对话|开启新对话|开个新对话|开新对话|新建对话|新任务|开启新任务|重新开始|重来吧?|换个话题|换一个话题|清空对话|清空上下文|清除上下文|忘了刚才的|忘记刚才的|忘掉刚才的|别管刚才的|不用管刚才的)|算了(?:吧|算了)?|new\s+(?:chat|conversation|task)|start\s+over|reset(?:\s+context)?|clear\s+context|forget\s+(?:that|what\s+i\s+said)|never\s*mind(?:[,\s]+start\s+over)?)$/i;

const PREFIX_RESET_CN_RE =
  /^(?:(?:算了[，,、\s]*)?(?:新对话|开启新对话|开个新对话|开新对话|新建对话|新任务|开启新任务|换个话题|换一个话题|重新开始|重来|忘了刚才的|忘记刚才的|忘掉刚才的|别管刚才的|不用管刚才的))(?:[，,。:：；;、\s]+|(?=(?:帮我|请|麻烦|给我|查一下|打开|搜一下|看一下|整理)))(.+)$/;

const PREFIX_RESET_EN_RE =
  /^(?:new\s+(?:chat|conversation|task)|start\s+over|reset\s+context|clear\s+context|forget\s+(?:that|what\s+i\s+said))(?:[,.;:\s]+)(.+)$/i;

const EXPLICIT_FOLLOWUP_START_CN_RE =
  /^(?:再|继续|接着|不对|不是|错了|重来一下|改一下|改成|换成|调一下|顺便|还有|另外|以及|然后|那么|那你|那帮我|那把|把刚才|把上面|把这个|把那个|把它|把他|把她|给刚才|发给他|发给她|发过去|存下来|存到|保存下来|记下来|为什么|怎么会|详细说说|展开说说|具体点|说详细|刚才|上面|下面|左边|右边|上一个|下一个|第一个|第二个|第三个|重发|重试|再试|再点|再查|再搜|多说)/;

const EXPLICIT_FOLLOWUP_ANY_CN_RE =
  /(?:刚才那个|刚才的|上面那个|上面的|前面那个|这个结果|那个结果|这段话|这个链接|那个链接|存到知识库|存入知识库|发给他|发给她|把它|把他|把她|顺便再)/;

const EXPLICIT_FOLLOWUP_START_EN_RE =
  /^(?:also\b|and\s+then\b|now\s+|wait[,\s]|no[,\s]|not\s+that\b|try\s+again\b|instead\b|change\s+it\b|save\s+it\b|send\s+it\b|why\b|explain\b|more\s+detail|what\s+about\b|do\s+it\s+again\b|keep\s+going\b|continue\b)/i;

const EXPLICIT_FOLLOWUP_SHORT_EN_RE =
  /\b(?:it|that\s+one|this\s+one|the\s+previous|the\s+last\s+one|the\s+same)\b/i;

const STANDALONE_OPENER_CN_RE =
  /^(?:(?:帮我|请帮我|麻烦帮我|给我|请)\s*)?(?:打开|启动|查一下|查一查|查询|搜索|搜一下|搜一搜|看一下|看看|整理|清理|新建|创建|播放|下载|写一个|写一份|写一篇|总结一下|总结当前|查看当前|问一下|算一下)/;

const STANDALONE_OPENER_EN_RE =
  /^(?:please\s+)?(?:open|launch|search|look\s+up|check|find|create|organize|clean\s+up|play|download|write\s+a|summarize)\b/i;

function stripEdgePunctuation(text: string): string {
  return text.trim().replace(/^[，,。！？!?、\s~～]+|[，,。！？!?、\s~～.]+$/g, "");
}

function normalizeAppName(app: string): string {
  const clean = app.trim().toLowerCase();
  if (!clean || clean === "halo" || clean === "desktop") return "";
  return clean;
}

/**
 * Natural-language escape valve: detects explicit user intent to drop short-term context
 * (either standalone "算了，重来" / "忘了刚才的", or prefix + immediate new command
 * "忘了刚才的，帮我打开微信"). Strictly anchored to avoid false positives inside normal prose.
 */
export function parseSoftResetIntent(raw: string): SoftResetIntent {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { isReset: false, remainingPrompt: "" };
  }

  const normalizedWhole = stripEdgePunctuation(trimmed);
  if (normalizedWhole && STANDALONE_RESET_RE.test(normalizedWhole)) {
    return { isReset: true, remainingPrompt: "" };
  }

  const cnMatch = PREFIX_RESET_CN_RE.exec(trimmed);
  if (cnMatch && cnMatch[1]?.trim()) {
    return { isReset: true, remainingPrompt: cnMatch[1].trim() };
  }

  const enMatch = PREFIX_RESET_EN_RE.exec(trimmed);
  if (enMatch && enMatch[1]?.trim()) {
    return { isReset: true, remainingPrompt: enMatch[1].trim() };
  }

  return { isReset: false, remainingPrompt: trimmed };
}

/**
 * Returns true when the utterance contains an explicit anaphora, correction, or continuation
 * cue referring back to the immediately preceding task.
 */
export function hasExplicitFollowUpSignal(prompt: string): boolean {
  const clean = prompt.trim();
  if (!clean) return false;
  if (EXPLICIT_FOLLOWUP_START_CN_RE.test(clean)) return true;
  if (clean.length <= 80 && EXPLICIT_FOLLOWUP_ANY_CN_RE.test(clean)) return true;
  if (EXPLICIT_FOLLOWUP_START_EN_RE.test(clean)) return true;
  if (clean.length <= 55 && EXPLICIT_FOLLOWUP_SHORT_EN_RE.test(clean)) return true;
  return false;
}

export function hasStandaloneTaskOpener(prompt: string): boolean {
  const clean = prompt.trim();
  if (!clean) return false;
  return STANDALONE_OPENER_CN_RE.test(clean) || STANDALONE_OPENER_EN_RE.test(clean);
}

/**
 * Zero-latency automatic task slicer: decides whether an incoming utterance continues the
 * active task context or seamlessly starts a fresh isolated task trajectory.
 */
export function decideTaskRouting(input: TaskRoutingInput): TaskRoutingDecision {
  if (input.forceNewTask) {
    return { action: "new_task", reason: "force_new" };
  }
  if (!input.hasActiveLiveContext) {
    return { action: "new_task", reason: "no_active_context" };
  }
  if (input.liveContextStatus === "running" || input.liveContextStatus === "paused") {
    return { action: "continue", reason: "paused_or_running" };
  }

  const elapsedMs =
    input.lastCompletedAt > 0
      ? Math.max(0, input.nowMs - input.lastCompletedAt)
      : Number.POSITIVE_INFINITY;

  const isExplicitFollowUp = hasExplicitFollowUpSignal(input.prompt);
  if (isExplicitFollowUp && elapsedMs <= EXPLICIT_FOLLOWUP_WINDOW_MS) {
    return { action: "continue", reason: "explicit_followup_signal" };
  }

  if (elapsedMs > SAME_APP_CONTINUE_WINDOW_MS) {
    return { action: "new_task", reason: "idle_timeout" };
  }

  const prevApp = normalizeAppName(input.lastCompletedApp);
  const currApp = normalizeAppName(input.currentFrontmostApp);
  if (prevApp && currApp && prevApp !== currApp) {
    return { action: "new_task", reason: "app_switched" };
  }

  if (elapsedMs >= INDEPENDENT_OPENER_COOLDOWN_MS && hasStandaloneTaskOpener(input.prompt)) {
    return { action: "new_task", reason: "standalone_opener" };
  }

  return { action: "continue", reason: "same_app_recent" };
}

function compactSingleLine(text: string, maxChars: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1)}…`;
}

function formatEchoAge(ageMs: number): string {
  const sec = Math.max(0, Math.floor(ageMs / 1000));
  if (sec < 45) return "刚刚";
  const min = Math.max(1, Math.round(sec / 60));
  return `${min}分钟前`;
}

/**
 * Updates the bounded ephemeral working-memory echo ring buffer (deduped by sessionId).
 */
export function upsertWorkingMemoryEcho(
  list: readonly WorkingMemoryEcho[],
  entry: WorkingMemoryEcho,
  nowMs = entry.completedAt,
): WorkingMemoryEcho[] {
  const prompt = compactSingleLine(entry.prompt, 110);
  const outcome = compactSingleLine(entry.outcome, 160);
  if (!prompt && !outcome) return [...list];

  const normalized: WorkingMemoryEcho = {
    sessionId: entry.sessionId,
    prompt,
    outcome,
    app: entry.app.trim().slice(0, 48),
    completedAt: entry.completedAt,
  };

  const active = list.filter(
    (item) =>
      item.sessionId !== normalized.sessionId &&
      nowMs - item.completedAt <= WORKING_MEMORY_ECHO_TTL_MS,
  );
  return [normalized, ...active].slice(0, MAX_WORKING_MEMORY_ECHOES);
}

/**
 * Builds a lightweight (~80–150 token) ephemeral working-memory section injected into fresh
 * tasks and live voice calls so recent cross-task references still resolve naturally without
 * dragging heavy screenshots or old tool histories forward.
 */
export function buildWorkingMemoryEchoSection(
  echoes: readonly WorkingMemoryEcho[],
  nowMs = Date.now(),
  excludeSessionId?: string | null,
): string {
  const valid = echoes
    .filter(
      (e) =>
        (!excludeSessionId || e.sessionId !== excludeSessionId) &&
        nowMs - e.completedAt <= WORKING_MEMORY_ECHO_TTL_MS &&
        (Boolean(e.prompt) || Boolean(e.outcome)),
    )
    .slice(0, MAX_WORKING_MEMORY_ECHOES);

  if (valid.length === 0) return "";

  const lines = valid.map((e) => {
    const age = formatEchoAge(nowMs - e.completedAt);
    const appPart = normalizeAppName(e.app) ? ` · ${e.app.trim()}` : "";
    const parts: string[] = [];
    if (e.prompt) parts.push(`需求: ${e.prompt}`);
    if (e.outcome) parts.push(`结果: ${e.outcome}`);
    return `- [${age}${appPart}] ${parts.join(" → ")}`;
  });

  return [
    "## Recent Short-Term Working Context (Ephemeral — Last Few Minutes)",
    "Brief summary of what you just handled moments ago. Refer to it ONLY if the user's current request clearly builds on or references it (e.g. '刚才那个', '存下来', '发给他', 'it/that'). If the current request is an unrelated new task, ignore this completely and do not mention it:",
    ...lines,
  ].join("\n");
}

/**
 * Decides whether waking a hidden Halo HUD should gently return to the clean Home screen
 * instead of staying parked on a stale finished task detail card.
 */
export function shouldReturnHomeOnWake(input: {
  activeTab: string;
  displayedAgentId: string | null;
  liveContextSessionId: string | null;
  agentStatus: FlowAgentStatus;
  realtimeLiveActive: boolean;
  realtimeLiveConnecting: boolean;
  lastCompletedAt: number;
  nowMs: number;
}): boolean {
  if (input.activeTab !== "main") return false;
  if (!input.displayedAgentId) return false;
  if (input.agentStatus !== "idle") return false;
  if (input.realtimeLiveActive || input.realtimeLiveConnecting) return false;
  if (input.displayedAgentId !== input.liveContextSessionId) return true;
  if (input.lastCompletedAt <= 0) return true;
  return input.nowMs - input.lastCompletedAt > HUD_WAKE_HOME_IDLE_MS;
}

export const SUBSTANTIVE_ACTION_TOOLS = new Set([
  "run_shell",
  "web_fetch",
  "kb_save",
  "update_plan",
  "open_path",
]);

export function isSubstantiveActionTool(toolName: string): boolean {
  return SUBSTANTIVE_ACTION_TOOLS.has(toolName) || toolName.startsWith("mcp__");
}

export interface TaskPersistenceInput {
  recordedStepCount: number;
  usedSubstantiveTool: boolean;
  usedWebSearch: boolean;
  planStepCount: number;
  turnCount: number;
  outcomeText: string;
}

/**
 * Classifies whether a task produced a substantive desktop workflow, tool action, or deep
 * deliverable worth persisting into the Action Trajectory library (as opposed to an ephemeral
 * quick Q&A that belongs solely in WorkingMemoryEcho + Long-Term Memory).
 */
export function shouldPersistTaskAsAction(input: TaskPersistenceInput): boolean {
  if (input.recordedStepCount > 0) return true;
  if (input.usedSubstantiveTool) return true;
  if (input.planStepCount >= 2) return true;

  const cleanOutcome = input.outcomeText.trim();
  if (cleanOutcome.length >= 180) return true;
  if (
    cleanOutcome.length >= 70 &&
    (/```/.test(cleanOutcome) || /(^|\n)\s*(?:[-*•]|\d+\.)\s+/.test(cleanOutcome))
  ) {
    return true;
  }
  if (input.usedWebSearch && cleanOutcome.length >= 70) return true;
  if (input.turnCount >= 3 && cleanOutcome.length >= 70) return true;
  return false;
}

/**
 * Picks the top reusable desktop workflows (`stepCount > 0`) for the Home "常用流程" strip,
 * prioritizing workflows the user has actually replayed while breaking ties by recency.
 */
export function selectHomeReusableWorkflows<
  T extends { stepCount: number; replayCount?: number; updatedAt: number },
>(sessions: readonly T[], limit: number): T[] {
  if (limit <= 0) return [];
  return sessions
    .filter((s) => s.stepCount > 0)
    .sort((a, b) => {
      const aReplayed = (a.replayCount ?? 0) > 0 ? 1 : 0;
      const bReplayed = (b.replayCount ?? 0) > 0 ? 1 : 0;
      if (aReplayed !== bReplayed) return bReplayed - aReplayed;
      if ((a.replayCount ?? 0) !== (b.replayCount ?? 0)) {
        return (b.replayCount ?? 0) - (a.replayCount ?? 0);
      }
      return b.updatedAt - a.updatedAt;
    })
    .slice(0, limit);
}

