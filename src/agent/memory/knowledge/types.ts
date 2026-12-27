export const KB_MANIFEST_STORAGE_KEY = "halo.knowledge.manifest.v1";
export const KB_RAW_STORAGE_KEY = "halo.knowledge.raw.v1";
export const KB_NOTES_DIR = "~/.halo/knowledge/notes";
export const KB_RAW_DIR = "~/.halo/knowledge/raw";
export const KB_INDEX_MD_PATH = "~/.halo/knowledge/_index.md";
export const KB_MANIFEST_JSON_PATH = "~/.halo/knowledge/_manifest.json";
export const KB_RAW_MANIFEST_PATH = "~/.halo/knowledge/_raw_manifest.json";
export const ARCHIVE_KB_DIR = "~/.halo/archive/knowledge";

export interface KnowledgeNoteMeta {
  slug: string;
  title: string;
  summary: string;
  tags: string[];
  sources: string[];
  createdAt: number;
  updatedAt: number;
  readCount: number;
  pinned?: boolean;
  mergedFromCount?: number;
  charCount: number;
  origin: "halo" | "external";
  filePath: string;
}

export interface RawKnowledgeClipMeta {
  id: string;
  title: string;
  filePath: string;
  sourceUrl?: string;
  compiledIntoSlug?: string;
  createdAt: number;
}



export function isProtectedKnowledgeNote(note: KnowledgeNoteMeta): boolean {
  return (
    note.origin === "external" ||
    note.pinned === true ||
    note.readCount >= 5 ||
    (note.mergedFromCount ?? 0) >= 3
  );
}

export function slugifyKnowledgeTitle(title: string): string {
  const trimmed = title.trim().toLowerCase();
  const cleaned = trimmed
    .replace(/[^\p{L}\p{N}\u4e00-\u9fff]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  if (cleaned) return cleaned;
  return `note-${Date.now().toString(36)}`;
}



