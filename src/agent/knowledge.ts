/**
 * Lightweight Local-First Personal Knowledge Base (LLM Wiki Paradigm) for Halo.
 *
 * Dual-track design:
 *  1. Built-in writable Wiki (`~/.halo/knowledge/`):
 *     - `_index.md`: Human-readable Markdown TOC (compatible with Obsidian & any editor)
 *     - `_manifest.json`: Compact metadata index for fast in-memory BM25 retrieval
 *     - `notes/<slug>.md`: Compiled topic notes (incremental merge instead of fragmented duplicates)
 *     - `raw/`: Optional raw web clips / captures (soft-archived to `~/.halo/archive/knowledge/` after 30d TTL)
 *  2. External Read-Only Vaults (`settings().knowledgeExternalDirs`):
 *     - Mounts existing local folders (e.g. Obsidian Vault, `~/Documents/Notes`) strictly read-only.
 *     - Unified search across built-in notes + external read-only notes with zero prompt bloat.
 */

import { Storage, signal } from "nsh";
import { settings } from "../llm/providers";
import { Native } from "../native";
import { tokenizeForMemory } from "./memory";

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

const KB_MANIFEST_STORAGE_KEY = "halo.knowledge.manifest.v1";
const KB_RAW_STORAGE_KEY = "halo.knowledge.raw.v1";

const KB_NOTES_DIR = "~/.halo/knowledge/notes";
const KB_RAW_DIR = "~/.halo/knowledge/raw";
const KB_INDEX_MD_PATH = "~/.halo/knowledge/_index.md";
const KB_MANIFEST_JSON_PATH = "~/.halo/knowledge/_manifest.json";
const KB_RAW_MANIFEST_PATH = "~/.halo/knowledge/_raw_manifest.json";
const ARCHIVE_KB_DIR = "~/.halo/archive/knowledge";

export const knowledgeNotes = signal<KnowledgeNoteMeta[]>([]);
export const externalKnowledgeNotes = signal<KnowledgeNoteMeta[]>([]);
export const rawKnowledgeClips = signal<RawKnowledgeClipMeta[]>([]);
export const knowledgeScanningExternal = signal(false);

/** In-memory note body cache (used in headless tests & fast repeated reads). */
const noteBodyCache = new Map<string, string>();

/**
 * Code-enforced protection lock for high-value knowledge notes:
 * External read-only notes, pinned notes, frequently read notes, and heavily distilled notes
 * are NEVER deleted or silently overwritten by background maintenance.
 */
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

export function getAllKnowledgeNotes(includeExternal = true): KnowledgeNoteMeta[] {
  if (!includeExternal) return knowledgeNotes();
  return [...knowledgeNotes(), ...externalKnowledgeNotes()];
}

function renderIndexMarkdown(notes: KnowledgeNoteMeta[]): string {
  const sorted = [...notes].sort((a, b) => b.updatedAt - a.updatedAt);
  const lines = [
    "# Halo Personal Knowledge Base",
    "",
    `> 共 ${sorted.length} 篇专题笔记（位于 \`~/.halo/knowledge/notes/\`，纯 Markdown 可用 Obsidian 或任意编辑器直接阅读与编辑）。`,
    "",
  ];
  for (const n of sorted) {
    const date = new Date(n.updatedAt).toISOString().slice(0, 10);
    const lock = isProtectedKnowledgeNote(n) ? " 🔒" : "";
    const tags = n.tags.length > 0 ? ` \`${n.tags.join("` `")}\`` : "";
    const summary = n.summary ? ` — ${n.summary.slice(0, 110)}` : "";
    lines.push(`- [[${n.slug}|${n.title}]] (${date}${lock})${tags}${summary}`);
  }
  lines.push("");
  return lines.join("\n");
}

function renderNoteMarkdown(meta: KnowledgeNoteMeta, body: string): string {
  const fm = [
    "---",
    `title: ${JSON.stringify(meta.title)}`,
    `slug: ${JSON.stringify(meta.slug)}`,
    `tags: ${JSON.stringify(meta.tags)}`,
    `sources: ${JSON.stringify(meta.sources)}`,
    `updatedAt: ${JSON.stringify(new Date(meta.updatedAt).toISOString())}`,
    ...(meta.pinned ? ["pinned: true"] : []),
    "---",
    "",
  ].join("\n");
  return `${fm}${body.trim()}\n`;
}

