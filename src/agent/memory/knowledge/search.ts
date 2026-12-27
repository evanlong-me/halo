import { settings } from "../../../llm/providers";
import { Native } from "../../../native";
import { tokenizeForMemory } from "../recall";
import { externalKnowledgeNotes, kbDiskIoEnabled, knowledgeNotes, noteBodyCache, persistManifest, persistRawClips, rawKnowledgeClips, renderIndexMarkdown, renderNoteMarkdown, stripNoteFrontmatter, getAllKnowledgeNotes, deriveSummaryFromContent } from "./store";
import { ARCHIVE_KB_DIR, KB_INDEX_MD_PATH, KB_NOTES_DIR, KB_RAW_DIR, isProtectedKnowledgeNote, slugifyKnowledgeTitle, type KnowledgeNoteMeta, type RawKnowledgeClipMeta } from "./types";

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
