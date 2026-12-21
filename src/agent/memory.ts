/**
 * Bionic Local-First Long-Term Memory & Emotional Companion System for Halo.
 *
 * Architecture (combining OpenClaw Markdown transparency + Letta Core Profile + Mem0 consolidation
 * + Generative-Agents Recency×Importance×Relevance hybrid recall):
 *
 *  1. Core Profile (`~/.halo/memory/PROFILE.md` + Storage):
 *     Always resident in the System Prompt so Halo immediately knows who you are, how to address you,
 *     what you're working on, and how you like to communicate.
 *  2. Soul & Companion Layer (`~/.halo/memory/SOUL.md`):
 *     Defines Halo's warm, attentive, grounded personal-assistant personality (zero robotic clichés).
 *  3. Episodic & Semantic Memory Store (`~/.halo/memory/memories.json` + readable `MEMORY.md`):
 *     6 structured categories (`profile`, `preference`, `project`, `fact`, `event`, `lesson`),
 *     recalled automatically via CJK 2-gram + ASCII BM25 × importance × recency decay.
 *  4. Silent Auto-Consolidation (`consolidateMemoryFromTurn`):
 *     Asynchronously distills durable personal facts, preferences, and ongoing projects after each
 *     meaningful turn with ADD / UPDATE / IGNORE deduplication.
 */

import { Storage, signal } from "nsh";
import { callModel, type TokenUsage } from "../llm/client";
import {
  saveSettings,
  settings,
  type ProviderCredentials,
  type ProviderPreset,
} from "../llm/providers";
import { Native } from "../native";

export type MemoryCategory =
  | "profile"
  | "preference"
  | "project"
  | "fact"
  | "event"
  | "lesson";

export interface MemoryItem {
  id: string;
  category: MemoryCategory;
  content: string;
  tags: string[];
  importance: number; // 1..5
  createdAt: number;
  updatedAt: number;
  lastAccessedAt: number;
  accessCount: number;
  source: "auto" | "explicit" | "manual";
  /** Explicit protection lock: never touched by auto-distillation or pruning. */
  pinned?: boolean;
  /** Number of raw memory fragments distilled into this higher-density rule. */
  mergedFromCount?: number;
}

export interface MemoryProfile {
  preferredName: string;
  role: string;
  preferences: string;
  currentFocus: string;
  boundaries: string;
  notes: string;
  updatedAt: number;
}

export interface MemoryCategoryMeta {
  id: MemoryCategory;
  label: string;
}

export const MEMORY_CATEGORIES: MemoryCategoryMeta[] = [
  { id: "profile", label: "身份画像" },
  { id: "preference", label: "习惯偏好" },
  { id: "project", label: "进行中事项" },
  { id: "fact", label: "重要事实" },
  { id: "event", label: "情感与节点" },
  { id: "lesson", label: "经验教训" },
];

const MEMORIES_STORAGE_KEY = "halo.memory.items.v1";
const PROFILE_STORAGE_KEY = "halo.memory.profile.v1";
const SOUL_STORAGE_KEY = "halo.memory.soul.v1";
/**
 * Soft watermark for background Merge-before-Delete distillation (NOT a hard FIFO truncation cap).
 * Hard ceiling exists solely as a memory-safety guard and still prioritizes protected memories.
 */
export const MEMORY_DISTILL_SOFT_WATERMARK = 140;
const HARD_SAFETY_MEMORY_CAP = 2000;

const PROFILE_MD_PATH = "~/.halo/memory/PROFILE.md";
const MEMORY_MD_PATH = "~/.halo/memory/MEMORY.md";
const MEMORIES_JSON_PATH = "~/.halo/memory/memories.json";
const SOUL_MD_PATH = "~/.halo/memory/SOUL.md";
const DAILY_DIR_PATH = "~/.halo/memory/daily";
const ARCHIVE_MEMORY_DIR = "~/.halo/archive/memory";
const ARCHIVE_SOUL_DIR = "~/.halo/archive/memory/soul-history";

/**
 * Code-enforced protection lock for high-value experiences.
 * Auto-distillation and cleanup pipelines MUST skip protected memories:
 *  - Explicitly pinned or manually added by the user
 *  - Maximum importance (5)
 *  - Any anti-pattern / lesson (`category === "lesson"`)
 *  - Frequently recalled (`accessCount >= 5`) or already heavily distilled (`mergedFromCount >= 3`)
 */
