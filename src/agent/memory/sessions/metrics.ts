import { computed } from "nsh";
import { L } from "../../../i18n";
import { isLocalModelEndpoint } from "../../../llm/providers";
import type { TokenUsage } from "../../../llm/protocol";
import { updateAgent } from "./store";
import { agents, findAgentById, getCloudSessionTokenUsage } from "./store";
import type { AgentSession, RecordedStep, SessionTokenUsage } from "./types";

export function resetSessionTokenUsage(id: string): void {
  updateAgent(id, (s) => ({
    ...s,
    tokenUsage: undefined,
    lastDurationMs: undefined,
  }));
}

export interface RecordTokenUsageOptions {
  /** Explicitly mark whether this call targeted a local model. */
  isLocal?: boolean;
  /** Provider endpoint metadata for local-host detection when `usage.local` was not pre-tagged. */
  baseUrl?: string | null;
  defaultBaseUrl?: string | null;
  providerId?: string | null;
  /** True for post-task background calls so they never overwrite the primary cloud model badge. */
  isBackground?: boolean;
  /** True for cloud Decision Model calls so they accumulate into totalTokens AND decisionTokens. */
  isDecision?: boolean;
}

export function recordSessionTokenUsage(
  id: string | null | undefined,
  usage: TokenUsage | undefined,
  model?: string,
  opts?: RecordTokenUsageOptions,
): void {
  if (!id || !usage) return;
  if (
    usage.local === true ||
    opts?.isLocal === true ||
    isLocalModelEndpoint({
      baseUrl: opts?.baseUrl,
      defaultBaseUrl: opts?.defaultBaseUrl,
      providerId: opts?.providerId,
      model,
    })
  ) {
    return;
  }
  const safeInput = Math.max(0, Math.round(usage.inputTokens || 0));
  const safeOutput = Math.max(0, Math.round(usage.outputTokens || 0));
  const safeTotal = Math.max(Math.max(0, Math.round(usage.totalTokens || 0)), safeInput + safeOutput);
  if (safeTotal <= 0) return;
  const safeCached = Math.min(safeInput, Math.max(0, Math.round(usage.cachedTokens ?? 0)));
  const cleanModel = model?.trim() || undefined;
  updateAgent(id, (s) => {
    const prev = getCloudSessionTokenUsage(s.tokenUsage);
    const prevCalls = prev?.calls ?? 0;
    const nextInput = (prev?.inputTokens ?? 0) + safeInput;
    const nextOutput = (prev?.outputTokens ?? 0) + safeOutput;
    const nextTotal = Math.max((prev?.totalTokens ?? 0) + safeTotal, nextInput + nextOutput);
    const nextCached = Math.min(nextInput, (prev?.cachedTokens ?? 0) + safeCached);
    const nextModel =
      opts?.isBackground || opts?.isDecision
        ? prev?.model || cleanModel
        : cleanModel || prev?.model;
    const nextDecisionTokens =
      (prev?.decisionTokens ?? 0) + (opts?.isDecision ? safeTotal : 0);
    const nextDecisionCalls =
      (prev?.decisionCalls ?? 0) + (opts?.isDecision ? 1 : 0);
    const nextDecisionModel = opts?.isDecision
      ? cleanModel || prev?.decisionModel
      : prev?.decisionModel;
    return {
      ...s,
      updatedAt: Date.now(),
      tokenUsage: {
        inputTokens: nextInput,
        outputTokens: nextOutput,
        totalTokens: nextTotal,
        cachedTokens: nextCached,
        calls: prevCalls + 1,
        estimated: prevCalls === 0 ? Boolean(usage.estimated) : Boolean(prev?.estimated || usage.estimated),
        model: nextModel,
        ...(nextDecisionTokens > 0 ? { decisionTokens: nextDecisionTokens } : {}),
        ...(nextDecisionCalls > 0 ? { decisionCalls: nextDecisionCalls } : {}),
        ...(nextDecisionModel ? { decisionModel: nextDecisionModel } : {}),
      },
    };
  });
}

export function setSessionDuration(id: string | null | undefined, durationMs: number): void {
  if (!id || !Number.isFinite(durationMs) || durationMs <= 0) return;
  const cleanMs = Math.round(durationMs);
  updateAgent(id, (s) => ({
    ...s,
    lastDurationMs: cleanMs,
  }));
}

const totalHistoryTokensComputed = computed(() => {
  let sum = 0;
  for (const a of agents()) {
    sum += getCloudSessionTokenUsage(a.tokenUsage)?.totalTokens ?? 0;
  }
  return sum;
});

export function getTotalHistoryTokens(): number {
  return totalHistoryTokensComputed();
}

