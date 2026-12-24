import { computed, Storage, signal } from "nsh";
import type { TokenUsage } from "../llm/client";
import { isLocalModelEndpoint, isLocalModelName } from "../llm/providers";
export type SessionMode = "control" | "realtime";

export interface TimelineItem {
  id: string;
  kind: "user" | "assistant" | "tool" | "system";
  title: string;
  detail?: string;
  ok?: boolean;
  timestamp?: number;
}

/**
 * A single executable desktop/mouse/keyboard/visual-guide trajectory step learned during a run.
 * Stored in order so Halo can replay the workflow end-to-end (from original intent to final mouse action).
 */
export interface RecordedStep {
  id: string;
  kind:
    | "move"
    | "click"
    | "drag"
    | "scroll"
    | "type"
    | "hotkey"
    | "open"
    | "clipboard"
    | "annotate"
    | "wait";
  label: string;
  tool: string;
  args: Record<string, unknown>;
  logicalX?: number;
  logicalY?: number;
  logicalX2?: number;
  logicalY2?: number;
  app?: string;
  windowTitle?: string;
  timestamp: number;
}

export interface SessionTokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedTokens: number;
  calls: number;
  estimated: boolean;
  model?: string;
  /** Subtotal of tokens consumed by the cloud Decision Model slot during this session. */
  decisionTokens?: number;
  /** Number of cloud Decision Model invocations during this session. */
  decisionCalls?: number;
  /** Cloud Decision Model identifier used in this session (when applicable). */
  decisionModel?: string;
}

export type ActionSessionKind = "desktop" | "deep" | "realtime";

/**
 * A persisted reusable desktop workflow or substantive action record (NOT a chat transcript).
 * Captures the original user intent (`prompt`), ordered desktop/mouse trajectory (`recordedSteps`),
 * per-session token usage (`tokenUsage`), execution duration (`lastDurationMs`),
 * and a concise summary of the latest outcome (`lastOutcome`).
 */
export interface AgentSession {
  id: string;
  title: string;
  prompt: string;
  mode: SessionMode;
  /** Semantic category for persisted action records (`desktop` workflow, `deep` tool/research deliverable, or `realtime` call). */
  actionKind?: ActionSessionKind;
  createdAt: number;
  updatedAt: number;
  /** Number of executable desktop/mouse/keyboard/circle trajectory steps. */
  stepCount: number;
  recordedSteps: RecordedStep[];
  /** Concise summary of the most recent run result (not a multi-turn chat log). */
  lastOutcome: string;
  /** Aggregated token usage recorded across all model calls for this trajectory session. */
  tokenUsage?: SessionTokenUsage;
  /** Wall-clock execution duration (ms) of the latest run. */
  lastDurationMs?: number;
  /** Number of successful one-click replays (used for automatic skill crystallization). */
  replayCount?: number;
  /** Slug of the auto-generated SKILL.md crystallized from this trajectory (if any). */
  autoSkillSlug?: string;
  /** Whether the user steered or manually intervened during this session. */
  hadUserCorrection?: boolean;
  /** Most recent trace runId bound to `~/.halo/logs/halo-YYYY-MM-DD.jsonl` for one-click log lookup. */
  lastRunId?: string;
  /** Concise redacted error summary if the latest run failed. */
  lastErrorSummary?: string;
}

export const TRAJECTORY_TOOLS = new Set([
  "open_app",
  "open_url",
  "mouse_move",
  "mouse_click",
  "mouse_drag",
  "mouse_sketch",
  "mouse_scroll",
  "keyboard_type",
  "keyboard_hotkey",
  "clipboard_write",
  "annotate_screen",
  "wait",
]);

const STORAGE_KEY = "halo.agents.v1";
const MAX_SAVED_AGENTS = 10_000;
const MAX_RECORDED_STEPS_PER_AGENT = 120;
const MAX_STORAGE_BYTES = 16_000_000;
const LARGE_PERSIST_THRESHOLD = 200;
const LARGE_PERSIST_DEBOUNCE_MS = 200;