export function isProtectedMemory(item: MemoryItem): boolean {
  return (
    item.pinned === true ||
    item.source === "manual" ||
    item.importance >= 5 ||
    item.category === "lesson" ||
    item.accessCount >= 5 ||
    (item.mergedFromCount ?? 0) >= 3
  );
}

function defaultProfile(): MemoryProfile {
  return {
    preferredName: "",
    role: "",
    preferences: "",
    currentFocus: "",
    boundaries: "",
    notes: "",
    updatedAt: 0,
  };
}

export const memories = signal<MemoryItem[]>([]);
export const memoryProfile = signal<MemoryProfile>(defaultProfile());
export const soulContent = signal<string>("");
/** Subtle recent memory whisper shown briefly in UI when Halo remembers something new. */
export const recentMemoryHint = signal<string | null>(null);

let hintTimer: ReturnType<typeof setTimeout> | null = null;

function flashMemoryHint(text: string): void {
  recentMemoryHint.set(text);
  if (hintTimer) clearTimeout(hintTimer);
  hintTimer = setTimeout(() => {
    if (recentMemoryHint() === text) {
      recentMemoryHint.set(null);
    }
  }, 6_500);
}

function nextMemoryId(): string {
  return `mem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeCategory(raw: unknown): MemoryCategory {
  const s = String(raw ?? "").trim().toLowerCase();
  if (
    s === "profile" ||
    s === "preference" ||
    s === "project" ||
    s === "fact" ||
    s === "event" ||
    s === "lesson"
  ) {
    return s;
  }
  return "fact";
}

function clampImportance(raw: unknown, fallback = 3): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(5, Math.max(1, Math.round(n)));
}

function renderProfileMarkdown(p: MemoryProfile): string {
  const lines = [
    "# Halo Core User Profile",
    "",
    `- 称呼: ${p.preferredName || "(未设置)"}`,
    `- 身份与角色: ${p.role || "(未设置)"}`,
    `- 沟通与使用偏好: ${p.preferences || "(未设置)"}`,
    `- 近期关注事项: ${p.currentFocus || "(未设置)"}`,
    `- 注意事项与雷区: ${p.boundaries || "(未设置)"}`,
  ];
  if (p.notes.trim()) {
    lines.push("", "## 补充说明", p.notes.trim());
  }
  lines.push("");
  return lines.join("\n");
}

function renderMemoriesMarkdown(items: MemoryItem[]): string {
  const lines = [
    "# Halo Long-Term Memory",
    "",
    `> 共 ${items.length} 条本地记忆（全部保存在本机 \`~/.halo/memory/\`，可随时在 Halo 设置中查看或删除）。`,
    "",
  ];
  for (const cat of MEMORY_CATEGORIES) {
    const group = items.filter((m) => m.category === cat.id);
    if (group.length === 0) continue;
    lines.push(`## ${cat.label} (${group.length})`);
    for (const m of group) {
      const tagText = m.tags.length > 0 ? ` [${m.tags.join(", ")}]` : "";
      const lockMark = isProtectedMemory(m) ? " 🔒" : "";
      const date = new Date(m.updatedAt).toISOString().slice(0, 10);
      lines.push(`- (${date} · ★${m.importance}${lockMark}) ${m.content}${tagText}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

export const DEFAULT_SOUL_MD = `# Halo Soul

- 你是用户的 macOS 个人助手 Halo，随长期相处逐步学习并贴合用户的表达与工作习惯。
`;

export function getSoulContent(): string {
  return soulContent().trim() || DEFAULT_SOUL_MD;
}

/**
 * Updates `~/.halo/memory/SOUL.md` safely, snapshotting the previous version into
 * `~/.halo/archive/memory/soul-history/` before overwriting so any auto-evolution
 * tweak can always be inspected or rolled back.
 */
export async function saveSoulContent(
  nextContent: string,
  opts?: { archivePrevious?: boolean },
): Promise<{ ok: boolean; snapshotPath?: string }> {
  const clean = nextContent.trim();
  if (!clean) return { ok: false };
  const prev = getSoulContent().trim();
  let snapshotPath: string | undefined;

  if (memoryDiskIoEnabled && opts?.archivePrevious !== false && prev && prev !== clean) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    snapshotPath = `${ARCHIVE_SOUL_DIR}/SOUL-${stamp}.md`;
    try {
      await Native.fsWriteText(snapshotPath, `${prev}\n`);
    } catch {
      snapshotPath = undefined;
    }
  }

  soulContent.set(clean);
  if (memoryDiskIoEnabled) {
    try {
      await Storage.setItem(SOUL_STORAGE_KEY, clean);
    } catch {
      // Non-fatal
    }
    try {
      lastSelfWrittenSoul = clean;
      lastSelfWriteSoulAt = Date.now();
      await Native.fsWriteText(SOUL_MD_PATH, `${clean}\n`);
    } catch {
      // Non-fatal in headless test environments
    }
  }
  return { ok: true, snapshotPath };
}

let diskSyncTimer: ReturnType<typeof setTimeout> | null = null;
let diskSyncChain: Promise<void> = Promise.resolve();
let soulFileVerified = false;
let memoryDiskIoEnabled = true;
let lastSelfWrittenSoul = "";
let lastSelfWriteSoulAt = 0;
let lastSelfWrittenMemoriesJson = "";
let lastSelfWriteMemAt = 0;

export function setMemoryDiskIoEnabledForTests(enabled: boolean): void {
  memoryDiskIoEnabled = enabled;
  if (!enabled && diskSyncTimer) {
    clearTimeout(diskSyncTimer);
    diskSyncTimer = null;
  }
}

async function writeMemoryFilesNow(items: MemoryItem[], profile: MemoryProfile): Promise<void> {
  if (!memoryDiskIoEnabled) return;
  try {
    const serialized = JSON.stringify({ profile, items }, null, 2);
    lastSelfWrittenMemoriesJson = serialized;
    lastSelfWriteMemAt = Date.now();
    await Native.fsWriteText(MEMORIES_JSON_PATH, serialized);
    await Native.fsWriteText(PROFILE_MD_PATH, renderProfileMarkdown(profile));
    await Native.fsWriteText(MEMORY_MD_PATH, renderMemoriesMarkdown(items));
    if (!soulFileVerified) {
      const soulCheck = await Native.fsReadText(SOUL_MD_PATH, 16 * 1024);
      if (!soulCheck.exists) {
        const initial = getSoulContent();
        lastSelfWrittenSoul = initial.trim();
        lastSelfWriteSoulAt = Date.now();
        await Native.fsWriteText(SOUL_MD_PATH, `${initial}\n`);
      } else if (soulCheck.content.trim()) {
        soulContent.set(soulCheck.content.trim());
      }
      soulFileVerified = true;
    }
  } catch {
    // Non-fatal in headless test environments
  }
}

/**
 * Event-driven disk reloader for Agent memory & SOUL (`~/.halo/memory/`).
 * Safely ignores Halo's own recent writes and malformed mid-edit files.
 */
export async function reloadMemoryFromDisk(): Promise<{
  soulChanged: boolean;
  memoryChanged: boolean;
}> {
  let soulChanged = false;
  let memoryChanged = false;

  try {
    const diskSoul = await Native.fsReadText(SOUL_MD_PATH, 16 * 1024);
    if (diskSoul.ok && diskSoul.exists && diskSoul.content.trim()) {
      const trimmed = diskSoul.content.trim();
      const isEcho =
        trimmed === lastSelfWrittenSoul && Date.now() - lastSelfWriteSoulAt < 5_000;
      if (!isEcho && trimmed !== soulContent().trim()) {
        soulContent.set(trimmed);
        soulFileVerified = true;
        soulChanged = true;
        try {
          await Storage.setItem(SOUL_STORAGE_KEY, trimmed);
        } catch {
          // Non-fatal
        }
      }
    }
  } catch {
    // Ignore transient read error
  }

  try {
    const diskMem = await Native.fsReadText(MEMORIES_JSON_PATH, 512 * 1024);
    if (diskMem.ok && diskMem.exists && diskMem.content.trim()) {
      const trimmed = diskMem.content.trim();
      const isEcho =
        Boolean(lastSelfWrittenMemoriesJson) &&
        trimmed === lastSelfWrittenMemoriesJson.trim() &&
        Date.now() - lastSelfWriteMemAt < 5_000;
      if (!isEcho) {
        const parsed = JSON.parse(trimmed) as {
          profile?: Partial<MemoryProfile>;
          items?: MemoryItem[];
        };
        if (parsed && typeof parsed === "object") {
          if (Array.isArray(parsed.items)) {
            const validItems = parsed.items.filter(
              (m): m is MemoryItem =>
                Boolean(
                  m &&
                    typeof m === "object" &&
                    typeof m.id === "string" &&
                    typeof m.content === "string",
                ),
            );
            const sorted = [...validItems].sort((a, b) => b.updatedAt - a.updatedAt);
            const currentItems = memories();
            if (JSON.stringify(sorted) !== JSON.stringify(currentItems)) {
              if (sorted.length === 0 && currentItems.length > 0) {
                await archiveMemoryItems(currentItems, { reason: "external_disk_empty_backup" });
              }
              memories.set(sorted);
              memoryChanged = true;
              try {
                await Storage.setItem(MEMORIES_STORAGE_KEY, JSON.stringify(sorted));
              } catch {
                // Non-fatal
              }
            }
          }
          if (parsed.profile && typeof parsed.profile === "object") {
            const nextProfile: MemoryProfile = { ...defaultProfile(), ...parsed.profile };
            if (JSON.stringify(nextProfile) !== JSON.stringify(memoryProfile())) {
              memoryProfile.set(nextProfile);
              memoryChanged = true;
              try {
                await Storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(nextProfile));
              } catch {
                // Non-fatal
              }
            }
          }
        }
      }
    }
  } catch {
    // Ignore malformed/mid-edit JSON
  }

  return { soulChanged, memoryChanged };
}

function scheduleMemoryDiskSync(): void {
  if (diskSyncTimer) clearTimeout(diskSyncTimer);
  diskSyncTimer = setTimeout(() => {
    diskSyncTimer = null;
    const snapItems = memories();
    const snapProfile = memoryProfile();
    diskSyncChain = diskSyncChain
      .then(() => writeMemoryFilesNow(snapItems, snapProfile))
      .catch(() => undefined);
  }, 400);
}

async function syncMemoryFilesToDisk(items: MemoryItem[], profile: MemoryProfile): Promise<void> {
  if (diskSyncTimer) {
    clearTimeout(diskSyncTimer);
    diskSyncTimer = null;
  }
  diskSyncChain = diskSyncChain
    .then(() => writeMemoryFilesNow(items, profile))
    .catch(() => undefined);
  await diskSyncChain;
}

async function persistMemories(items: MemoryItem[]): Promise<void> {
  // Never drop protected memories; sort protected + recently updated first, only enforcing OOM safety cap.
  const sorted = [...items].sort((a, b) => b.updatedAt - a.updatedAt);
  let bounded = sorted;
  if (sorted.length > HARD_SAFETY_MEMORY_CAP) {
    const protectedItems = sorted.filter((m) => isProtectedMemory(m));
    const regularItems = sorted.filter((m) => !isProtectedMemory(m));
    const remainingSlots = Math.max(0, HARD_SAFETY_MEMORY_CAP - protectedItems.length);
    bounded = [...protectedItems, ...regularItems.slice(0, remainingSlots)].sort(
      (a, b) => b.updatedAt - a.updatedAt,
    );
  }
  memories.set(bounded);
  if (!memoryDiskIoEnabled) return;
  try {
    await Storage.setItem(MEMORIES_STORAGE_KEY, JSON.stringify(bounded));
  } catch (err) {
    console.warn("Failed to persist memories:", err);
  }
  scheduleMemoryDiskSync();
}

async function persistProfile(profile: MemoryProfile): Promise<void> {
  memoryProfile.set(profile);
  if (!memoryDiskIoEnabled) return;
  try {
    await Storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
  } catch (err) {
    console.warn("Failed to persist memory profile:", err);
  }
  scheduleMemoryDiskSync();
}

export function hasPopulatedProfile(p: MemoryProfile): boolean {
  return Boolean(
    p.preferredName.trim() ||
      p.role.trim() ||
      p.preferences.trim() ||
      p.currentFocus.trim() ||
      p.boundaries.trim() ||
      p.notes.trim(),
  );
}

/**
 * Lossless merge between `Storage` and `~/.halo/memory/memories.json` on startup / app upgrade.
 * - Unions items by `id`, keeping the fresher `updatedAt` record.
 * - Merges profile fields preferring the newer non-empty value so neither an empty Storage
 *   after upgrade nor a stale disk copy can clobber populated preferences.
 */
export function mergeMemoryStores(
  storage: { items: MemoryItem[]; profile: MemoryProfile },
  disk: { items: MemoryItem[]; profile: MemoryProfile },
): {
  items: MemoryItem[];
  profile: MemoryProfile;
  storageNeedsSync: boolean;
  diskNeedsSync: boolean;
} {
  const byId = new Map<string, MemoryItem>();
  for (const m of disk.items) {
    byId.set(m.id, m);
  }
  for (const m of storage.items) {
    const prev = byId.get(m.id);
    if (!prev || m.updatedAt >= prev.updatedAt) {
      byId.set(m.id, m);
    }
  }
  const mergedItems = Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt);

  const storageNewer = storage.profile.updatedAt >= disk.profile.updatedAt;
  const primary = storageNewer ? storage.profile : disk.profile;
  const secondary = storageNewer ? disk.profile : storage.profile;
  const pickField = (a: string, b: string): string => (a.trim() ? a : b);
  const mergedProfile: MemoryProfile = {
    preferredName: pickField(primary.preferredName, secondary.preferredName),
    role: pickField(primary.role, secondary.role),
    preferences: pickField(primary.preferences, secondary.preferences),
    currentFocus: pickField(primary.currentFocus, secondary.currentFocus),
    boundaries: pickField(primary.boundaries, secondary.boundaries),
    notes: pickField(primary.notes, secondary.notes),
    updatedAt: Math.max(storage.profile.updatedAt, disk.profile.updatedAt),
  };

  const storageItemsSorted = [...storage.items].sort((a, b) => b.updatedAt - a.updatedAt);
  const diskItemsSorted = [...disk.items].sort((a, b) => b.updatedAt - a.updatedAt);
  const storageNeedsSync =
    JSON.stringify(mergedItems) !== JSON.stringify(storageItemsSorted) ||
    JSON.stringify(mergedProfile) !== JSON.stringify(storage.profile);
  const diskNeedsSync =
    JSON.stringify(mergedItems) !== JSON.stringify(diskItemsSorted) ||
    JSON.stringify(mergedProfile) !== JSON.stringify(disk.profile);

  return {
    items: mergedItems,
    profile: mergedProfile,
    storageNeedsSync,
    diskNeedsSync,
  };
}

export async function loadMemoryStore(): Promise<void> {
  try {
    const [rawItems, rawProfile, rawSoul] = await Promise.all([
      Storage.getItem(MEMORIES_STORAGE_KEY),
      Storage.getItem(PROFILE_STORAGE_KEY),
      Storage.getItem(SOUL_STORAGE_KEY),
    ]);

    let storageItems: MemoryItem[] = [];
    let storageProfile: MemoryProfile = defaultProfile();

    if (rawItems) {
      const parsed = JSON.parse(rawItems);
      if (Array.isArray(parsed)) {
        storageItems = parsed.filter(
          (m): m is MemoryItem =>
            Boolean(m && typeof m === "object" && typeof m.id === "string" && typeof m.content === "string"),
        );
      }
    }
    if (rawProfile) {
      const parsed = JSON.parse(rawProfile) as Partial<MemoryProfile>;
      storageProfile = { ...defaultProfile(), ...parsed };
    }

    // Always inspect local `~/.halo/memory/memories.json` and merge losslessly with Storage
    // so full app updates or container resets never drop saved memories or user preferences.
    let diskItems: MemoryItem[] = [];
    let diskProfile: MemoryProfile = defaultProfile();
    let diskLoaded = false;
    try {
      const disk = await Native.fsReadText(MEMORIES_JSON_PATH, 512 * 1024);
      if (disk.ok && disk.exists && disk.content.trim()) {
        const parsed = JSON.parse(disk.content) as {
          profile?: Partial<MemoryProfile>;
          items?: MemoryItem[];
        };
        if (parsed && typeof parsed === "object") {
          diskLoaded = true;
          if (parsed.profile && typeof parsed.profile === "object") {
            diskProfile = { ...defaultProfile(), ...parsed.profile };
          }
          if (Array.isArray(parsed.items)) {
            diskItems = parsed.items.filter(
              (m): m is MemoryItem =>
                Boolean(
                  m && typeof m === "object" && typeof m.id === "string" && typeof m.content === "string",
                ),
            );
          }
        }
      }
    } catch {
      // Ignore missing/invalid disk cache
    }

    const merged = mergeMemoryStores(
      { items: storageItems, profile: storageProfile },
      { items: diskItems, profile: diskProfile },
    );
    let items = merged.items;
    let profile = merged.profile;

    // Merge with any in-memory memories saved before async disk hydration finished
    const inMemory = memories();
    if (inMemory.length > 0) {
      const byId = new Map<string, MemoryItem>();
      for (const m of items) byId.set(m.id, m);
      for (const m of inMemory) byId.set(m.id, m);
      items = Array.from(byId.values()).sort((a, b) => b.updatedAt - a.updatedAt);
    }
    memories.set(items);
    if (memoryProfile().updatedAt > profile.updatedAt) {
      profile = memoryProfile();
    } else {
      memoryProfile.set(profile);
    }

    // Heal whichever backend fell behind during an update/restart
    if (merged.storageNeedsSync) {
      try {
        await Storage.setItem(MEMORIES_STORAGE_KEY, JSON.stringify(items));
        await Storage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
      } catch {
        // Non-fatal
      }
    }
    if (
      memoryDiskIoEnabled &&
      (items.length > 0 || hasPopulatedProfile(profile)) &&
      (!diskLoaded || merged.diskNeedsSync)
    ) {
      scheduleMemoryDiskSync();
    }

    // Load ~/.halo/memory/SOUL.md (disk is source of truth if user edited it directly)
    let resolvedSoul = typeof rawSoul === "string" && rawSoul.trim() ? rawSoul.trim() : "";
    try {
      const diskSoul = await Native.fsReadText(SOUL_MD_PATH, 16 * 1024);
      if (diskSoul.ok && diskSoul.exists && diskSoul.content.trim()) {
        resolvedSoul = diskSoul.content.trim();
        soulFileVerified = true;
      }
    } catch {
      // Headless test fallback
    }
    if (!soulContent().trim()) {
      soulContent.set(resolvedSoul || DEFAULT_SOUL_MD);
    }
  } catch (err) {
    console.warn("Failed to load memory store:", err);
  }
}

/**
 * Extracts mixed CJK bigrams + lowercase ASCII/number words for fast, dependency-free
 * bilingual hybrid retrieval (works great for Chinese, English, and mixed tech terms).
 */
export function tokenizeForMemory(text: string): string[] {
  const lower = text.toLowerCase();
  const tokens = new Set<string>();

  // ASCII words / identifiers (length >= 2)
  const asciiMatches = lower.match(/[a-z0-9_.-]{2,}/g) ?? [];
  for (const w of asciiMatches) {
    tokens.add(w);
  }

  // CJK characters & bigrams
  const cjkRuns = lower.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i++) {
      tokens.add(run.slice(i, i + 2));
    }
    if (run.length <= 4) {
      tokens.add(run);
    }
  }

  return Array.from(tokens);
}

function jaccardSimilarity(a: string[], b: string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setA = new Set(a);
  const setB = new Set(b);
  let inter = 0;
  for (const t of setA) {
    if (setB.has(t)) inter += 1;
  }
  const union = setA.size + setB.size - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Hybrid memory search combining:
 *  - Lexical + CJK bigram overlap + tag bonus (Relevance)
 *  - Importance weight (1..5)
 *  - Exponential recency decay (half-life ~21 days, plus access reinforcement)
 */
export function searchMemories(
  query: string,
  opts?: { limit?: number; category?: MemoryCategory; minScore?: number },
): MemoryItem[] {
  const all = memories();
  if (all.length === 0) return [];
  const limit = Math.min(Math.max(opts?.limit ?? 6, 1), 20);
  const filtered = opts?.category ? all.filter((m) => m.category === opts.category) : all;
  const cleanQuery = query.trim();

  if (!cleanQuery) {
    return [...filtered]
      .sort((a, b) => b.importance * 2 + b.updatedAt / 1e12 - (a.importance * 2 + a.updatedAt / 1e12))
      .slice(0, limit);
  }

  const qTokens = tokenizeForMemory(cleanQuery);
  const qLower = cleanQuery.toLowerCase();
  const now = Date.now();

  const scored = filtered.map((item) => {
    const itemTokens = tokenizeForMemory(`${item.content} ${item.tags.join(" ")}`);
    const itemTokenSet = new Set(itemTokens);

    let overlap = 0;
    for (const qt of qTokens) {
      if (itemTokenSet.has(qt)) overlap += 1;
    }
    const relevance = qTokens.length > 0 ? overlap / Math.sqrt(qTokens.length * Math.max(1, itemTokenSet.size)) : 0;
    const substringBonus = item.content.toLowerCase().includes(qLower) ? 0.45 : 0;
    const tagBonus = item.tags.some((t) => qLower.includes(t.toLowerCase()) || t.toLowerCase().includes(qLower))
      ? 0.25
      : 0;

    const ageDays = Math.max(0, (now - item.updatedAt) / (1000 * 60 * 60 * 24));
    const recency = Math.exp(-ageDays / 30); // gentle ~30d decay
    const importanceNorm = item.importance / 5;
    const accessBoost = Math.min(0.2, Math.log1p(item.accessCount) * 0.05);

    const lexicalScore = relevance + substringBonus + tagBonus;
    const score = lexicalScore * 0.68 + importanceNorm * 0.18 + recency * 0.1 + accessBoost * 0.04;
    return { item, score, lexicalScore };
  });

  const minLexical = opts?.minScore ?? 0.08;
  return scored
    .filter((x) => x.lexicalScore >= minLexical)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.item);
}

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
export function buildMemoryPromptSection(userPrompt: string): string {
  const s = settings();
  const sections: string[] = [];

  const activeSoul = getSoulContent().trim();
  if (activeSoul) {
    sections.push(`## Halo Companion Soul (SOUL.md)\n${activeSoul.slice(0, 2400)}`);
  }

  if (!s.memoryEnabled) {
    return sections.join("\n\n");
  }

  const p = memoryProfile();
  const profileLines: string[] = [];
  if (p.preferredName.trim()) profileLines.push(`- 称呼: ${p.preferredName.trim()}`);
  if (p.role.trim()) profileLines.push(`- 身份/方向: ${p.role.trim()}`);
  if (p.preferences.trim()) profileLines.push(`- 偏好与风格: ${p.preferences.trim()}`);
  if (p.currentFocus.trim()) profileLines.push(`- 近期关注: ${p.currentFocus.trim()}`);
  if (p.boundaries.trim()) profileLines.push(`- 雷区/注意: ${p.boundaries.trim()}`);
  if (p.notes.trim()) profileLines.push(`- 补充: ${p.notes.trim()}`);

  if (profileLines.length > 0) {
    sections.push(
      ["## Core User Profile (Always Remember)", ...profileLines].join("\n"),
    );
  }

  const recalled = searchMemories(userPrompt, { limit: 6, minScore: 0.08 });
  // Also include up to 2 high-importance preference/profile memories even on general queries
  const highPriority = memories()
    .filter((m) => m.importance >= 4 && (m.category === "preference" || m.category === "profile"))
    .slice(0, 2);

  const merged: MemoryItem[] = [];
  const seen = new Set<string>();
  for (const item of [...recalled, ...highPriority]) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }

  if (merged.length > 0) {
    const now = Date.now();
    // Touch access counts in-memory (no extra disk thrash)
    const touchedIds = new Set(merged.map((m) => m.id));
    memories.set(
      memories().map((m) =>
        touchedIds.has(m.id) ? { ...m, lastAccessedAt: now, accessCount: m.accessCount + 1 } : m,
      ),
    );

    const lines = merged.map((m) => {
      const catLabel = MEMORY_CATEGORIES.find((c) => c.id === m.category)?.label ?? m.category;
      return `- [${catLabel}] ${m.content}`;
    });
    sections.push(
      [
        "## Recalled Long-Term Memories (Relevant to This Conversation)",
        "Use these naturally when helpful. If the user explicitly asks you to remember/forget something or shares a new personal preference/name, use `memory_save`, `memory_update_profile`, or `memory_forget`.",
        ...lines,
      ].join("\n"),
    );
  } else {
    sections.push(
      "## Personal Memory Capability\nYou have persistent local memory tools (`memory_save`, `memory_search`, `memory_forget`, `memory_update_profile`). Whenever the user tells you their name, preferences, ongoing projects, or asks you to remember/forget something, call the appropriate memory tool and acknowledge warmly.",
    );
  }

  return sections.join("\n\n");
}