export function formatTokenCount(count: number): string {
  const n = Math.max(0, Math.round(count || 0));
  if (n < 1_000) return String(n);
  if (n < 99_950) {
    const k = n / 1_000;
    return `${k >= 10 ? k.toFixed(1).replace(/\.0$/, "") : k.toFixed(1)}k`;
  }
  if (n < 999_500) return `${Math.round(n / 1_000)}k`;
  return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
}

export function formatDurationMs(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return "";
  if (ms < 1_000) return `${Math.max(1, Math.round(ms))}ms`;
  const sec = ms / 1_000;
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 1 : 0)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return rem > 0 ? `${min}m${rem}s` : `${min}m`;
}

function formatSemanticStepNote(step: RecordedStep): string {
  const args = step.args ?? {};
  switch (step.tool) {
    case "open_url": {
      const url = typeof args.url === "string" ? args.url.trim() : "";
      return url ? ` (${url})` : "";
    }
    case "keyboard_type": {
      const text = typeof args.text === "string" ? args.text : "";
      const enter = args.press_enter ? " 并按回车" : "";
      return text ? ` [内容: "${text}"${enter}]` : "";
    }
    case "keyboard_hotkey": {
      const keys = Array.isArray(args.keys) ? args.keys.map(String).join("+") : "";
      return keys ? ` [${keys}]` : "";
    }
    case "clipboard_write": {
      const text = typeof args.text === "string" ? args.text.slice(0, 80) : "";
      return text ? ` [剪贴板内容: "${text}"]` : "";
    }
    default:
      return "";
  }
}

/**
 * Formats a trajectory's learned desktop/mouse steps into a pure semantic SOP prompt
 * (WITHOUT hardcoded screen coordinates) so Halo observes the live screen freshly and
 * reliably adapts even when apps, windows, or layouts have changed.
 */
export function buildReplayPrompt(session: AgentSession): string {
  const demand = (session.prompt || session.title || "").trim();
  if (session.recordedSteps.length === 0) {
    return demand;
  }
  const lines = session.recordedSteps.map((step, i) => {
    const appCtx = step.app ? ` [${step.app}]` : "";
    const detail = formatSemanticStepNote(step);
    return `${i + 1}. ${step.label}${appCtx}${detail}`;
  });

  return [
    `请根据当前实时屏幕状态，按以下已验证的步骤重新完成任务「${demand}」。`,
    `注意：当前窗口或布局可能已变化，请重新观察当前画面定位目标，不要依赖历史鼠标坐标：`,
    ...lines,
  ].join("\n");
}

export interface MatchedTrajectory {
  session: AgentSession;
  score: number;
  apps: string[];
}

const TRAJECTORY_EN_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "into",
  "onto",
  "your",
  "please",
  "help",
  "can",
  "you",
  "just",
  "now",
]);

const TRAJECTORY_CN_FILLER_RE =
  /(?:请帮我|麻烦帮我|帮我|给我|请你|麻烦|一下|一下子|现在|刚才|然后|可以|能不能|顺便|再帮我)/g;

function tokenizeTrajectoryText(raw: string): Set<string> {
  const out = new Set<string>();
  const cleaned = raw.trim().toLowerCase().replace(TRAJECTORY_CN_FILLER_RE, " ");
  if (!cleaned) return out;

  // 1. ASCII / alphanumeric tokens (app names, domains, commands, English keywords)
  const asciiMatches = cleaned.match(/[a-z0-9][a-z0-9._-]{1,}/g);
  if (asciiMatches) {
    for (const tok of asciiMatches) {
      if (!TRAJECTORY_EN_STOPWORDS.has(tok)) {
        out.add(tok);
      }
    }
  }

  // 2. CJK overlapping 2-char bigrams (plus exact 2-char words) for resilient Chinese similarity
  const cjkRuns = cleaned.match(/[\u4e00-\u9fff]{2,}/g);
  if (cjkRuns) {
    for (const run of cjkRuns) {
      if (run.length <= 4) out.add(run);
      for (let i = 0; i <= run.length - 2; i += 1) {
        out.add(run.slice(i, i + 2));
      }
    }
  }

  return out;
}

function collectTrajectoryApps(session: AgentSession): string[] {
  const seen = new Set<string>();
  const apps: string[] = [];
  for (const step of session.recordedSteps) {
    const app = step.app?.trim();
    if (!app) continue;
    const key = app.toLowerCase();
    if (key === "halo" || key === "desktop" || seen.has(key)) continue;
    seen.add(key);
    apps.push(app);
  }
  return apps;
}

/**
 * Zero-latency (<1ms) local matcher that retrieves the most similar proven desktop action
 * trajectories so Halo can automatically reuse learned semantic paths on similar future tasks.
 */
