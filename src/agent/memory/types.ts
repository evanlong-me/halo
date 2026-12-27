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

export const HARD_SAFETY_MEMORY_CAP = 2000;

export const PROFILE_MD_PATH = "~/.halo/memory/PROFILE.md";
export const MEMORY_MD_PATH = "~/.halo/memory/MEMORY.md";
export const MEMORIES_JSON_PATH = "~/.halo/memory/memories.json";
export const SOUL_MD_PATH = "~/.halo/memory/SOUL.md";
export const DAILY_DIR_PATH = "~/.halo/memory/daily";
export const ARCHIVE_MEMORY_DIR = "~/.halo/archive/memory";
export const ARCHIVE_SOUL_DIR = "~/.halo/archive/memory/soul-history";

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
