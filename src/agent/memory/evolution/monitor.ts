import { Storage } from "nsh";
import { L } from "../../../i18n";
import { callModel, type TokenUsage } from "../../../llm/protocol";
import { getBackgroundProvider, hasCredentialsAuth, isProviderUsingOAuth, settings } from "../../../llm/providers";
import { Native } from "../../../native";
import { logEvent } from "../../system/logger";
import { archiveExpiredRawClips, knowledgeNotes, loadKnowledgeStore } from "../knowledge";
import { appendDailyJournalEntry, consolidateMemoryFromTurn, isProtectedMemory, memories, MEMORY_DISTILL_SOFT_WATERMARK, updateMemoryProfile } from "../";
import { getLastUserInteractionAt } from "../proactive";
import { agents, type AgentSession, type RecordedStep } from "../sessions";
import { autoCompileKnowledgeFromTurn, crystallizeSkillFromSession, distillMemoryClusterAtomically, learnFromCorrection, selectDistillationCandidateCluster } from "./distill";
import {
  DREAM_CHECK_INTERVAL_MS,
  DREAM_IDLE_REQUIRED_MS,
  DREAM_INTERVAL_MS,
  EVOLUTION_LOG_FILE_PATH,
  EVOLUTION_LOG_STORAGE_KEY,
  EVOLUTION_QUOTA_STORAGE_KEY,
  evolutionLog,
  MAX_DAILY_EVOLUTION_CALLS,
  MAX_EVOLUTION_LOG_ENTRIES,
  todayKey,
  type EvolutionLogEntry,
  type EvolutionQuotaState,
} from "./types";

const evolutionCtx = {
  diskIoEnabled: true,
  quotaState: { dateKey: todayKey(), callsToday: 0, lastDreamAt: 0, memoriesAtLastDream: 0 } as EvolutionQuotaState,
  queue: Promise.resolve(),
  dreamTimer: null as ReturnType<typeof setInterval> | null,
};

export function setEvolutionDiskIoEnabledForTests(enabled: boolean): void {
  evolutionCtx.diskIoEnabled = enabled;
}


