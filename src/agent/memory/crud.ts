import { callModel, type TokenUsage } from "../../llm/protocol";
import { getBackgroundProvider, hasCredentialsAuth, isProviderUsingOAuth, saveSettings, settings, type ProviderCredentials, type ProviderPreset } from "../../llm/providers";
import { Native } from "../../native";
import { clampImportance, nextMemoryId, normalizeCategory } from "./markdown";
import { flashMemoryHint, getSoulContent, memoryDiskIoEnabled, memories, memoryProfile, recentMemoryHint, persistMemories, persistProfile, scheduleMemoryDiskSync, soulContent, syncMemoryFilesToDisk } from "./storage";
import { ARCHIVE_MEMORY_DIR, DAILY_DIR_PATH, HARD_SAFETY_MEMORY_CAP, isProtectedMemory, MEMORY_CATEGORIES, type MemoryCategory, type MemoryItem, type MemoryProfile } from "./types";

import { jaccardSimilarity, searchMemories, tokenizeForMemory } from "./recall";

export async function saveMemory(input: {
  content: string;
  category?: MemoryCategory;
  tags?: string[];
  importance?: number;
  source?: "auto" | "explicit" | "manual";
  pinned?: boolean;
  mergedFromCount?: number;
}): Promise<{ item: MemoryItem; action: "added" | "updated" }> {
  const cleanContent = input.content.trim().slice(0, 420);
  if (!cleanContent) {
    throw new Error("记忆内容不能为空");
  }
  const category = normalizeCategory(input.category);
  const importance = clampImportance(input.importance, input.source === "explicit" ? 4 : 3);
  const tags = Array.from(
    new Set(
      (input.tags ?? [])
        .map((t) => String(t).trim().slice(0, 24))
        .filter(Boolean),
    ),
  ).slice(0, 6);
  const now = Date.now();

  const existing = memories();
  const newTokens = tokenizeForMemory(cleanContent);

  // Deduplicate / merge if very similar memory already exists
  let dupIdx = -1;
  let bestSim = 0;
  for (let i = 0; i < existing.length; i++) {
    const sim = jaccardSimilarity(newTokens, tokenizeForMemory(existing[i].content));
    if (sim > bestSim) {
      bestSim = sim;
      dupIdx = i;
    }
  }

  if (dupIdx >= 0 && bestSim >= 0.62) {
    const prev = existing[dupIdx];
    const updated: MemoryItem = {
      ...prev,
      category,
      content: cleanContent,
      tags: Array.from(new Set([...prev.tags, ...tags])).slice(0, 6),
      importance: Math.max(prev.importance, importance),
      updatedAt: now,
      lastAccessedAt: now,
      accessCount: prev.accessCount + 1,
      source: input.source ?? prev.source,
      pinned: input.pinned ?? prev.pinned,
      mergedFromCount:
        typeof input.mergedFromCount === "number"
          ? Math.max(prev.mergedFromCount ?? 1, input.mergedFromCount)
          : prev.mergedFromCount,
    };
    const next = existing.map((m, idx) => (idx === dupIdx ? updated : m));
    await persistMemories(next);
    flashMemoryHint(`已更新记忆：${cleanContent.slice(0, 28)}${cleanContent.length > 28 ? "…" : ""}`);
    return { item: updated, action: "updated" };
  }

  const created: MemoryItem = {
    id: nextMemoryId(),
    category,
    content: cleanContent,
    tags,
    importance,
    createdAt: now,
    updatedAt: now,
    lastAccessedAt: now,
    accessCount: 1,
    source: input.source ?? "explicit",
    ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
    ...(typeof input.mergedFromCount === "number" && input.mergedFromCount > 1
      ? { mergedFromCount: input.mergedFromCount }
      : {}),
  };
  await persistMemories([created, ...existing]);
  flashMemoryHint(`已记住：${cleanContent.slice(0, 28)}${cleanContent.length > 28 ? "…" : ""}`);
  return { item: created, action: "added" };
}

export async function forgetMemory(idOrQuery: string): Promise<{ removedCount: number; removed: string[] }> {
  const clean = idOrQuery.trim();
  if (!clean) return { removedCount: 0, removed: [] };

  const current = memories();
  const exact = current.find((m) => m.id === clean);
  if (exact) {
    await persistMemories(current.filter((m) => m.id !== exact.id));
    flashMemoryHint(`已忘掉：${exact.content.slice(0, 24)}…`);
    return { removedCount: 1, removed: [exact.content] };
  }

  const matched = searchMemories(clean, { limit: 3, minScore: 0.16 });
  if (matched.length === 0) {
    return { removedCount: 0, removed: [] };
  }
  const dropIds = new Set(matched.map((m) => m.id));
  await persistMemories(current.filter((m) => !dropIds.has(m.id)));
  flashMemoryHint(`已遗忘 ${matched.length} 条相关记忆`);
  return { removedCount: matched.length, removed: matched.map((m) => m.content) };
}

