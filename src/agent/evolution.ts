/**
 * Fully Autonomous Silent Self-Evolution & Lossless Distillation Engine for Halo.
 *
 * Runs strictly in a single serial low-priority background queue using the lightweight
 * `getBackgroundProvider()` slot, governed by daily soft call budgets and strict
 * Anti-Bloat & Lossless Distillation guarantees:
 *
 *  1. Full-channel turn consolidation (Control tasks + Realtime voice calls + daily journal)
 *  2. Automatic LLM-Wiki knowledge compilation for high-value research / long outputs
 *  3. Correction learning (steerTask / human takeover -> protected `lesson` + guarded `SOUL.md` tweak)
 *  4. Procedural skill crystallization (repeated / complex trajectories -> `~/.halo/skills/auto-<slug>/SKILL.md`)
 *  5. Idle Auto-Dream & Lossless Distillation:
 *     - Tiered TTL for raw logs (daily logs > 14d -> monthly digest + archive; raw clips > 30d -> archive)
 *     - Merge-before-Delete 4-step atomic protocol (persist distilled rule FIRST, then soft-archive originals)
 *     - Code-enforced protection locks (`isProtectedMemory`, `isProtectedKnowledgeNote`, `isProtectedSkill`)
 *     - One-click rollback from `~/.halo/archive/` via `evolution.log.json`
 */

import { Storage, signal } from "nsh";
import { callModel, type TokenUsage } from "../llm/client";
import { getBackgroundProvider, settings } from "../llm/providers";
import { Native } from "../native";
import { logEvent } from "./logger";
import {
  archiveExpiredRawClips,
  knowledgeNotes,
  saveKnowledgeNote,
  saveRawKnowledgeClip,
  searchKnowledge,
} from "./knowledge";
import {
  MEMORY_DISTILL_SOFT_WATERMARK,
  appendDailyJournalEntry,
  commitDistilledMemory,
  consolidateMemoryFromTurn,
  getSoulContent,
  isProtectedMemory,
  memories,
  restoreMemoriesFromArchive,
  saveMemory,
  saveSoulContent,
  tokenizeForMemory,
  updateMemoryProfile,
  type MemoryCategory,
  type MemoryItem,
} from "./memory";
import { getLastUserInteractionAt } from "./proactive";
import { updateAgent, type AgentSession } from "./sessions";
import { upsertAutoSkill } from "./skills";

export type EvolutionEventKind =
  | "memory_consolidate"
  | "knowledge_compile"
  | "correction_lesson"
  | "soul_update"
  | "skill_crystallize"
  | "memory_distill"
  | "raw_ttl_archive";

export interface EvolutionLogEntry {
  id: string;
  timestamp: number;
  kind: EvolutionEventKind;
  summary: string;
  targetId?: string;
  sourceIds?: string[];
  archiveRef?: string;
  archivedSnapshot?: MemoryItem[];
  rolledBack?: boolean;
}

interface EvolutionQuotaState {
  dateKey: string;
  callsToday: number;
  lastDreamAt: number;
  memoriesAtLastDream: number;
}

const EVOLUTION_LOG_STORAGE_KEY = "halo.evolution.log.v1";
const EVOLUTION_QUOTA_STORAGE_KEY = "halo.evolution.quota.v1";
const EVOLUTION_LOG_FILE_PATH = "~/.halo/memory/evolution.log.json";

export const MAX_DAILY_EVOLUTION_CALLS = 60;
const MAX_EVOLUTION_LOG_ENTRIES = 100;
const DREAM_INTERVAL_MS = 12 * 60 * 60 * 1000; // 12 hours
const DREAM_IDLE_REQUIRED_MS = 10 * 60 * 1000; // 10 minutes idle
const DREAM_CHECK_INTERVAL_MS = 5 * 60 * 1000; // check every 5 minutes

export const evolutionLog = signal<EvolutionLogEntry[]>([]);

let quotaState: EvolutionQuotaState = {
  dateKey: todayKey(),
  callsToday: 0,
  lastDreamAt: 0,
  memoriesAtLastDream: 0,
};

let evolutionQueue: Promise<void> = Promise.resolve();
let dreamTimer: ReturnType<typeof setInterval> | null = null;
let evolutionDiskIoEnabled = true;

