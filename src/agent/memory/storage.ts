export const MEMORIES_STORAGE_KEY = "halo.memory.items.v1";
export const PROFILE_STORAGE_KEY = "halo.memory.profile.v1";
export const SOUL_STORAGE_KEY = "halo.memory.soul.v1";
import { signal, Storage } from "nsh";
import { saveSettings, settings } from "../../llm/providers";
import { Native } from "../../native";
import { clampImportance, defaultProfile, DEFAULT_SOUL_MD, nextMemoryId, normalizeCategory, renderMemoriesMarkdown, renderProfileMarkdown } from "./markdown";
import { archiveMemoryItems } from "./recall";
import { ARCHIVE_MEMORY_DIR, ARCHIVE_SOUL_DIR, DAILY_DIR_PATH, HARD_SAFETY_MEMORY_CAP, isProtectedMemory, MEMORIES_JSON_PATH, MEMORY_DISTILL_SOFT_WATERMARK, MEMORY_MD_PATH, PROFILE_MD_PATH, SOUL_MD_PATH, type MemoryItem, type MemoryProfile } from "./types";

export const memories = signal<MemoryItem[]>([]);
export const memoryProfile = signal<MemoryProfile>(defaultProfile());
export const soulContent = signal<string>("");
/** Subtle recent memory whisper shown briefly in UI when Halo remembers something new. */
export const recentMemoryHint = signal<string | null>(null);

let hintTimer: ReturnType<typeof setTimeout> | null = null;

export function flashMemoryHint(text: string): void {
  recentMemoryHint.set(text);
  if (hintTimer) clearTimeout(hintTimer);
  hintTimer = setTimeout(() => {
    if (recentMemoryHint() === text) {
      recentMemoryHint.set(null);
    }
  }, 6_500);
}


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
  notifyMemoryPersisted();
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
export let memoryDiskIoEnabled = true;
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

export async function writeMemoryFilesNow(items: MemoryItem[], profile: MemoryProfile): Promise<void> {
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

export function scheduleMemoryDiskSync(): void {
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

export async function syncMemoryFilesToDisk(items: MemoryItem[], profile: MemoryProfile): Promise<void> {
  if (diskSyncTimer) {
    clearTimeout(diskSyncTimer);
    diskSyncTimer = null;
  }
  diskSyncChain = diskSyncChain
    .then(() => writeMemoryFilesNow(items, profile))
    .catch(() => undefined);
  await diskSyncChain;
}

const memoryPersistedListeners = new Set<() => void>();

export function onMemoryPersisted(fn: () => void): () => void {
  memoryPersistedListeners.add(fn);
  return () => {
    memoryPersistedListeners.delete(fn);
  };
}

function notifyMemoryPersisted(): void {
  for (const fn of memoryPersistedListeners) {
    try {
      fn();
    } catch {
      // Non-fatal listener failure
    }
  }
}

export async function persistMemories(items: MemoryItem[]): Promise<void> {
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
  notifyMemoryPersisted();
  if (!memoryDiskIoEnabled) return;
  try {
    await Storage.setItem(MEMORIES_STORAGE_KEY, JSON.stringify(bounded));
  } catch (err) {
    console.warn("Failed to persist memories:", err);
  }
  scheduleMemoryDiskSync();
}

export async function persistProfile(profile: MemoryProfile): Promise<void> {
  memoryProfile.set(profile);
  notifyMemoryPersisted();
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