export const agents = signal<AgentSession[]>([]);
export const activeAgentId = signal<string | null>(null);
/**
 * In-memory draft session for a task currently executing (or recently completed) that has NOT
 * yet been promoted into the persistent Action Trajectory library. Keeps live HUD feedback
 * rich while preventing casual 0-step Q&A from polluting persisted trajectories.
 */
export const ephemeralSession = signal<AgentSession | null>(null);

export function findAgentById(id: string | null | undefined): AgentSession | null {
  if (!id) return null;
  const persisted = agents().find((a) => a.id === id);
  if (persisted) return persisted;
  const draft = ephemeralSession();
  return draft && draft.id === id ? draft : null;
}

export function isSessionPersisted(id: string | null | undefined): boolean {
  if (!id) return false;
  return agents().some((a) => a.id === id);
}

export function activeAgent(): AgentSession | null {
  return findAgentById(activeAgentId());
}

export function generateSessionId(): string {
  return `agent_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function nextAgentId(): string {
  return generateSessionId();
}

function makeTitle(prompt: string): string {
  const firstLine = prompt.trim().split(/\r?\n/)[0] ?? "";
  return firstLine.length > 36 ? `${firstLine.slice(0, 36)}…` : firstLine || "新任务";
}

/**
 * Merges a follow-up spoken/typed demand within the SAME session into a single concise
 * end-to-end prompt chain (e.g. "打开微信 → 搜索 OpenAI") without duplicating identical text.
 */
export function appendSessionPrompt(existing: string, next: string): string {
  const cleanNext = next.trim();
  if (!cleanNext) return existing;
  const cleanExisting = existing.trim();
  if (!cleanExisting || cleanExisting === "实时语音任务") return cleanNext;
  const parts = cleanExisting.split(/\s*→\s*/);
  if (parts[parts.length - 1] === cleanNext || cleanExisting === cleanNext) {
    return cleanExisting;
  }
  return `${cleanExisting} → ${cleanNext}`;
}

function filterTrajectorySteps(raw: unknown): RecordedStep[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (s): s is RecordedStep =>
      Boolean(s && typeof s === "object" && typeof (s as RecordedStep).tool === "string") &&
      TRAJECTORY_TOOLS.has((s as RecordedStep).tool),
  );
}

export function getCloudSessionTokenUsage(
  usage: SessionTokenUsage | undefined,
): SessionTokenUsage | undefined {
  if (!usage) return undefined;
  if (usage.model && isLocalModelName(usage.model)) return undefined;
  if (usage.totalTokens <= 0 && usage.calls <= 0) return undefined;
  return usage;
}

function sanitizeTokenUsage(raw: unknown): SessionTokenUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const obj = raw as Record<string, unknown>;
  if (obj.local === true) return undefined;
  const model = typeof obj.model === "string" && obj.model.trim() ? obj.model.trim().slice(0, 80) : undefined;
  if (model && isLocalModelName(model)) return undefined;
  const inputTokens = Math.max(0, Math.round(Number(obj.inputTokens ?? 0) || 0));
  const outputTokens = Math.max(0, Math.round(Number(obj.outputTokens ?? 0) || 0));
  const reportedTotal = Math.max(0, Math.round(Number(obj.totalTokens ?? 0) || 0));
  const totalTokens = Math.max(reportedTotal, inputTokens + outputTokens);
  const cachedTokens = Math.min(inputTokens, Math.max(0, Math.round(Number(obj.cachedTokens ?? 0) || 0)));
  const calls = Math.max(0, Math.round(Number(obj.calls ?? 0) || 0));
  const decisionTokens = Math.max(0, Math.round(Number(obj.decisionTokens ?? 0) || 0));
  const decisionCalls = Math.max(0, Math.round(Number(obj.decisionCalls ?? 0) || 0));
  const decisionModel =
    typeof obj.decisionModel === "string" && obj.decisionModel.trim()
      ? obj.decisionModel.trim().slice(0, 80)
      : undefined;
  if (totalTokens <= 0 && calls <= 0) return undefined;
  return {
    inputTokens,
    outputTokens,
    totalTokens,
    cachedTokens,
    calls: Math.max(1, calls),
    estimated: Boolean(obj.estimated),
    model,
    ...(decisionTokens > 0 ? { decisionTokens } : {}),
    ...(decisionCalls > 0 ? { decisionCalls } : {}),
    ...(decisionModel ? { decisionModel } : {}),
  };
}

function prepareForDisk(list: AgentSession[]): AgentSession[] {
  const trimmed = list.slice(0, MAX_SAVED_AGENTS).map((a) => {
    const steps = a.recordedSteps.slice(-MAX_RECORDED_STEPS_PER_AGENT);
    return {
      id: a.id,
      title: a.title,
      prompt: a.prompt,
      mode: a.mode,
      ...(a.actionKind ? { actionKind: a.actionKind } : {}),
      createdAt: a.createdAt,
      updatedAt: a.updatedAt,
      stepCount: steps.length,
      recordedSteps: steps,
      lastOutcome: a.lastOutcome.slice(0, 600),
      ...(a.tokenUsage ? { tokenUsage: sanitizeTokenUsage(a.tokenUsage) } : {}),
      ...(typeof a.lastDurationMs === "number" && a.lastDurationMs > 0
        ? { lastDurationMs: Math.round(a.lastDurationMs) }
        : {}),
      ...(typeof a.replayCount === "number" && a.replayCount > 0
        ? { replayCount: Math.round(a.replayCount) }
        : {}),
      ...(typeof a.autoSkillSlug === "string" && a.autoSkillSlug.trim()
        ? { autoSkillSlug: a.autoSkillSlug.trim().slice(0, 80) }
        : {}),
      ...(a.hadUserCorrection ? { hadUserCorrection: true } : {}),
      ...(typeof a.lastRunId === "string" && a.lastRunId.trim()
        ? { lastRunId: a.lastRunId.trim().slice(0, 64) }
        : {}),
      ...(typeof a.lastErrorSummary === "string" && a.lastErrorSummary.trim()
        ? { lastErrorSummary: a.lastErrorSummary.trim().slice(0, 240) }
        : {}),
    };
  });

  let candidate = trimmed;
  while (candidate.length > 1) {
    const raw = JSON.stringify(candidate);
    if (raw.length <= MAX_STORAGE_BYTES) {
      return candidate;
    }
    const ratio = MAX_STORAGE_BYTES / Math.max(1, raw.length);
    const nextLen = Math.min(
      candidate.length - 1,
      Math.max(1, Math.floor(candidate.length * ratio * 0.94)),
    );
    candidate = candidate.slice(0, nextLen);
  }
  return candidate;
}

let persistChain: Promise<void> = Promise.resolve();
let pendingPersistList: AgentSession[] | null = null;
let pendingPersistTimer: ReturnType<typeof setTimeout> | null = null;

function flushPersistNow(list: AgentSession[]): Promise<void> {
  const snapshot = prepareForDisk(list);
  persistChain = persistChain
    .then(async () => {
      await Storage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    })
    .catch((err) => {
      console.warn("Failed to persist agents:", err);
    });
  return persistChain;
}

export function persistAgents(list: AgentSession[]): Promise<void> {
  if (list.length <= LARGE_PERSIST_THRESHOLD) {
    if (pendingPersistTimer) {
      clearTimeout(pendingPersistTimer);
      pendingPersistTimer = null;
      pendingPersistList = null;
    }
    return flushPersistNow(list);
  }
  pendingPersistList = list;
  if (!pendingPersistTimer) {
    pendingPersistTimer = setTimeout(() => {
      pendingPersistTimer = null;
      const latest = pendingPersistList;
      pendingPersistList = null;
      if (latest) {
        void flushPersistNow(latest);
      }
    }, LARGE_PERSIST_DEBOUNCE_MS);
  }
  return persistChain;
}

export async function loadAgents(): Promise<void> {
  try {
    const raw = await Storage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const valid: AgentSession[] = parsed
          .filter((item): item is Record<string, unknown> =>
            Boolean(item && typeof item === "object" && typeof (item as { id?: unknown }).id === "string"),
          )
          .map((item) => {
            const steps = filterTrajectorySteps(item.recordedSteps);
            const title = typeof item.title === "string" ? item.title : "未命名任务";
            // Migrate legacy chat-based storage gracefully: recover original user prompt & last outcome
            let prompt = typeof item.prompt === "string" && item.prompt.trim() ? item.prompt : "";
            let lastOutcome = typeof item.lastOutcome === "string" ? item.lastOutcome : "";
            if ((!prompt || !lastOutcome) && Array.isArray(item.timeline)) {
              const tl = item.timeline as TimelineItem[];
              if (!prompt) {
                prompt = tl.find((t) => t?.kind === "user")?.title?.trim() ?? "";
              }
              if (!lastOutcome) {
                lastOutcome =
                  [...tl]
                    .reverse()
                    .find((t) => t?.kind === "assistant" && !t.title?.startsWith("按缓存跑完"))
                    ?.title?.trim() ?? "";
              }
            }
            if (!prompt) prompt = title;
            const tokenUsage = sanitizeTokenUsage(item.tokenUsage);
            const lastDurationMs =
              typeof item.lastDurationMs === "number" && Number.isFinite(item.lastDurationMs) && item.lastDurationMs > 0
                ? Math.round(item.lastDurationMs)
                : undefined;
            return {
              id: String(item.id),
              title,
              prompt,
              mode: (item.mode === "realtime" ? "realtime" : "control") as SessionMode,
              ...(item.actionKind === "desktop" ||
              item.actionKind === "deep" ||
              item.actionKind === "realtime"
                ? { actionKind: item.actionKind as ActionSessionKind }
                : {}),
              createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
              updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : Date.now(),
              recordedSteps: steps,
              stepCount: steps.length,
              lastOutcome,
              ...(tokenUsage ? { tokenUsage } : {}),
              ...(lastDurationMs ? { lastDurationMs } : {}),
              ...(typeof item.replayCount === "number" && item.replayCount > 0
                ? { replayCount: Math.round(item.replayCount) }
                : {}),
              ...(typeof item.autoSkillSlug === "string" && item.autoSkillSlug.trim()
                ? { autoSkillSlug: item.autoSkillSlug.trim().slice(0, 80) }
                : {}),
              ...(item.hadUserCorrection === true ? { hadUserCorrection: true } : {}),
              ...(typeof item.lastRunId === "string" && item.lastRunId.trim()
                ? { lastRunId: item.lastRunId.trim().slice(0, 64) }
                : {}),
              ...(typeof item.lastErrorSummary === "string" && item.lastErrorSummary.trim()
                ? { lastErrorSummary: item.lastErrorSummary.trim().slice(0, 240) }
                : {}),
            };
          })
          // Drop legacy empty placeholder sessions that recorded zero steps and no outcome
          .filter(
            (s) =>
              !(s.title === "实时语音对话" && s.recordedSteps.length === 0) &&
              !(s.recordedSteps.length === 0 && !s.lastOutcome.trim()),
          );

        // Merge with any in-memory sessions created before async disk load finished
        const inMemory = agents();
        const mergedById = new Map<string, AgentSession>();
        for (const item of valid) {
          mergedById.set(item.id, item);
        }
        for (const item of inMemory) {
          mergedById.set(item.id, item);
        }
        const merged = Array.from(mergedById.values())
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, MAX_SAVED_AGENTS);
        agents.set(merged);
      }
    }
  } catch (err) {
    console.warn("Failed to load agents:", err);
  }
}

function buildNewSession(
  prompt: string,
  mode: SessionMode,
  actionKind?: ActionSessionKind,
  explicitId?: string,
): AgentSession {
  const now = Date.now();
  const cleanPrompt = prompt.trim();
  return {
    id: explicitId?.trim() || nextAgentId(),
    title: makeTitle(cleanPrompt),
    prompt: cleanPrompt,
    mode,
    ...(actionKind ? { actionKind } : {}),
    createdAt: now,
    updatedAt: now,
    stepCount: 0,
    recordedSteps: [],
    lastOutcome: "",
  };
}

export function createAgent(
  prompt: string,
  mode: SessionMode,
  actionKind?: ActionSessionKind,
  explicitId?: string,
): AgentSession {
  const session = buildNewSession(prompt, mode, actionKind, explicitId);
  const next = [session, ...agents()].slice(0, MAX_SAVED_AGENTS);
  agents.set(next);
  activeAgentId.set(session.id);
  void persistAgents(next);
  return session;
}

/**
 * Starts an in-memory ephemeral execution card without persisting to disk.
 * Promoted to `agents()` via `promoteEphemeralAgent()` only when substantive desktop steps,
 * heavy tools, or deep deliverables occur.
 */
export function createEphemeralAgent(prompt: string, mode: SessionMode): AgentSession {
  const session = buildNewSession(prompt, mode);
  ephemeralSession.set(session);
  activeAgentId.set(session.id);
  return session;
}

export function promoteEphemeralAgent(
  id: string,
  actionKind?: ActionSessionKind,
): AgentSession | null {
  const existing = agents().find((a) => a.id === id);
  if (existing) {
    if (actionKind && existing.actionKind !== actionKind) {
      return updateAgent(id, (prev) => ({
        ...prev,
        actionKind: prev.stepCount > 0 ? "desktop" : actionKind,
      }));
    }
    return existing;
  }

  const draft = ephemeralSession();
  if (!draft || draft.id !== id) return null;

  const promoted: AgentSession = {
    ...draft,
    actionKind:
      draft.recordedSteps.length > 0
        ? "desktop"
        : actionKind ?? (draft.mode === "realtime" ? "realtime" : "deep"),
  };
  ephemeralSession.set(null);
  const next = [promoted, ...agents()].slice(0, MAX_SAVED_AGENTS);
  agents.set(next);
  void persistAgents(next);
  return promoted;
}

export function clearEphemeralAgent(id?: string | null): void {
  const draft = ephemeralSession();
  if (!draft) return;
  if (id && draft.id !== id) return;
  ephemeralSession.set(null);
  if (activeAgentId() === draft.id) {
    activeAgentId.set(null);
  }
}

export function updateAgent(
  id: string,
  updater: (session: AgentSession) => AgentSession,
): AgentSession | null {
  const current = agents();
  const idx = current.findIndex((s) => s.id === id);
  if (idx < 0) {
    const draft = ephemeralSession();
    if (!draft || draft.id !== id) return null;
    const res = updater(draft);
    const filtered = filterTrajectorySteps(res.recordedSteps);
    const updated: AgentSession = {
      ...res,
      recordedSteps: filtered,
      stepCount: filtered.length,
    };
    ephemeralSession.set(updated);
    return updated;
  }

  const prev = current[idx]!;
  const res = updater(prev);
  const filtered = filterTrajectorySteps(res.recordedSteps);
  const updated: AgentSession = {
    ...res,
    recordedSteps: filtered,
    stepCount: filtered.length,
  };

  // Preserve unchanged object references & maintain descending updatedAt order in O(N)
  const next = current.slice();
  if (updated.updatedAt === prev.updatedAt) {
    next[idx] = updated;
  } else {
    next.splice(idx, 1);
    let insertAt = 0;
    while (insertAt < next.length && next[insertAt]!.updatedAt > updated.updatedAt) {
      insertAt += 1;
    }
    next.splice(insertAt, 0, updated);
  }

  agents.set(next);
  void persistAgents(next);
  return updated;
}

export function selectAgent(id: string): AgentSession | null {
  const found = findAgentById(id);
  if (found) {
    activeAgentId.set(found.id);
  }
  return found;
}

export function closeActiveAgent(): void {
  activeAgentId.set(null);
}

export function deleteAgent(id: string): void {
  const draft = ephemeralSession();
  if (draft && draft.id === id) {
    ephemeralSession.set(null);
  }
  const next = agents().filter((a) => a.id !== id);
  agents.set(next);
  if (activeAgentId() === id) {
    activeAgentId.set(null);
  }
  void persistAgents(next);
}

export function clearAllAgents(keepId?: string | null): void {
  const next = keepId ? agents().filter((a) => a.id === keepId) : [];
  agents.set(next);
  const currentId = activeAgentId();
  if (currentId && (!keepId || currentId !== keepId)) {
    activeAgentId.set(null);
  }
  void persistAgents(next);
}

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
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
