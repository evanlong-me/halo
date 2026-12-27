import { signal, Storage } from "nsh";
import { isLocalModelEndpoint, isLocalModelName } from "../../../llm/providers";
const STORAGE_KEY = "halo.agents.v1";
const MAX_SAVED_AGENTS = 10_000;
const MAX_RECORDED_STEPS_PER_AGENT = 120;
const MAX_STORAGE_BYTES = 16_000_000;
const LARGE_PERSIST_THRESHOLD = 200;
const LARGE_PERSIST_DEBOUNCE_MS = 200;
import type { TokenUsage } from "../../../llm/protocol";
import { TRAJECTORY_TOOLS, type ActionSessionKind, type AgentSession, type RecordedStep, type SessionMode, type SessionTokenUsage, type TimelineItem } from "./types";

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