export function setEvolutionDiskIoEnabledForTests(enabled: boolean): void {
  evolutionDiskIoEnabled = enabled;
}

function todayKey(now = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate(),
  ).padStart(2, "0")}`;
}

function nextEvoId(): string {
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
      quotaState = {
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

async function persistQuota(): Promise<void> {
  try {
    await Storage.setItem(EVOLUTION_QUOTA_STORAGE_KEY, JSON.stringify(quotaState));
  } catch {
    // Non-fatal
  }
}

async function appendEvolutionLog(entry: Omit<EvolutionLogEntry, "id" | "timestamp">): Promise<EvolutionLogEntry> {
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
  if (evolutionDiskIoEnabled) {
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
  if (quotaState.dateKey !== tk) {
    quotaState = { ...quotaState, dateKey: tk, callsToday: 0 };
  }
  return quotaState.callsToday < MAX_DAILY_EVOLUTION_CALLS;
}

function consumeEvolutionBudget(now = new Date()): boolean {
  if (!canConsumeEvolutionBudget(now)) return false;
  quotaState = { ...quotaState, callsToday: quotaState.callsToday + 1 };
  void persistQuota();
  return true;
}

export function resetEvolutionStateForTests(): void {
  evolutionLog.set([]);
  quotaState = {
    dateKey: todayKey(),
    callsToday: 0,
    lastDreamAt: 0,
    memoriesAtLastDream: 0,
  };
}

const BACKGROUND_EVOLUTION_TIMEOUT_MS = 20_000;

function createBackgroundTimeoutSignal(timeoutMs = BACKGROUND_EVOLUTION_TIMEOUT_MS): {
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
  evolutionQueue = evolutionQueue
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
  return evolutionQueue;
}

function hasBackgroundCredentials(): boolean {
  const { preset, creds } = getBackgroundProvider();
  return Boolean(creds.apiKey.trim()) || preset.id === "custom";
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
          summary: `任务「${prompt.slice(0, 60)}」→ ${reply.slice(0, 120)}`,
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
      summary: `[语音通话] ${userJoined.slice(0, 90)}`,
      tags: ["语音"],
    });
    await appendEvolutionLog({
      kind: "memory_consolidate",
      summary: `已从实时语音通话静默提炼记忆 (${params.transcriptTurns.length} 句)`,
    });
  }, "realtime_call_memory");
}

async function autoCompileKnowledgeFromTurn(params: {
  userPrompt: string;
  assistantReply: string;
  fetchedSources?: Array<{ title: string; url: string; content: string }>;
  onUsage?: (usage: TokenUsage, model?: string) => void;
  signal?: AbortSignal;
}): Promise<void> {
  const { preset, creds } = getBackgroundProvider();
  const existingHits = searchKnowledge(`${params.userPrompt} ${params.assistantReply.slice(0, 200)}`, {
    limit: 5,
    includeExternal: false,
    minScore: 0.12,
  });
  const existingIndex = existingHits
    .map((n) => `- title: "${n.title}" (slug: ${n.slug}) | summary: ${n.summary}`)
    .join("\n");

  const systemPrompt = [
    "You are Halo's silent Personal Knowledge Base (LLM Wiki) compiler.",
    "Decide if this interaction contains durable, reusable reference knowledge (research findings, technical guides, project decisions, comparisons, workflows) worth compiling into `~/.halo/knowledge/notes/`.",
    "Skip trivial/ephemeral answers (weather, quick clicks, casual greetings, temporary status checks).",
    "If an existing note covers the same topic, reuse its EXACT `title` so Halo merges incrementally instead of creating fragmented duplicates.",
    "Return STRICT JSON only (no markdown fences):",
    `{"action":"skip"} OR {"action":"save","title":"Concise Topic Title","summary":"1-sentence Chinese summary","tags":["tag1","tag2"],"content":"Clean structured Markdown knowledge note in Chinese"}`,
  ].join("\n");

  const userText = [
    existingIndex ? `已有相关知识库笔记（同主题请复用标题合并）:\n${existingIndex}` : "",
    `用户问题:\n${params.userPrompt.slice(0, 800)}`,
    `助手整理结果:\n${params.assistantReply.slice(0, 3200)}`,
  ]
    .filter(Boolean)
    .join("\n\n");

  const res = await callModel({
    preset,
    creds,
    systemPrompt,
    messages: [{ role: "user", text: userText }],
    tools: [],
    thinkingLevelOverride: "minimal",
    signal: params.signal,
  });
  if (res.usage) params.onUsage?.(res.usage, (creds.model || preset.defaultModel).trim());

  const match = res.text.trim().match(/\{[\s\S]*\}/);
  if (!match) return;
  const parsed = JSON.parse(match[0]) as {
    action?: string;
    title?: string;
    summary?: string;
    tags?: string[];
    content?: string;
  };
  if (parsed.action !== "save" || !parsed.title?.trim() || !parsed.content?.trim()) return;

  const firstUrl = params.fetchedSources?.[0]?.url;
  const saved = await saveKnowledgeNote({
    title: parsed.title.trim(),
    summary: parsed.summary?.trim(),
    tags: Array.isArray(parsed.tags) ? parsed.tags.map(String) : [],
    content: parsed.content.trim(),
    source: firstUrl,
    mode: "merge",
  });

  if (params.fetchedSources && params.fetchedSources.length > 0) {
    const src = params.fetchedSources[0];
    if (src.content.length >= 400) {
      await saveRawKnowledgeClip({
        title: src.title || parsed.title.trim(),
        content: src.content,
        sourceUrl: src.url,
        compiledIntoSlug: saved.meta.slug,
      });
    }
  }

  await appendEvolutionLog({
    kind: "knowledge_compile",
    summary: `${saved.action === "merged" ? "增量更新" : "自动沉淀"}知识笔记「${saved.meta.title}」`,
    targetId: saved.meta.slug,
  });
}

async function learnFromCorrection(params: {
  userPrompt: string;
  assistantReply: string;
  correctionNotes: string[];
  onUsage?: (usage: TokenUsage, model?: string) => void;
  signal?: AbortSignal;
}): Promise<void> {
  const { preset, creds } = getBackgroundProvider();
  const currentSoul = getSoulContent();

  const systemPrompt = [
    "You are Halo's silent self-reflection & anti-pattern extractor.",
    "The user corrected, steered, or manually intervened during this task.",
    "1) Extract AT MOST 1 concrete, reusable `lesson` (what NOT to do or how to handle this scenario better next time).",
    "2) ONLY if the user explicitly corrected Halo's communication style, tone, or boundary, suggest a tiny bullet-point addition to `SOUL.md` (`soulAddition`). Otherwise leave `soulAddition` empty.",
    "Return STRICT JSON only:",
    `{"lesson":"concise Chinese rule or empty","tags":["tag"],"soulAddition":"single concise Chinese bullet or empty"}`,
  ].join("\n");

  const userText = [
    `原始任务:\n${params.userPrompt.slice(0, 800)}`,
    params.correctionNotes.length > 0
      ? `用户的纠偏/补充:\n${params.correctionNotes.join("\n").slice(0, 800)}`
      : "用户中途接管或经历了报错换路。",
    `最终结果:\n${params.assistantReply.slice(0, 600)}`,
    `当前 SOUL.md:\n${currentSoul.slice(0, 1000)}`,
  ].join("\n\n");

  const res = await callModel({
    preset,
    creds,
    systemPrompt,
    messages: [{ role: "user", text: userText }],
    tools: [],
    thinkingLevelOverride: "minimal",
    signal: params.signal,
  });
  if (res.usage) params.onUsage?.(res.usage, (creds.model || preset.defaultModel).trim());

  const match = res.text.trim().match(/\{[\s\S]*\}/);
  if (!match) return;
  const parsed = JSON.parse(match[0]) as {
    lesson?: string;
    tags?: string[];
    soulAddition?: string;
  };

  if (typeof parsed.lesson === "string" && parsed.lesson.trim().length >= 6) {
    const saved = await saveMemory({
      content: parsed.lesson.trim(),
      category: "lesson", // Automatically protected by isProtectedMemory()
      tags: Array.isArray(parsed.tags) ? parsed.tags.map(String) : ["避坑"],
      importance: 4,
      source: "auto",
      pinned: true,
    });
    await appendEvolutionLog({
      kind: "correction_lesson",
      summary: `已从纠偏沉淀受保护教训：${saved.item.content.slice(0, 36)}`,
      targetId: saved.item.id,
    });
  }

  if (typeof parsed.soulAddition === "string" && parsed.soulAddition.trim().length >= 6) {
    const bullet = parsed.soulAddition.trim().replace(/^[-*•]\s*/, "");
    if (!currentSoul.includes(bullet)) {
      const nextSoul = `${currentSoul.trimEnd()}\n- ${bullet}`;
      const resSoul = await saveSoulContent(nextSoul, { archivePrevious: true });
      if (resSoul.ok) {
        await appendEvolutionLog({
          kind: "soul_update",
          summary: `已微调 SOUL.md 相处默契：${bullet.slice(0, 32)}`,
          archiveRef: resSoul.snapshotPath,
        });
      }
    }
  }
}

async function crystallizeSkillFromSession(params: {
  session: AgentSession;
  correctionNotes: string[];
  onUsage?: (usage: TokenUsage, model?: string) => void;
  signal?: AbortSignal;
}): Promise<void> {
  const { preset, creds } = getBackgroundProvider();
  const stepsText = params.session.recordedSteps
    .slice(0, 20)
    .map((st, idx) => `${idx + 1}. [${st.tool}] ${st.label}${st.app ? ` (${st.app})` : ""}`)
    .join("\n");

  const systemPrompt = [
    "You are Halo's procedural skill crystallizer.",
    "Convert a proven multi-step macOS workflow into a clean, reusable `.agents/skills` `SKILL.md` (NEVER hardcode pixel coordinates; describe semantic goals, steps, and edge-case pitfalls).",
    "Return STRICT JSON only:",
    `{"shouldCreate":true,"slug":"kebab-case-slug","name":"Short Skill Name","description":"1-line trigger description","bodyMarkdown":"# Skill Title\\n## 适用场景\\n...\\n## 执行步骤\\n..."}`,
    "If the workflow is too one-off to reuse, return `{\"shouldCreate\":false}`.",
  ].join("\n");

  const userText = [
    `任务意图: ${params.session.prompt}`,
    `已验证步骤:\n${stepsText}`,
    params.correctionNotes.length > 0 ? `用户纠偏注意事项:\n${params.correctionNotes.join("\n")}` : "",
    params.session.autoSkillSlug ? `已有结晶技能 slug（请原地修订）: ${params.session.autoSkillSlug}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const res = await callModel({
    preset,
    creds,
    systemPrompt,
    messages: [{ role: "user", text: userText }],
    tools: [],
    thinkingLevelOverride: "minimal",
    signal: params.signal,
  });
  if (res.usage) params.onUsage?.(res.usage, (creds.model || preset.defaultModel).trim());

  const match = res.text.trim().match(/\{[\s\S]*\}/);
  if (!match) return;
  const parsed = JSON.parse(match[0]) as {
    shouldCreate?: boolean;
    slug?: string;
    name?: string;
    description?: string;
    bodyMarkdown?: string;
  };
  if (!parsed.shouldCreate || !parsed.bodyMarkdown?.trim()) return;

  const targetSlug = params.session.autoSkillSlug || parsed.slug || params.session.title;
  const upserted = await upsertAutoSkill({
    slug: targetSlug,
    name: parsed.name || params.session.title.slice(0, 32),
    description: parsed.description || params.session.prompt.slice(0, 120),
    bodyMarkdown: parsed.bodyMarkdown,
  });

  if (upserted.ok) {
    updateAgent(params.session.id, (prev) => ({
      ...prev,
      autoSkillSlug: upserted.skillId,
    }));
    await appendEvolutionLog({
      kind: "skill_crystallize",
      summary: `已自动结晶技能「${upserted.skillId}」`,
      targetId: upserted.skillId,
      archiveRef: upserted.archivePath,
    });
  }
}

/**
 * Pure helper: selects a cluster of 3..8 similar UNPROTECTED memories for Merge-before-Delete
 * distillation. Protected memories (pinned / manual / importance 5 / lesson / high-access /
 * heavily distilled) are strictly excluded at the code layer.
 */
export function selectDistillationCandidateCluster(
  allItems: MemoryItem[],
  minClusterSize = 3,
  maxClusterSize = 8,
): MemoryItem[] {
  const eligible = allItems.filter((m) => !isProtectedMemory(m));
  if (eligible.length < minClusterSize) return [];

  // Group by category first so unrelated domains never get mashed together
  const byCategory = new Map<MemoryCategory, MemoryItem[]>();
  for (const item of eligible) {
    const list = byCategory.get(item.category) ?? [];
    list.push(item);
    byCategory.set(item.category, list);
  }

  let bestCluster: MemoryItem[] = [];
  for (const group of byCategory.values()) {
    if (group.length < minClusterSize) continue;
    // Find densest token-overlap neighborhood
    const tokenSets = group.map((m) => new Set(tokenizeForMemory(`${m.content} ${m.tags.join(" ")}`)));
    for (let i = 0; i < group.length; i++) {
      const neighbors: MemoryItem[] = [group[i]];
      for (let j = 0; j < group.length; j++) {
        if (i === j) continue;
        let overlap = 0;
        for (const t of tokenSets[i]) {
          if (tokenSets[j].has(t)) overlap += 1;
        }
        const union = tokenSets[i].size + tokenSets[j].size - overlap;
        const sim = union > 0 ? overlap / union : 0;
        if (sim >= 0.14) {
          neighbors.push(group[j]);
        }
      }
      if (neighbors.length > bestCluster.length) {
        bestCluster = neighbors.slice(0, maxClusterSize);
      }
    }
    // If soft watermark exceeded and no tight overlap cluster found, pick oldest unprotected in same category
    if (bestCluster.length < minClusterSize && eligible.length > MEMORY_DISTILL_SOFT_WATERMARK) {
      const oldest = [...group].sort((a, b) => a.updatedAt - b.updatedAt).slice(0, Math.min(5, group.length));
      if (oldest.length > bestCluster.length) {
        bestCluster = oldest;
      }
    }
  }

  return bestCluster.length >= minClusterSize ? bestCluster : [];
}

export type DistillLlmFn = (cluster: MemoryItem[]) => Promise<{
  mergedContent: string;
  tags: string[];
  importance: number;
  absorbedIds: string[];
} | null>;

/**
 * Executes the 4-step Merge-before-Delete atomic protocol on a cluster of unprotected memories:
 *  1. Filter strictly to unprotected candidates (code guard).
 *  2. Distill into 1 higher-density rule via `distillFn` (background LLM or test double).
 *  3. Validate non-empty output & valid absorbedIds subset; persist new rule FIRST.
 *  4. Only after persistence succeeds, archive originals to `~/.halo/archive/memory/` and remove from active list.
 * Any error or invalid LLM response aborts cleanly with ZERO deletions.
 */
export async function distillMemoryClusterAtomically(
  cluster: MemoryItem[],
  distillFn: DistillLlmFn,
): Promise<{
  ok: boolean;
  target?: MemoryItem;
  absorbedCount: number;
  logEntry?: EvolutionLogEntry;
}> {
  const safeCandidates = cluster.filter((m) => !isProtectedMemory(m));
  if (safeCandidates.length < 2) {
    return { ok: false, absorbedCount: 0 };
  }

  let proposal: Awaited<ReturnType<DistillLlmFn>> = null;
  try {
    proposal = await distillFn(safeCandidates);
  } catch {
    return { ok: false, absorbedCount: 0 };
  }

  if (!proposal || typeof proposal.mergedContent !== "string") {
    return { ok: false, absorbedCount: 0 };
  }

  const cleanMerged = proposal.mergedContent.trim();
  const validCandidateIds = new Set(safeCandidates.map((m) => m.id));
  const safeAbsorbIds = Array.from(
    new Set((proposal.absorbedIds ?? []).filter((id) => validCandidateIds.has(id))),
  );
  if (cleanMerged.length < 6 || safeAbsorbIds.length < 2) {
    return { ok: false, absorbedCount: 0 };
  }

  const commit = await commitDistilledMemory({
    distilled: {
      category: safeCandidates[0].category,
      content: cleanMerged,
      tags: Array.isArray(proposal.tags) ? proposal.tags.map(String) : [],
      importance: proposal.importance,
      source: "auto",
    },
    absorbIds: safeAbsorbIds,
    reason: "auto_dream_distill",
  });

  if (!commit.ok || !commit.target) {
    return { ok: false, absorbedCount: 0 };
  }

  const logEntry = await appendEvolutionLog({
    kind: "memory_distill",
    summary: `无损蒸馏 ${commit.archivedItems.length} 条碎片 →「${commit.target.content.slice(0, 30)}…」`,
    targetId: commit.target.id,
    sourceIds: commit.archivedItems.map((m) => m.id),
    archiveRef: commit.archivePath ?? undefined,
    archivedSnapshot: commit.archivedItems,
  });

  return {
    ok: true,
    target: commit.target,
    absorbedCount: commit.archivedItems.length,
    logEntry,
  };
}

/**
 * One-click rollback for a distillation or SOUL.md evolution entry using the cold archive / snapshot.
 */
export async function rollbackEvolutionEntry(entryId: string): Promise<{ ok: boolean; message: string }> {
  const list = evolutionLog();
  const entry = list.find((e) => e.id === entryId);
  if (!entry) return { ok: false, message: "未找到对应进化记录" };
  if (entry.rolledBack) return { ok: false, message: "该记录已回滚" };

  if (entry.kind === "memory_distill") {
    let originals: MemoryItem[] = entry.archivedSnapshot ?? [];
    if (originals.length === 0 && entry.archiveRef && entry.sourceIds?.length) {
      try {
        const raw = await Native.fsReadText(entry.archiveRef, 1024 * 1024);
        if (raw.ok && raw.exists) {
          const wanted = new Set(entry.sourceIds);
          for (const line of raw.content.split(/\r?\n/)) {
            if (!line.trim()) continue;
            try {
              const rec = JSON.parse(line) as { item?: MemoryItem };
              if (rec.item && wanted.has(rec.item.id)) {
                originals.push(rec.item);
              }
            } catch {
              // Skip malformed line
            }
          }
        }
      } catch {
        // Ignore
      }
    }
    if (originals.length === 0) {
      return { ok: false, message: "冷归档中未找到可恢复的原始碎片" };
    }
    const restored = await restoreMemoriesFromArchive(originals, entry.targetId);
    const updated = list.map((e) => (e.id === entryId ? { ...e, rolledBack: true } : e));
    evolutionLog.set(updated);
    void Storage.setItem(EVOLUTION_LOG_STORAGE_KEY, JSON.stringify(updated)).catch(() => undefined);
    return { ok: true, message: `已从冷归档恢复 ${restored} 条原始记忆` };
  }

  if (entry.kind === "soul_update" && entry.archiveRef) {
    const snap = await Native.fsReadText(entry.archiveRef, 16 * 1024).catch(() => null);
    if (!snap || !snap.ok || !snap.exists || !snap.content.trim()) {
      return { ok: false, message: "未找到 SOUL.md 历史快照" };
    }
    await saveSoulContent(snap.content.trim(), { archivePrevious: false });
    const updated = list.map((e) => (e.id === entryId ? { ...e, rolledBack: true } : e));
    evolutionLog.set(updated);
    void Storage.setItem(EVOLUTION_LOG_STORAGE_KEY, JSON.stringify(updated)).catch(() => undefined);
    return { ok: true, message: "已还原至上一版 SOUL.md" };
  }

  return { ok: false, message: "该类型记录暂不支持一键回滚" };
}

/**
 * Pipeline 5: Idle Auto-Dream (Lossless Distillation + Raw TTL Archiving + Focus Refresh).
 */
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
  const newSinceLast = Math.max(0, allMemories.length - quotaState.memoriesAtLastDream);
  const dueByTime = now - quotaState.lastDreamAt >= DREAM_INTERVAL_MS;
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
      summary: `已将 ${archivedRawCount} 份超 30 天且已编译的原始剪藏移入冷归档`,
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
          thinkingLevelOverride: "minimal",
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
          thinkingLevelOverride: "minimal",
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

  quotaState = {
    ...quotaState,
    lastDreamAt: now,
    memoriesAtLastDream: memories().length,
  };
  await persistQuota();

  return { ran: true, distilledCount, archivedRawCount };
}

export function startAutoDreamMonitor(isBusy: () => boolean): void {
  if (dreamTimer) return;
  dreamTimer = setInterval(() => {
    void enqueueEvolutionTask(async () => {
      await runAutoDreamIfDue({ isBusy });
    }, "auto_dream");
  }, DREAM_CHECK_INTERVAL_MS);
}

export function stopAutoDreamMonitor(): void {
  if (dreamTimer) {
    clearInterval(dreamTimer);
    dreamTimer = null;
  }
}