function stripNoteFrontmatter(raw: string): string {
  const trimmed = raw.trimStart();
  if (trimmed.startsWith("---\n") || trimmed.startsWith("---\r\n")) {
    const endIdx = trimmed.indexOf("\n---", 3);
    if (endIdx > 0) {
      return trimmed.slice(endIdx + 4).trim();
    }
  }
  return trimmed;
}

function deriveSummaryFromContent(content: string): string {
  const plain = stripNoteFrontmatter(content)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`>#-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.slice(0, 160);
}

let kbDiskChain: Promise<void> = Promise.resolve();
let kbDiskIoEnabled = true;
let lastSelfWrittenManifest = "";
let lastSelfWriteManifestAt = 0;

export function setKnowledgeDiskIoEnabledForTests(enabled: boolean): void {
  kbDiskIoEnabled = enabled;
}

async function persistManifest(notes: KnowledgeNoteMeta[]): Promise<void> {
  const sorted = [...notes].sort((a, b) => b.updatedAt - a.updatedAt);
  knowledgeNotes.set(sorted);
  try {
    await Storage.setItem(KB_MANIFEST_STORAGE_KEY, JSON.stringify(sorted));
  } catch {
    // Non-fatal
  }
  if (!kbDiskIoEnabled) return;
  const serialized = JSON.stringify(sorted, null, 2);
  kbDiskChain = kbDiskChain
    .then(async () => {
      lastSelfWrittenManifest = serialized;
      lastSelfWriteManifestAt = Date.now();
      await Native.fsWriteText(KB_MANIFEST_JSON_PATH, serialized);
      await Native.fsWriteText(KB_INDEX_MD_PATH, renderIndexMarkdown(sorted));
    })
    .catch(() => undefined);
  await kbDiskChain;
}

/**
 * Event-driven reloader for built-in `~/.halo/knowledge/` and mounted external vaults.
 * Invalidates in-memory note body cache so external Markdown edits take effect immediately.
 */
export async function reloadKnowledgeFromDisk(opts?: {
  includeExternal?: boolean;
}): Promise<{ manifestChanged: boolean; externalRescanned: boolean }> {
  let manifestChanged = false;
  let externalRescanned = false;

  noteBodyCache.clear();

  try {
    const disk = await Native.fsReadText(KB_MANIFEST_JSON_PATH, 512 * 1024);
    if (disk.ok && disk.exists && disk.content.trim()) {
      const trimmed = disk.content.trim();
      const isEcho =
        Boolean(lastSelfWrittenManifest) &&
        trimmed === lastSelfWrittenManifest.trim() &&
        Date.now() - lastSelfWriteManifestAt < 5_000;
      if (!isEcho) {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          const valid = parsed
            .filter(
              (n): n is KnowledgeNoteMeta =>
                Boolean(
                  n &&
                    typeof n === "object" &&
                    typeof n.slug === "string" &&
                    typeof n.title === "string",
                ),
            )
            .sort((a, b) => b.updatedAt - a.updatedAt);
          if (JSON.stringify(valid) !== JSON.stringify(knowledgeNotes())) {
            knowledgeNotes.set(valid);
            manifestChanged = true;
            try {
              await Storage.setItem(KB_MANIFEST_STORAGE_KEY, JSON.stringify(valid));
            } catch {
              // Non-fatal
            }
          }
        }
      }
    }
  } catch {
    // Ignore malformed/mid-edit manifest JSON
  }

  if (opts?.includeExternal) {
    const extDirs = settings().knowledgeExternalDirs;
    if (extDirs.length > 0) {
      await scanExternalKnowledgeDirs(extDirs);
      externalRescanned = true;
    } else if (externalKnowledgeNotes().length > 0) {
      externalKnowledgeNotes.set([]);
      externalRescanned = true;
    }
  }

  return { manifestChanged, externalRescanned };
}

async function persistRawClips(clips: RawKnowledgeClipMeta[]): Promise<void> {
  rawKnowledgeClips.set(clips);
  try {
    await Storage.setItem(KB_RAW_STORAGE_KEY, JSON.stringify(clips));
  } catch {
    // Non-fatal
  }
  if (kbDiskIoEnabled) {
    try {
      await Native.fsWriteText(KB_RAW_MANIFEST_PATH, JSON.stringify(clips, null, 2));
    } catch {
      // Non-fatal in headless test environments
    }
  }
}

export async function loadKnowledgeStore(): Promise<void> {
  try {
    const [rawManifest, rawClips] = await Promise.all([
      Storage.getItem(KB_MANIFEST_STORAGE_KEY),
      Storage.getItem(KB_RAW_STORAGE_KEY),
    ]);

    let loadedNotes: KnowledgeNoteMeta[] = [];
    if (rawManifest) {
      const parsed = JSON.parse(rawManifest);
      if (Array.isArray(parsed)) {
        loadedNotes = parsed.filter(
          (n): n is KnowledgeNoteMeta =>
            Boolean(n && typeof n === "object" && typeof n.slug === "string" && typeof n.title === "string"),
        );
      }
    }

    if (loadedNotes.length === 0) {
      try {
        const disk = await Native.fsReadText(KB_MANIFEST_JSON_PATH, 512 * 1024);
        if (disk.ok && disk.exists && disk.content.trim()) {
          const parsed = JSON.parse(disk.content);
          if (Array.isArray(parsed)) {
            loadedNotes = parsed;
          }
        }
      } catch {
        // Ignore missing disk manifest
      }
    }

    // Merge with any in-memory notes created before async load completed
    const inMem = knowledgeNotes();
    if (inMem.length > 0) {
      const bySlug = new Map<string, KnowledgeNoteMeta>();
      for (const n of loadedNotes) bySlug.set(n.slug, n);
      for (const n of inMem) bySlug.set(n.slug, n);
      loadedNotes = Array.from(bySlug.values()).sort((a, b) => b.updatedAt - a.updatedAt);
    }
    knowledgeNotes.set(loadedNotes);

    let loadedClips: RawKnowledgeClipMeta[] = [];
    if (rawClips) {
      const parsed = JSON.parse(rawClips);
      if (Array.isArray(parsed)) loadedClips = parsed;
    } else {
      try {
        const diskRaw = await Native.fsReadText(KB_RAW_MANIFEST_PATH, 256 * 1024);
        if (diskRaw.ok && diskRaw.exists && diskRaw.content.trim()) {
          const parsed = JSON.parse(diskRaw.content);
          if (Array.isArray(parsed)) loadedClips = parsed;
        }
      } catch {
        // Ignore
      }
    }
    rawKnowledgeClips.set(loadedClips);
  } catch (err) {
    console.warn("Failed to load knowledge store:", err);
  }

  const extDirs = settings().knowledgeExternalDirs;
  if (extDirs.length > 0) {
    void scanExternalKnowledgeDirs(extDirs);
  }
}

function shellEscapeSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

/**
 * Strictly READ-ONLY scan of user-mounted local Markdown folders (e.g. Obsidian Vault).
 * Never writes or mutates any file in external directories.
 */
export async function scanExternalKnowledgeDirs(dirs: string[]): Promise<KnowledgeNoteMeta[]> {
  const cleanDirs = dirs.map((d) => d.trim()).filter(Boolean).slice(0, 10);
  if (cleanDirs.length === 0) {
    externalKnowledgeNotes.set([]);
    return [];
  }

  knowledgeScanningExternal.set(true);
  try {
    const { homeDir } = await Native.fsHomeDir().catch(() => ({ homeDir: "" }));
    const results: KnowledgeNoteMeta[] = [];
    const seenPaths = new Set<string>();

    for (const rawDir of cleanDirs) {
      const expanded =
        rawDir === "~"
          ? homeDir
          : rawDir.startsWith("~/") && homeDir
            ? `${homeDir}/${rawDir.slice(2)}`
            : rawDir;
      if (!expanded) continue;

      const cmd = `find ${shellEscapeSingleQuote(expanded)} -maxdepth 4 -type f -name '*.md' -not -path '*/.*' -not -path '*/node_modules/*' 2>/dev/null | head -n 120`;
      const res = await Native.runShell(cmd, undefined, 8_000).catch(() => null);
      if (!res || res.exitCode !== 0 || !res.stdout.trim()) continue;

      const files = res.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);

      for (const filePath of files) {
        if (seenPaths.has(filePath) || results.length >= 200) continue;
        seenPaths.add(filePath);
        const fileName = filePath.split("/").pop()?.replace(/\.md$/i, "") || "Untitled";
        const previewRes = await Native.fsReadText(filePath, 1600).catch(() => null);
        const rawText = previewRes?.ok && previewRes.exists ? previewRes.content : "";
        const headingMatch = rawText.match(/^#\s+(.+)$/m);
        const title = (headingMatch?.[1]?.trim() || fileName).slice(0, 100);
        const summary = deriveSummaryFromContent(rawText);

        results.push({
          slug: `ext:${slugifyKnowledgeTitle(fileName)}`,
          title,
          summary,
          tags: ["外部笔记"],
          sources: [rawDir],
          createdAt: Date.now(),
          updatedAt: Date.now(),
          readCount: 0,
          pinned: true, // Read-only protection lock
          charCount: rawText.length,
          origin: "external",
          filePath,
        });
      }
    }

    externalKnowledgeNotes.set(results);
    return results;
  } catch {
    return externalKnowledgeNotes();
  } finally {
    knowledgeScanningExternal.set(false);
  }
}

/**
 * Bilingual CJK 2-gram + ASCII hybrid BM25-like search across Halo's built-in Wiki
 * and any mounted external read-only Markdown directories.
 */
export function searchKnowledge(
  query: string,
  opts?: { limit?: number; includeExternal?: boolean; minScore?: number },
): KnowledgeNoteMeta[] {
  const all = getAllKnowledgeNotes(opts?.includeExternal !== false);
  if (all.length === 0) return [];

  const limit = Math.min(Math.max(opts?.limit ?? 6, 1), 20);
  const cleanQuery = query.trim();
  if (!cleanQuery) {
    return [...all].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
  }

  const qTokens = tokenizeForMemory(cleanQuery);
  const qLower = cleanQuery.toLowerCase();

  const scored = all.map((note) => {
    const titleTokens = new Set(tokenizeForMemory(note.title));
    const tagTokens = new Set(tokenizeForMemory(note.tags.join(" ")));
    const summaryTokens = new Set(tokenizeForMemory(note.summary));

    let titleOverlap = 0;
    let tagOverlap = 0;
    let summaryOverlap = 0;
    for (const qt of qTokens) {
      if (titleTokens.has(qt)) titleOverlap += 1;
      if (tagTokens.has(qt)) tagOverlap += 1;
      if (summaryTokens.has(qt)) summaryOverlap += 1;
    }

    const denom = Math.max(1, qTokens.length);
    const titleScore = (titleOverlap / denom) * 2.2;
    const tagScore = (tagOverlap / denom) * 1.6;
    const summaryScore = (summaryOverlap / denom) * 1.0;
    const exactBonus =
      note.title.toLowerCase().includes(qLower) || note.slug.toLowerCase().includes(qLower)
        ? 0.8
        : note.summary.toLowerCase().includes(qLower)
          ? 0.4
          : 0;
    const lexicalScore = titleScore + tagScore + summaryScore + exactBonus;
    const readBoost = Math.min(0.25, Math.log1p(note.readCount) * 0.08);
    const pinBoost = note.pinned ? 0.08 : 0;

    return {
      note,
      lexicalScore,
      score: lexicalScore + readBoost + pinBoost,
    };
  });

  const minLex = opts?.minScore ?? 0.14;
  return scored
    .filter((x) => x.lexicalScore >= minLex)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.note);
}

export async function readKnowledgeNote(slugOrPath: string): Promise<{
  ok: boolean;
  meta?: KnowledgeNoteMeta;
  content: string;
  error?: string;
}> {
  const key = slugOrPath.trim();
  if (!key) {
    return { ok: false, content: "", error: "请提供笔记名称、slug 或路径" };
  }

  const all = getAllKnowledgeNotes(true);
  const keyLower = key.toLowerCase();
  const match =
    all.find(
      (n) =>
        n.slug.toLowerCase() === keyLower ||
        n.filePath.toLowerCase() === keyLower ||
        n.title.toLowerCase() === keyLower,
    ) ??
    all.find(
      (n) =>
        n.slug.toLowerCase().includes(keyLower) || n.title.toLowerCase().includes(keyLower),
    );

  if (!match) {
    return {
      ok: false,
      content: "",
      error: `未在知识库中找到 "${key}"`,
    };
  }

  let body = noteBodyCache.get(match.filePath) ?? "";
  try {
    const disk = await Native.fsReadText(match.filePath, 64 * 1024);
    if (disk.ok && disk.exists) {
      body = disk.content;
      noteBodyCache.set(match.filePath, body);
    }
  } catch {
    // Use in-memory cache in headless tests
  }

  if (!body) {
    return {
      ok: false,
      meta: match,
      content: "",
      error: `无法读取笔记内容：${match.filePath}`,
    };
  }

  if (match.origin === "halo") {
    const updatedNotes = knowledgeNotes().map((n) =>
      n.slug === match.slug ? { ...n, readCount: n.readCount + 1 } : n,
    );
    knowledgeNotes.set(updatedNotes);
  }

  return {
    ok: true,
    meta: match,
    content: body.slice(0, 12_000),
  };
}

/**
 * Creates or incrementally merges a compiled Markdown note inside `~/.halo/knowledge/notes/`.
 * Automatically updates `_index.md` and `_manifest.json`.
 */
export async function saveKnowledgeNote(input: {
  title: string;
  content: string;
  summary?: string;
  tags?: string[];
  source?: string;
  mode?: "merge" | "replace";
  pinned?: boolean;
  mergedFromCount?: number;
}): Promise<{ meta: KnowledgeNoteMeta; action: "created" | "merged" | "replaced" }> {
  const cleanTitle = input.title.trim().slice(0, 100);
  const cleanBody = stripNoteFrontmatter(input.content).slice(0, 24_000);
  if (!cleanTitle || !cleanBody) {
    throw new Error("知识笔记的标题与正文不能为空");
  }

  const slug = slugifyKnowledgeTitle(cleanTitle);
  const filePath = `${KB_NOTES_DIR}/${slug}.md`;
  const existingList = knowledgeNotes();
  const prev = existingList.find(
    (n) => n.slug === slug || n.title.toLowerCase() === cleanTitle.toLowerCase(),
  );
  const now = Date.now();
  const cleanTags = Array.from(
    new Set((input.tags ?? []).map((t) => String(t).trim().slice(0, 24)).filter(Boolean)),
  ).slice(0, 8);
  const cleanSource = input.source?.trim().slice(0, 240);

  let finalBody = cleanBody;
  let action: "created" | "merged" | "replaced" = "created";

  if (prev) {
    const targetPath = prev.filePath;
    if (input.mode === "replace") {
      action = "replaced";
      finalBody = cleanBody;
    } else {
      action = "merged";
      let prevRaw = noteBodyCache.get(targetPath) ?? "";
      if (!prevRaw) {
        try {
          const disk = await Native.fsReadText(targetPath, 64 * 1024);
          if (disk.ok && disk.exists) prevRaw = disk.content;
        } catch {
          // Headless fallback
        }
      }
      const prevBody = stripNoteFrontmatter(prevRaw);
      if (prevBody && !prevBody.includes(cleanBody.slice(0, 80))) {
        const stamp = new Date(now).toISOString().slice(0, 10);
        finalBody = `${prevBody}\n\n## 更新补充 (${stamp})\n\n${cleanBody}`;
      } else {
        finalBody = cleanBody;
      }
    }

    const updatedMeta: KnowledgeNoteMeta = {
      ...prev,
      title: cleanTitle,
      summary: (input.summary?.trim() || deriveSummaryFromContent(finalBody)).slice(0, 180),
      tags: Array.from(new Set([...prev.tags, ...cleanTags])).slice(0, 8),
      sources: Array.from(
        new Set([...prev.sources, ...(cleanSource ? [cleanSource] : [])]),
      ).slice(0, 10),
      updatedAt: now,
      pinned: input.pinned ?? prev.pinned,
      mergedFromCount:
        typeof input.mergedFromCount === "number"
          ? Math.max(prev.mergedFromCount ?? 1, input.mergedFromCount)
          : (prev.mergedFromCount ?? 1) + (action === "merged" ? 1 : 0),
      charCount: finalBody.length,
    };

    const fullMd = renderNoteMarkdown(updatedMeta, finalBody);
    noteBodyCache.set(updatedMeta.filePath, fullMd);
    if (kbDiskIoEnabled) {
      try {
        await Native.fsWriteText(updatedMeta.filePath, fullMd);
      } catch {
        // Headless fallback
      }
    }
    await persistManifest(
      existingList.map((n) => (n.slug === prev.slug ? updatedMeta : n)),
    );
    return { meta: updatedMeta, action };
  }

  const createdMeta: KnowledgeNoteMeta = {
    slug,
    title: cleanTitle,
    summary: (input.summary?.trim() || deriveSummaryFromContent(finalBody)).slice(0, 180),
    tags: cleanTags,
    sources: cleanSource ? [cleanSource] : [],
    createdAt: now,
    updatedAt: now,
    readCount: 0,
    pinned: input.pinned,
    mergedFromCount: input.mergedFromCount,
    charCount: finalBody.length,
    origin: "halo",
    filePath,
  };

  const fullMd = renderNoteMarkdown(createdMeta, finalBody);
  noteBodyCache.set(filePath, fullMd);
  if (kbDiskIoEnabled) {
    try {
      await Native.fsWriteText(filePath, fullMd);
    } catch {
      // Headless fallback
    }
  }
  await persistManifest([createdMeta, ...existingList]);
  return { meta: createdMeta, action: "created" };
}