export function nextEvoId(): string {
  return `evo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

export async function loadEvolutionState(): Promise<void> {
  try {
    const [rawLog, rawQuota] = await Promise.all([
      Storage.getItem(EVOLUTION_LOG_STORAGE_KEY),
      Storage.getItem(EVOLUTION_QUOTA_STORAGE_KEY),
    ]);
    if (rawLog) {
      const parsed = JSON.parse(rawLog);
      if (Array.isArray(parsed)) {
        evolutionLog.set(parsed.slice(0, MAX_EVOLUTION_LOG_ENTRIES));
      }
    }
    if (rawQuota) {
      const parsed = JSON.parse(rawQuota) as Partial<EvolutionQuotaState>;
      const tk = todayKey();
      evolutionCtx.quotaState = {
        dateKey: parsed.dateKey === tk ? tk : tk,
        callsToday: parsed.dateKey === tk ? Number(parsed.callsToday ?? 0) : 0,
        lastDreamAt: Number(parsed.lastDreamAt ?? 0),
        memoriesAtLastDream: Number(parsed.memoriesAtLastDream ?? 0),
      };
    }
  } catch {
    // Non-fatal
  }
}

export async function persistQuota(): Promise<void> {
  try {
    await Storage.setItem(EVOLUTION_QUOTA_STORAGE_KEY, JSON.stringify(evolutionCtx.quotaState));
  } catch {
    // Non-fatal
  }
}

export async function appendEvolutionLog(entry: Omit<EvolutionLogEntry, "id" | "timestamp">): Promise<EvolutionLogEntry> {
  const full: EvolutionLogEntry = {
    ...entry,
    id: nextEvoId(),
    timestamp: Date.now(),
  };
  const next = [full, ...evolutionLog()].slice(0, MAX_EVOLUTION_LOG_ENTRIES);
  evolutionLog.set(next);
  try {
    await Storage.setItem(EVOLUTION_LOG_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Non-fatal
  }
  if (evolutionCtx.diskIoEnabled) {
    try {
      // Strip heavy snapshots from disk summary copy while keeping archiveRef & ids
      const diskCompact = next.map(({ archivedSnapshot: _snap, ...rest }) => rest);
      await Native.fsWriteText(EVOLUTION_LOG_FILE_PATH, JSON.stringify(diskCompact, null, 2));
    } catch {
      // Non-fatal
    }
  }
  return full;
}

export function canConsumeEvolutionBudget(now = new Date()): boolean {
  const tk = todayKey(now);
  if (evolutionCtx.quotaState.dateKey !== tk) {
    evolutionCtx.quotaState = { ...evolutionCtx.quotaState, dateKey: tk, callsToday: 0 };
  }
  return evolutionCtx.quotaState.callsToday < MAX_DAILY_EVOLUTION_CALLS;
}

export function consumeEvolutionBudget(now = new Date()): boolean {
  if (!canConsumeEvolutionBudget(now)) return false;
  evolutionCtx.quotaState = { ...evolutionCtx.quotaState, callsToday: evolutionCtx.quotaState.callsToday + 1 };
  void persistQuota();
  return true;
}

export function resetEvolutionStateForTests(): void {
  evolutionLog.set([]);
  evolutionCtx.quotaState = {
    dateKey: todayKey(),
    callsToday: 0,
    lastDreamAt: 0,
    memoriesAtLastDream: 0,
  };
}

const BACKGROUND_EVOLUTION_TIMEOUT_MS = 20_000;

export function createBackgroundTimeoutSignal(timeoutMs = BACKGROUND_EVOLUTION_TIMEOUT_MS): {
  signal: AbortSignal;
  clear: () => void;
} {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort("evolution_timeout"), timeoutMs);
  return {
    signal: ctrl.signal,
    clear: () => clearTimeout(timer),
  };
}

/**
 * Enqueues a truly silent background task into the single serial evolution queue so background
 * jobs never compete with one another, never pop floating cursor status after disconnect, and
 * never stall the queue indefinitely.
 */
export function enqueueEvolutionTask(
  task: (signal: AbortSignal) => Promise<void>,
  taskName = "background_evolution",
): Promise<void> {
  if (!settings().autoEvolutionEnabled) {
    return Promise.resolve();
  }
  evolutionCtx.queue = evolutionCtx.queue
    .then(async () => {
      if (!settings().autoEvolutionEnabled) return;
      const startedAt = Date.now();
      const timeout = createBackgroundTimeoutSignal();
      try {
        await task(timeout.signal);
        logEvent({
          level: "debug",
          module: "system",
          event: "evolution.task",
          ok: true,
          durationMs: Date.now() - startedAt,
          msg: `Background evolution finished: ${taskName}`,
          data: { taskName },
        });
      } catch (err) {
        logEvent({
          level: "warn",
          module: "system",
          event: "evolution.task",
          ok: false,
          durationMs: Date.now() - startedAt,
          msg: `Background evolution aborted/failed: ${taskName}`,
          data: { taskName, timedOut: timeout.signal.aborted },
          error: err,
        });
      } finally {
        timeout.clear();
      }
    })
    .catch(() => {
      // Silent evolution must never surface unhandled errors to the user
    });
  return evolutionCtx.queue;
}

export function hasBackgroundCredentials(): boolean {
  const { preset, creds } = getBackgroundProvider();
  return hasCredentialsAuth(preset, creds);
}

/**
 * Pipeline 1 + 2 + 3 + 4 entrypoint after a Control task completes.
 */
export function schedulePostTaskEvolution(params: {
  session: AgentSession | null;
  userPrompt: string;
  assistantReply: string;
  usedWebSearch: boolean;
  usedWebFetch: boolean;
  fetchedSources?: Array<{ title: string; url: string; content: string }>;
  hadUserCorrection: boolean;
  correctionNotes?: string[];
  recoveredFromErrors: boolean;
  onUsage?: (usage: TokenUsage, model?: string) => void;
}): void {
  const s = settings();
  if (!s.autoEvolutionEnabled || !hasBackgroundCredentials()) return;

  void enqueueEvolutionTask(async (signal) => {
    const { preset, creds } = getBackgroundProvider();
    const prompt = params.userPrompt.trim();
    const reply = params.assistantReply.trim();
    if (!prompt || !reply) return;

    // 1. Standard memory consolidation (respects memoryEnabled & memoryAutoExtract)
    if (s.memoryEnabled && s.memoryAutoExtract && consumeEvolutionBudget()) {
      await consolidateMemoryFromTurn({
        preset,
        creds,
        userPrompt: prompt,
        assistantReply: reply,
        onUsage: params.onUsage,
        signal,
      });
      if (prompt.length >= 10) {
        await appendDailyJournalEntry({
          summary: L(
            `任务「${prompt.slice(0, 60)}」→ ${reply.slice(0, 120)}`,
            `Task "${prompt.slice(0, 60)}" → ${reply.slice(0, 120)}`,
          ),
        });
      }
    }

    // 2. Correction learning (steerTask / human takeover -> locked `lesson` + optional SOUL tweak)
    if (
      !signal.aborted &&
      s.memoryEnabled &&
      (params.hadUserCorrection || params.recoveredFromErrors) &&
      consumeEvolutionBudget()
    ) {
      await learnFromCorrection({
        userPrompt: prompt,
        assistantReply: reply,
        correctionNotes: params.correctionNotes ?? [],
        onUsage: params.onUsage,
        signal,
      });
    }

    // 3. Silent LLM-Wiki knowledge compilation for high-value research / long structured outputs
    const worthKnowledge =
      s.knowledgeEnabled &&
      (params.usedWebFetch ||
        (params.usedWebSearch && reply.length >= 220) ||
        reply.length >= 340);
    if (!signal.aborted && worthKnowledge && consumeEvolutionBudget()) {
      await autoCompileKnowledgeFromTurn({
        userPrompt: prompt,
        assistantReply: reply,
        fetchedSources: params.fetchedSources,
        onUsage: params.onUsage,
        signal,
      });
    }

    // 4. Procedural skill crystallization for repeated or complex successful trajectories
    if (!signal.aborted && s.skillsEnabled && params.session && consumeEvolutionBudget()) {
      const steps = params.session.recordedSteps.length;
      const replays = params.session.replayCount ?? 0;
      const eligible =
        (steps >= 5 && !params.session.autoSkillSlug) ||
        (steps >= 4 && replays >= 2) ||
        (Boolean(params.session.autoSkillSlug) && params.hadUserCorrection);
      if (eligible) {
        await crystallizeSkillFromSession({
          session: params.session,
          correctionNotes: params.correctionNotes ?? [],
          onUsage: params.onUsage,
          signal,
        });
      }
    }
  }, "post_task_evolution");
}

/**
 * Full-channel memory consolidation when a Realtime Live Voice call ends (closes the previous
 * amnesia gap for voice conversations!).
 */
export function scheduleRealtimeCallEvolution(params: {
  transcriptTurns: Array<{ role: "user" | "assistant"; text: string }>;
  onUsage?: (usage: TokenUsage, model?: string) => void;
}): void {
  const s = settings();
  if (!s.autoEvolutionEnabled || !s.memoryEnabled || !s.memoryAutoExtract) return;
  if (!hasBackgroundCredentials() || params.transcriptTurns.length === 0) return;
  if (!canConsumeEvolutionBudget()) return;

  const userJoined = params.transcriptTurns
    .filter((t) => t.role === "user")
    .map((t) => t.text.trim())
    .filter(Boolean)
    .join("；")
    .slice(0, 1400);
  const assistantJoined = params.transcriptTurns
    .filter((t) => t.role === "assistant")
    .map((t) => t.text.trim())
    .filter(Boolean)
    .join("；")
    .slice(0, 1000);
  if (userJoined.length < 6 || !assistantJoined) return;

  void enqueueEvolutionTask(async (signal) => {
    if (!consumeEvolutionBudget()) return;
    const { preset, creds } = getBackgroundProvider();
    await consolidateMemoryFromTurn({
      preset,
      creds,
      userPrompt: `[实时语音通话] ${userJoined}`,
      assistantReply: assistantJoined,
      onUsage: params.onUsage,
      signal,
    });
    if (signal.aborted) return;
    await appendDailyJournalEntry({
      summary: L(`[语音通话] ${userJoined.slice(0, 90)}`, `[Voice call] ${userJoined.slice(0, 90)}`),
      tags: [L("语音", "voice")],
    });
    await appendEvolutionLog({
      kind: "memory_consolidate",
      summary: L(
        `已从实时语音通话静默提炼记忆 (${params.transcriptTurns.length} 句)`,
        `Silently extracted memories from live voice call (${params.transcriptTurns.length} turns)`,
      ),
    });
  }, "realtime_call_memory");
}


export async function runAutoDreamIfDue(opts?: {
  force?: boolean;
  isBusy?: () => boolean;
}): Promise<{ ran: boolean; distilledCount: number; archivedRawCount: number }> {
  const s = settings();
  if (!s.autoEvolutionEnabled) {
    return { ran: false, distilledCount: 0, archivedRawCount: 0 };
  }
  if (!opts?.force && opts?.isBusy?.()) {
    return { ran: false, distilledCount: 0, archivedRawCount: 0 };
  }

  const now = Date.now();
  const idleMs = now - getLastUserInteractionAt();
  const allMemories = memories();
  const unprotectedCount = allMemories.filter((m) => !isProtectedMemory(m)).length;
  const newSinceLast = Math.max(0, allMemories.length - evolutionCtx.quotaState.memoriesAtLastDream);
  const dueByTime = now - evolutionCtx.quotaState.lastDreamAt >= DREAM_INTERVAL_MS;
  const dueByWatermark = unprotectedCount > MEMORY_DISTILL_SOFT_WATERMARK;

  if (
    !opts?.force &&
    (idleMs < DREAM_IDLE_REQUIRED_MS || (!dueByWatermark && (!dueByTime || newSinceLast < 6)))
  ) {
    return { ran: false, distilledCount: 0, archivedRawCount: 0 };
  }

  let distilledCount = 0;
  let archivedRawCount = 0;

  // 1. Archive expired raw knowledge clips (> 30d & already compiled into active notes)
  const rawArchive = await archiveExpiredRawClips(30, now);
  archivedRawCount = rawArchive.archivedCount;
  if (archivedRawCount > 0) {
    await appendEvolutionLog({
      kind: "raw_ttl_archive",
      summary: L(
        `已将 ${archivedRawCount} 份超 30 天且已编译的原始剪藏移入冷归档`,
        `Archived ${archivedRawCount} compiled raw clip(s) older than 30 days`,
      ),
    });
  }

  // 2. Merge-before-Delete distillation for similar unprotected memory fragments
  if (hasBackgroundCredentials() && canConsumeEvolutionBudget()) {
    const cluster = selectDistillationCandidateCluster(memories());
    if (cluster.length >= 3 && consumeEvolutionBudget()) {
      const { preset, creds } = getBackgroundProvider();
      const res = await distillMemoryClusterAtomically(cluster, async (items) => {
        const listText = items
          .map((m) => `- id:${m.id} (${new Date(m.updatedAt).toISOString().slice(0, 10)}) ${m.content}`)
          .join("\n");
        const modelRes = await callModel({
          preset,
          creds,
          systemPrompt: [
            "You are Halo's lossless memory distiller (Merge-before-Delete).",
            "Merge redundant/similar memory fragments into ONE concise, comprehensive Chinese rule/fact that preserves ALL meaningful details and resolves contradictions in favor of newer entries.",
            "NEVER drop distinct important constraints. Return STRICT JSON only:",
            `{"mergedContent":"concise unified Chinese statement","tags":["tag"],"importance":4,"absorbedIds":["id1","id2"]}`,
            "If the entries are genuinely unrelated and should NOT be merged, return `{\"absorbedIds\":[]}`.",
          ].join("\n"),
          messages: [{ role: "user", text: listText }],
          tools: [],
        });
        const match = modelRes.text.trim().match(/\{[\s\S]*\}/);
        if (!match) return null;
        return JSON.parse(match[0]);
      });
      if (res.ok) {
        distilledCount = res.absorbedCount;
      }
    }

    // 3. Refresh currentFocus from recent project memories if needed
    const recentProjects = memories()
      .filter((m) => m.category === "project")
      .slice(0, 3)
      .map((m) => m.content);
    if (recentProjects.length > 0 && knowledgeNotes().length >= 0 && consumeEvolutionBudget()) {
      const { preset, creds } = getBackgroundProvider();
      try {
        const focusRes = await callModel({
          preset,
          creds,
          systemPrompt:
            "Summarize the user's single clearest current main focus in <= 18 Chinese characters (plain text only, no quotes or punctuation).",
          messages: [{ role: "user", text: recentProjects.join("\n") }],
          tools: [],
        });
        const cleanFocus = focusRes.text.trim().replace(/^["'「]|["'」]$/g, "").slice(0, 24);
        if (cleanFocus.length >= 2) {
          await updateMemoryProfile({ currentFocus: cleanFocus });
        }
      } catch {
        // Non-fatal
      }
    }
  }

  evolutionCtx.quotaState = {
    ...evolutionCtx.quotaState,
    lastDreamAt: now,
    memoriesAtLastDream: memories().length,
  };
  await persistQuota();

  return { ran: true, distilledCount, archivedRawCount };
}

export function startAutoDreamMonitor(isBusy: () => boolean): void {
  if (evolutionCtx.dreamTimer) return;
  evolutionCtx.dreamTimer = setInterval(() => {
    void enqueueEvolutionTask(async () => {
      await runAutoDreamIfDue({ isBusy });
    }, "auto_dream");
  }, DREAM_CHECK_INTERVAL_MS);
}

export function stopAutoDreamMonitor(): void {
  if (evolutionCtx.dreamTimer) {
    clearInterval(evolutionCtx.dreamTimer);
    evolutionCtx.dreamTimer = null;
  }
}

