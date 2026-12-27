import { callModel, type TokenUsage } from "../../../llm/protocol";
import { Storage } from "nsh";
import { Native } from "../../../native";
import { upsertAutoSkill } from "../../tools/skills";
import { updateAgent, type AgentSession } from "../sessions";
import { getBackgroundProvider, hasCredentialsAuth, isProviderUsingOAuth, settings } from "../../../llm/providers";
import { saveKnowledgeNote, saveRawKnowledgeClip, searchKnowledge } from "../knowledge";
import { commitDistilledMemory, getSoulContent, memories, MEMORY_DISTILL_SOFT_WATERMARK, restoreMemoriesFromArchive, saveMemory, saveSoulContent, tokenizeForMemory, type MemoryCategory, type MemoryItem } from "../";
import { isProtectedMemory } from "../types";
import { appendEvolutionLog, canConsumeEvolutionBudget, consumeEvolutionBudget, createBackgroundTimeoutSignal } from "./monitor";
import { EVOLUTION_LOG_STORAGE_KEY, evolutionLog, type EvolutionLogEntry } from "./types";

export async function autoCompileKnowledgeFromTurn(params: {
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

export async function learnFromCorrection(params: {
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

export async function crystallizeSkillFromSession(params: {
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
  const entry = list.find((e: EvolutionLogEntry) => e.id === entryId);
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
    const updated = list.map((e: EvolutionLogEntry) => (e.id === entryId ? { ...e, rolledBack: true } : e));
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
    const updated = list.map((e: EvolutionLogEntry) => (e.id === entryId ? { ...e, rolledBack: true } : e));
    evolutionLog.set(updated);
    void Storage.setItem(EVOLUTION_LOG_STORAGE_KEY, JSON.stringify(updated)).catch(() => undefined);
    return { ok: true, message: "已还原至上一版 SOUL.md" };
  }

  return { ok: false, message: "该类型记录暂不支持一键回滚" };
}

/**
 * Pipeline 5: Idle Auto-Dream (Lossless Distillation + Raw TTL Archiving + Focus Refresh).
 */