export async function saveRawKnowledgeClip(input: {
  title: string;
  content: string;
  sourceUrl?: string;
  compiledIntoSlug?: string;
}): Promise<RawKnowledgeClipMeta | null> {
  const cleanTitle = input.title.trim().slice(0, 80);
  const cleanContent = input.content.trim().slice(0, 32_000);
  if (!cleanTitle || !cleanContent) return null;
  const now = Date.now();
  const dateTag = new Date(now).toISOString().slice(0, 10);
  const slug = slugifyKnowledgeTitle(cleanTitle);
  const id = `raw_${now}_${Math.random().toString(36).slice(2, 6)}`;
  const filePath = `${KB_RAW_DIR}/${dateTag}-${slug}.md`;
  const clip: RawKnowledgeClipMeta = {
    id,
    title: cleanTitle,
    filePath,
    sourceUrl: input.sourceUrl?.trim(),
    compiledIntoSlug: input.compiledIntoSlug,
    createdAt: now,
  };
  if (kbDiskIoEnabled) {
    try {
      const header = [
        `# ${cleanTitle}`,
        input.sourceUrl ? `> Source: ${input.sourceUrl}` : "",
        `> Captured: ${new Date(now).toISOString()}`,
        "",
        cleanContent,
        "",
      ]
        .filter(Boolean)
        .join("\n");
      await Native.fsWriteText(filePath, header);
    } catch {
      // Non-fatal in headless test environments
    }
  }
  await persistRawClips([clip, ...rawKnowledgeClips()]);
  return clip;
}

