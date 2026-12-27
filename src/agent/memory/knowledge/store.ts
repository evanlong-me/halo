import { signal, Storage } from "nsh";
import { settings } from "../../../llm/providers";
import { Native } from "../../../native";
import { KB_INDEX_MD_PATH, KB_MANIFEST_JSON_PATH, KB_MANIFEST_STORAGE_KEY, KB_RAW_MANIFEST_PATH, KB_RAW_STORAGE_KEY, isProtectedKnowledgeNote, slugifyKnowledgeTitle, type KnowledgeNoteMeta, type RawKnowledgeClipMeta } from "./types";

export const knowledgeNotes = signal<KnowledgeNoteMeta[]>([]);
export const externalKnowledgeNotes = signal<KnowledgeNoteMeta[]>([]);
export const rawKnowledgeClips = signal<RawKnowledgeClipMeta[]>([]);
export const knowledgeScanningExternal = signal(false);
export let kbDiskIoEnabled = true;

export function getAllKnowledgeNotes(includeExternal = true): KnowledgeNoteMeta[] {
  if (!includeExternal) return knowledgeNotes();
  return [...knowledgeNotes(), ...externalKnowledgeNotes()];
}


/** In-memory note body cache (used in headless tests & fast repeated reads). */
export const noteBodyCache = new Map<string, string>();

/**
 * Code-enforced protection lock for high-value knowledge notes:
 * External read-only notes, pinned notes, frequently read notes, and heavily distilled notes
 * are NEVER deleted or silently overwritten by background maintenance.
 */

export function renderIndexMarkdown(notes: KnowledgeNoteMeta[]): string {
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

export function renderNoteMarkdown(meta: KnowledgeNoteMeta, body: string): string {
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

export function stripNoteFrontmatter(raw: string): string {
  const trimmed = raw.trimStart();
  if (trimmed.startsWith("---\n") || trimmed.startsWith("---\r\n")) {
    const endIdx = trimmed.indexOf("\n---", 3);
    if (endIdx > 0) {
      return trimmed.slice(endIdx + 4).trim();
    }
  }
  return trimmed;
}

export function deriveSummaryFromContent(content: string): string {
  const plain = stripNoteFrontmatter(content)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`>#-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return plain.slice(0, 160);
}

let kbDiskChain: Promise<void> = Promise.resolve();
let lastSelfWrittenManifest = "";
let lastSelfWriteManifestAt = 0;

export function setKnowledgeDiskIoEnabledForTests(enabled: boolean): void {
  kbDiskIoEnabled = enabled;
}

export async function persistManifest(notes: KnowledgeNoteMeta[]): Promise<void> {
  const sorted = [...notes].sort((a, b) => b.updatedAt - a.updatedAt);
  knowledgeNotes.set(sorted);
  if (!kbDiskIoEnabled) return;
  try {
    await Storage.setItem(KB_MANIFEST_STORAGE_KEY, JSON.stringify(sorted));
  } catch {
    // Non-fatal
  }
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

export async function persistRawClips(clips: RawKnowledgeClipMeta[]): Promise<void> {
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

export function shellEscapeSingleQuote(value: string): string {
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