export function matchReusableTrajectories(
  query: string,
  list: readonly AgentSession[],
  opts?: { currentApp?: string; limit?: number; excludeSessionId?: string | null },
): MatchedTrajectory[] {
  const cleanQuery = query.trim();
  if (!cleanQuery || list.length === 0) return [];
  const queryTokens = tokenizeTrajectoryText(cleanQuery);
  if (queryTokens.size === 0) return [];

  const queryLower = cleanQuery.toLowerCase();
  const currentAppNorm = (opts?.currentApp ?? "").trim().toLowerCase();
  const limit = Math.max(1, Math.min(4, opts?.limit ?? 2));
  const excludeId = opts?.excludeSessionId ?? null;

  const scored: MatchedTrajectory[] = [];
  for (const session of list) {
    if (excludeId && session.id === excludeId) continue;
    if (!session.recordedSteps || session.recordedSteps.length < 2) continue;

    const apps = collectTrajectoryApps(session);
    const candSource = [
      session.prompt,
      session.title,
      apps.join(" "),
      session.recordedSteps
        .slice(0, 12)
        .map((s) => s.label)
        .join(" "),
    ]
      .filter(Boolean)
      .join(" ");
    const candTokens = tokenizeTrajectoryText(candSource);
    if (candTokens.size === 0) continue;

    let overlap = 0;
    for (const tok of queryTokens) {
      if (candTokens.has(tok)) overlap += 1;
    }
    if (overlap === 0) continue;

    const minOverlapNeeded = queryTokens.size <= 3 ? 1 : 2;
    if (overlap < minOverlapNeeded) continue;

    const queryRecall = overlap / queryTokens.size;
    const unionSize = queryTokens.size + candTokens.size - overlap;
    const jaccard = unionSize > 0 ? overlap / unionSize : 0;
    let score = queryRecall * 0.65 + jaccard * 0.35;

    const appMatchesCurrent =
      Boolean(currentAppNorm) &&
      currentAppNorm !== "halo" &&
      apps.some((a) => a.toLowerCase() === currentAppNorm);
    const appMentionedInQuery = apps.some((a) => {
      const al = a.toLowerCase();
      return al.length >= 2 && queryLower.includes(al);
    });
    if (appMatchesCurrent || appMentionedInQuery) {
      score += 0.14;
    }

    score += Math.min(0.1, (session.replayCount ?? 0) * 0.04);
    score += session.hadUserCorrection ? -0.05 : 0.03;
    if (session.lastErrorSummary) {
      score -= 0.1;
    }

    if (score >= 0.30) {
      scored.push({ session, score, apps });
    }
  }

  scored.sort((a, b) => {
    if (Math.abs(b.score - a.score) > 0.02) return b.score - a.score;
    const rc = (b.session.replayCount ?? 0) - (a.session.replayCount ?? 0);
    if (rc !== 0) return rc;
    return b.session.updatedAt - a.session.updatedAt;
  });

  return scored.slice(0, limit);
}

/**
 * Formats matched historical desktop trajectories into a compact, coordinate-free playbook hint
 * so Halo can naturally reuse proven paths while adapting live to the current screen.
 */
export function buildTrajectoryHintSection(matches: readonly MatchedTrajectory[]): string {
  if (matches.length === 0) return "";
  const lines = matches.map(({ session, apps }) => {
    const demand = (session.title || session.prompt || "历史操作").trim().slice(0, 40);
    const appTag = apps.length > 0 ? `${apps.slice(0, 2).join("/")}, ` : "";
    const stepSummary = session.recordedSteps
      .slice(0, 10)
      .map((s, idx) => `${idx + 1}. ${s.label}${formatSemanticStepNote(s)}`)
      .join(" → ");
    const more =
      session.recordedSteps.length > 10 ? ` …(共${session.recordedSteps.length}步)` : "";
    return `- 「${demand}」(${appTag}${session.recordedSteps.length}步): ${stepSummary}${more}`;
  });

  return [
    "## Reusable Past Action Trajectories (Reference Only)",
    "You have previously completed similar desktop tasks. If the current request matches, reuse these proven semantic steps (always observe the live screen freshly and adapt to current UI; never rely on old coordinates):",
    ...lines,
  ].join("\n");
}

export function buildTrajectoryHintForPrompt(
  query: string,
  opts?: { currentApp?: string; limit?: number; excludeSessionId?: string | null },
): string {
  return buildTrajectoryHintSection(matchReusableTrajectories(query, agents(), opts));
}

export function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return L("刚刚", "Just now");
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return L(`${diffMin} 分钟前`, `${diffMin}m ago`);
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return L(`${diffHour} 小时前`, `${diffHour}h ago`);
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return L(`${diffDay} 天前`, `${diffDay}d ago`);
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