/**
 * Archives raw clips older than `ttlDays` (default 30) that have already been compiled into an
 * active knowledge note, preventing `~/.halo/knowledge/raw/` from growing unbounded.
 */
export async function archiveExpiredRawClips(
  ttlDays = 30,
  nowMs = Date.now(),
): Promise<{ archivedCount: number; archivedPaths: string[] }> {
  const clips = rawKnowledgeClips();
  if (clips.length === 0) return { archivedCount: 0, archivedPaths: [] };
  const activeSlugs = new Set(knowledgeNotes().map((n) => n.slug));
  const cutoff = nowMs - ttlDays * 24 * 60 * 60 * 1000;
  const keep: RawKnowledgeClipMeta[] = [];
  const archivedPaths: string[] = [];

  for (const clip of clips) {
    const compiledExists = Boolean(clip.compiledIntoSlug && activeSlugs.has(clip.compiledIntoSlug));
    if (clip.createdAt < cutoff && compiledExists) {
      const dt = new Date(clip.createdAt);
      const ym = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}`;
      const dest = `${ARCHIVE_KB_DIR}/raw-${ym}/${clip.id}.md`;
      if (kbDiskIoEnabled) {
        try {
          const src = await Native.fsReadText(clip.filePath, 64 * 1024);
          if (src.ok && src.exists) {
            await Native.fsWriteText(dest, src.content);
          }
        } catch {
          // Non-fatal
        }
      }
      archivedPaths.push(dest);
    } else {
      keep.push(clip);
    }
  }

  if (archivedPaths.length > 0) {
    await persistRawClips(keep);
  }
  return { archivedCount: archivedPaths.length, archivedPaths };
}

export async function openKnowledgeFolder(): Promise<void> {
  try {
    await Native.fsWriteText(KB_INDEX_MD_PATH, renderIndexMarkdown(knowledgeNotes()));
    const { haloDir } = await Native.fsHomeDir();
    await Native.openTarget({ path: `${haloDir}/knowledge` });
  } catch (err) {
    console.warn("Failed to open knowledge folder:", err);
  }
}

export function clearKnowledgeCacheForTests(): void {
  knowledgeNotes.set([]);
  externalKnowledgeNotes.set([]);
  rawKnowledgeClips.set([]);
  noteBodyCache.clear();
}

/**
 * Zero-bloat progressive-disclosure hint for System Prompts:
 * Never dumps full note bodies; only announces available KB tools and up to 3 relevant note titles.
 */
export function buildKnowledgePromptSection(userPrompt = ""): string {
  if (!settings().knowledgeEnabled) return "";
  const all = getAllKnowledgeNotes(true);
  const total = all.length;
  const hits = userPrompt.trim() ? searchKnowledge(userPrompt, { limit: 3, minScore: 0.22 }) : [];

  const lines = [
    "## Local Personal Knowledge Base (`~/.halo/knowledge/` — On-Demand Wiki)",
    total > 0
      ? `You have access to ${total} local Markdown knowledge note(s) (including any read-only mounted user vaults). Call \`kb_search(query)\` and \`kb_read(slug)\` whenever long-term docs, project specs, or prior research may help, and call \`kb_save(title, content, tags)\` when asked to store durable reference notes.`
      : "You have a local Markdown personal knowledge base (`kb_search`, `kb_read`, `kb_save`) for storing and retrieving long-form notes, research digests, and documentation.",
  ];

  if (hits.length > 0) {
    lines.push("Potentially relevant notes (call `kb_read` to inspect if needed):");
    for (const h of hits) {
      const badge = h.origin === "external" ? " [外部只读]" : "";
      lines.push(`- ${h.title} (\`${h.slug}\`)${badge}: ${h.summary.slice(0, 90)}`);
    }
  }
  return lines.join("\n");
}