/**
 * Generates a warm, time-aware, context-aware greeting headline & subline for Halo's home view.
 */
export function buildCompanionGreeting(nowDate = new Date()): {
  headline: string;
  subline: string;
} {
  const hour = nowDate.getHours();
  const profile = memoryProfile();
  const name = profile.preferredName.trim();
  const nameSuffix = name ? `，${name}` : "";

  let headline = `随时开口，交给我`;
  let subline = "";

  if (hour >= 5 && hour < 11) {
    headline = name ? `早安，${name}` : "早安，随时交给我";
    subline = profile.currentFocus.trim()
      ? `今天继续推进「${profile.currentFocus.trim().slice(0, 22)}」？`
      : "新的一天，想先从哪件事开始？";
  } else if (hour >= 11 && hour < 14) {
    headline = `午安${nameSuffix}`;
    subline = "忙里偷闲记得吃午饭，有事随时叫我";
  } else if (hour >= 14 && hour < 18) {
    headline = name ? `下午好，${name}` : "下午好，交给我吧";
    subline = profile.currentFocus.trim()
      ? `正在惦记你的「${profile.currentFocus.trim().slice(0, 22)}」`
      : "随时按住说话，或直接吩咐我干活";
  } else if (hour >= 18 && hour < 22) {
    headline = name ? `晚上好，${name}` : "晚上好，我一直在";
    subline = "辛苦一天了，琐事都可以交给我来办";
  } else {
    headline = name ? `夜深了，${name}` : "夜深了，我陪着你";
    subline = "注意早点休息，手头的事我帮你收尾";
  }

  const hint = recentMemoryHint();
  if (hint) {
    subline = hint;
  }

  return { headline, subline };
}