export async function clearAllMemories(): Promise<void> {
  const prev = memories();
  if (prev.length > 0) {
    await archiveMemoryItems(prev, { reason: "user_clear_all" });
  }
  await persistMemories([]);
  flashMemoryHint("已清空活跃记忆（已备份至冷归档）");
}

export async function toggleMemoryPin(id: string): Promise<MemoryItem | null> {
  const current = memories();
  const target = current.find((m) => m.id === id);
  if (!target) return null;
  const updated: MemoryItem = {
    ...target,
    pinned: !target.pinned,
    updatedAt: Date.now(),
  };
  await persistMemories(current.map((m) => (m.id === id ? updated : m)));
  return updated;
}

/**
 * Appends archived memory items as JSONL into `~/.halo/archive/memory/consolidated-YYYY-MM.jsonl`.
 * Never loaded into active memory or prompts (zero runtime overhead), preserving full audit & rollback.
 */
export async function archiveMemoryItems(
  items: MemoryItem[],
  meta: { reason: string; targetId?: string },
): Promise<string | null> {
  if (items.length === 0) return null;
  if (!memoryDiskIoEnabled) return null;
  const now = new Date();
  const ym = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const archivePath = `${ARCHIVE_MEMORY_DIR}/consolidated-${ym}.jsonl`;
  const archivedAt = now.toISOString();
  const newLines = items.map((item) =>
    JSON.stringify({
      archivedAt,
      reason: meta.reason,
      targetId: meta.targetId,
      item,
    }),
  );
  try {
    const existing = await Native.fsReadText(archivePath, 1024 * 1024);
    const prefix = existing.ok && existing.exists && existing.content.trim() ? `${existing.content.trimEnd()}\n` : "";
    await Native.fsWriteText(archivePath, `${prefix}${newLines.join("\n")}\n`);
    return archivePath;
  } catch {
    return null;
  }
}

/**
 * Merge-before-Delete atomic commit primitive:
 *  1. Refuses to remove any protected memory (code-enforced guard).
 *  2. Refuses to remove anything unless `distilledItem` is valid and persisted FIRST.
 *  3. Archives absorbed raw fragments into `~/.halo/archive/memory/` before removing them from active store.
 */
export async function commitDistilledMemory(params: {
  distilled: Omit<MemoryItem, "id" | "createdAt" | "updatedAt" | "lastAccessedAt" | "accessCount">;
  absorbIds: string[];
  reason?: string;
}): Promise<{ ok: boolean; target?: MemoryItem; archivedItems: MemoryItem[]; archivePath?: string | null }> {
  const cleanContent = params.distilled.content.trim().slice(0, 480);
  if (cleanContent.length < 6 || params.absorbIds.length === 0) {
    return { ok: false, archivedItems: [] };
  }

  const current = memories();
  const absorbSet = new Set(params.absorbIds);
  const toAbsorb = current.filter((m) => absorbSet.has(m.id));
  if (toAbsorb.length === 0) {
    return { ok: false, archivedItems: [] };
  }

  // Hard code guard: NEVER touch protected memories during auto-distillation
  if (toAbsorb.some((m) => isProtectedMemory(m))) {
    return { ok: false, archivedItems: [] };
  }

  const now = Date.now();
  const maxImportance = toAbsorb.reduce(
    (acc, m) => Math.max(acc, m.importance),
    clampImportance(params.distilled.importance, 3),
  );
  const totalMergedCount = toAbsorb.reduce((acc, m) => acc + (m.mergedFromCount ?? 1), 0);
  const mergedTags = Array.from(
    new Set([...params.distilled.tags, ...toAbsorb.flatMap((m) => m.tags)]),
  ).slice(0, 8);

  const created: MemoryItem = {
    id: nextMemoryId(),
    category: normalizeCategory(params.distilled.category),
    content: cleanContent,
    tags: mergedTags,
    importance: maxImportance,
    createdAt: Math.min(...toAbsorb.map((m) => m.createdAt)),
    updatedAt: now,
    lastAccessedAt: now,
    accessCount: Math.max(1, ...toAbsorb.map((m) => m.accessCount)),
    source: "auto",
    mergedFromCount: Math.max(2, totalMergedCount),
  };

  // Step 1: Persist the new distilled item FIRST (Merge before Delete)
  await persistMemories([created, ...current]);
  if (!memories().some((m) => m.id === created.id)) {
    return { ok: false, archivedItems: [] };
  }

  // Step 2: Soft-archive absorbed raw fragments to `~/.halo/archive/memory/`
  const archivePath = await archiveMemoryItems(toAbsorb, {
    reason: params.reason ?? "auto_dream_distill",
    targetId: created.id,
  });

  // Step 3: Remove absorbed fragments from active store
  const nextActive = memories().filter((m) => !absorbSet.has(m.id));
  await persistMemories(nextActive);
  return { ok: true, target: created, archivedItems: toAbsorb, archivePath };
}