const GENERIC_APP_NAMES = new Set([
  "desktop",
  "finder",
  "halo",
  "loginwindow",
  "dock",
  "windowserver",
]);

/**
 * Zero-latency (0ms) app-aware experience recall:
 * Matches local Markdown knowledge notes and user preference/lesson memories specifically
 * associated with the currently active foreground app (`frontmostApp`), returning a compact
 * hint suitable for injection into the dynamic frame context (zero extra LLM calls, zero
 * KV-cache invalidation of the static system prompt prefix).
 */
export function buildAppAwareMemoryHint(
  frontmostApp: string,
  extraMatches?: Array<{ content: string; category?: string }>,
): string {
  const cleanApp = frontmostApp.trim();
  if (!cleanApp || cleanApp.length < 2) return "";
  if (GENERIC_APP_NAMES.has(cleanApp.toLowerCase())) return "";

  const bullets: string[] = [];
  const seen = new Set<string>();

  if (settings().knowledgeEnabled) {
    const kbHits = searchKnowledge(cleanApp, { limit: 2, minScore: 0.32 });
    for (const h of kbHits) {
      const line = `KB「${h.title}」(\`${h.slug}\`): ${h.summary.slice(0, 90)}`;
      if (!seen.has(line)) {
        seen.add(line);
        bullets.push(`- ${line}`);
      }
    }
  }

  if (Array.isArray(extraMatches)) {
    for (const m of extraMatches.slice(0, 3)) {
      const txt = m.content.trim().slice(0, 110);
      if (!txt || seen.has(txt)) continue;
      seen.add(txt);
      bullets.push(`- ${m.category ? `[${m.category}] ` : ""}${txt}`);
    }
  }

  if (bullets.length === 0) return "";
  return `[App Experience · ${cleanApp}]\n${bullets.slice(0, 4).join("\n")}`;
}