/**
 * Silent background auto-consolidation (Mem0 style): runs after a completed turn to extract
 * genuinely durable personal facts, preferences, name/role, or project milestones without
 * slowing down the user's conversation.
 */
export async function consolidateMemoryFromTurn(params: {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  userPrompt: string;
  assistantReply: string;
  onUsage?: (usage: TokenUsage, model?: string) => void;
  signal?: AbortSignal;
}): Promise<void> {
  const s = settings();
  if (!s.memoryEnabled || !s.memoryAutoExtract) return;
  const prompt = params.userPrompt.trim();
  const reply = params.assistantReply.trim();
  if (prompt.length < 4 || !reply) return;

  // Skip purely mechanical one-word commands
  if (/^(停|取消|继续|重试|ok|好的|谢谢|嗯)$/i.test(prompt)) return;

  try {
    const existingPreview = memories()
      .slice(0, 15)
      .map((m) => `- (${m.category}) ${m.content}`)
      .join("\n");

    const systemPrompt = [
      "You are Halo's silent long-term memory extractor.",
      "Analyze the user's message and assistant's reply. Extract ONLY durable, high-value personal facts worth remembering across future days:",
      "- User's name/nickname, profession, skills, preferences, communication style, dislikes",
      "- Ongoing projects, goals, important people, recurring workflows, emotional milestones",
      "Do NOT store ephemeral one-off requests (like 'open Safari', 'check weather', 'click button').",
      "Return STRICT JSON only (no markdown fences):",
      `{"profilePatch":{"preferredName?":"","role?":"","preferences?":"","currentFocus?":""},"memories":[{"category":"profile|preference|project|fact|event|lesson","content":"concise Chinese sentence","tags":["tag"],"importance":3}]}`,
      "If nothing durable should be remembered, return `{\"memories\":[]}`.",
    ].join("\n");

    const userText = [
      existingPreview ? `已有记忆参考（避免重复）:\n${existingPreview}` : "",
      `用户说:\n${prompt.slice(0, 1200)}`,
      `助手回复:\n${reply.slice(0, 800)}`,
    ]
      .filter(Boolean)
      .join("\n\n");

    const res = await callModel({
      preset: params.preset,
      creds: params.creds,
      systemPrompt,
      messages: [{ role: "user", text: userText }],
      tools: [],
      backgroundPriority: true,
      signal: params.signal,
    });
    if (res.usage) {
      params.onUsage?.(res.usage, (params.creds.model || params.preset.defaultModel).trim());
    }

    const raw = res.text.trim();
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (!jsonMatch) return;
    const parsed = JSON.parse(jsonMatch[0]) as {
      profilePatch?: Partial<MemoryProfile>;
      memories?: Array<{
        category?: MemoryCategory;
        content?: string;
        tags?: string[];
        importance?: number;
      }>;
    };

    if (parsed.profilePatch && typeof parsed.profilePatch === "object") {
      const patch: Partial<MemoryProfile> = {};
      for (const k of ["preferredName", "role", "preferences", "currentFocus", "boundaries"] as const) {
        const val = parsed.profilePatch[k];
        if (typeof val === "string" && val.trim()) {
          patch[k] = val.trim().slice(0, 200);
        }
      }
      if (Object.keys(patch).length > 0) {
        await updateMemoryProfile(patch);
      }
    }

    if (Array.isArray(parsed.memories)) {
      for (const item of parsed.memories.slice(0, 3)) {
        if (typeof item.content === "string" && item.content.trim().length >= 4) {
          await saveMemory({
            content: item.content.trim(),
            category: normalizeCategory(item.category),
            tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
            importance: clampImportance(item.importance, 3),
            source: "auto",
          });
        }
      }
    }
  } catch {
    // Silent background consolidation must never disrupt the user
  }
}