/**
 * Restores previously archived fragments back into active memory (rollback of a distillation batch).
 */
export async function restoreMemoriesFromArchive(
  restoredItems: MemoryItem[],
  removeTargetId?: string,
): Promise<number> {
  if (restoredItems.length === 0) return 0;
  const current = memories().filter((m) => (removeTargetId ? m.id !== removeTargetId : true));
  const byId = new Map<string, MemoryItem>();
  for (const m of current) byId.set(m.id, m);
  for (const r of restoredItems) byId.set(r.id, r);
  await persistMemories(Array.from(byId.values()));
  return restoredItems.length;
}

/**
 * Appends a concise entry to `~/.halo/memory/daily/YYYY-MM-DD.md` for longitudinal continuity
 * (raw daily logs are later rolled up into monthly summaries and soft-archived after 14 days).
 */
export async function appendDailyJournalEntry(
  entry: { summary: string; mood?: string; tags?: string[] },
  nowDate = new Date(),
): Promise<string | null> {
  const clean = entry.summary.trim().replace(/\s+/g, " ").slice(0, 320);
  if (!clean || !memoryDiskIoEnabled) return null;
  const yyyy = nowDate.getFullYear();
  const mm = String(nowDate.getMonth() + 1).padStart(2, "0");
  const dd = String(nowDate.getDate()).padStart(2, "0");
  const hh = String(nowDate.getHours()).padStart(2, "0");
  const min = String(nowDate.getMinutes()).padStart(2, "0");
  const dateKey = `${yyyy}-${mm}-${dd}`;
  const filePath = `${DAILY_DIR_PATH}/${dateKey}.md`;
  const moodPart = entry.mood?.trim() ? ` [${entry.mood.trim()}]` : "";
  const tagPart = entry.tags && entry.tags.length > 0 ? ` (${entry.tags.slice(0, 4).join(", ")})` : "";
  const line = `- ${hh}:${min}${moodPart} ${clean}${tagPart}`;

  try {
    const existing = await Native.fsReadText(filePath, 128 * 1024);
    const body =
      existing.ok && existing.exists && existing.content.trim()
        ? `${existing.content.trimEnd()}\n${line}\n`
        : `# ${dateKey} Halo 交互脉络\n\n${line}\n`;
    await Native.fsWriteText(filePath, body);
    return filePath;
  } catch {
    return null;
  }
}

export async function updateMemoryProfile(patch: Partial<MemoryProfile>): Promise<MemoryProfile> {
  const prev = memoryProfile();
  const next: MemoryProfile = {
    ...prev,
    ...patch,
    updatedAt: Date.now(),
  };
  await persistProfile(next);
  if (patch.preferredName && patch.preferredName !== prev.preferredName) {
    flashMemoryHint(`以后就叫你「${patch.preferredName}」啦`);
  }
  return next;
}

export function setMemoryEnabled(enabled: boolean): void {
  const s = settings();
  void saveSettings({ ...s, memoryEnabled: enabled });
}

export function setMemoryAutoExtract(enabled: boolean): void {
  const s = settings();
  void saveSettings({ ...s, memoryAutoExtract: enabled });
}

export async function openMemoryFolder(): Promise<void> {
  try {
    await syncMemoryFilesToDisk(memories(), memoryProfile());
    const { haloDir } = await Native.fsHomeDir();
    await Native.openTarget({ path: `${haloDir}/memory` });
  } catch (err) {
    console.warn("Failed to open memory folder:", err);
  }
}

export async function openSoulFile(): Promise<void> {
  try {
    await syncMemoryFilesToDisk(memories(), memoryProfile());
    const { haloDir } = await Native.fsHomeDir();
    await Native.openTarget({ path: `${haloDir}/memory/SOUL.md` });
  } catch (err) {
    console.warn("Failed to open SOUL.md:", err);
  }
}

export async function openArchiveFolder(): Promise<void> {
  try {
    const readmePath = "~/.halo/archive/README.md";
    const check = await Native.fsReadText(readmePath, 1024);
    if (!check.exists) {
      await Native.fsWriteText(
        readmePath,
        "# Halo Cold Archive\n\n这里保存被蒸馏合并后的原始记忆碎片、超期日流水与历史快照。冷归档不进入活跃检索，仅供追溯与回滚。\n",
      );
    }
    const { haloDir } = await Native.fsHomeDir();
    await Native.openTarget({ path: `${haloDir}/archive` });
  } catch (err) {
    console.warn("Failed to open archive folder:", err);
  }
}

/**
 * Builds the System Prompt injection combining Companion Soul, Core Profile (`PROFILE.md`),
 * and automatically recalled Top-K relevant memories for the current user prompt.
 */
