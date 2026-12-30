import { callModel, type TokenUsage } from "../../llm/protocol";
import { getBackgroundProvider, hasCredentialsAuth, isProviderUsingOAuth, saveSettings, settings, type ProviderCredentials, type ProviderPreset } from "../../llm/providers";
import { Native } from "../../native";
import { clampImportance, nextMemoryId, normalizeCategory } from "./markdown";
import { flashMemoryHint, getSoulContent, memoryDiskIoEnabled, memories, memoryProfile, recentMemoryHint, persistMemories, persistProfile, scheduleMemoryDiskSync, soulContent, syncMemoryFilesToDisk } from "./storage";
import { ARCHIVE_MEMORY_DIR, DAILY_DIR_PATH, HARD_SAFETY_MEMORY_CAP, isProtectedMemory, MEMORY_CATEGORIES, type MemoryCategory, type MemoryItem, type MemoryProfile } from "./types";

export * from "./crud";
import { saveMemory, updateMemoryProfile } from "./crud";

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

export function jaccardSimilarity(a: string[], b: string[]): number {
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


function getHighPriorityStaticMemories(): MemoryItem[] {
  return memories()
    .filter((m) => m.importance >= 4 && (m.category === "preference" || m.category === "profile"))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, 2);
}

/**
 * Pure, prompt-independent static memory profile section safe for `staticPrefix` KV caching.
 * Never depends on the current user query, never calls `Date.now()`, and never mutates state.
 */
export function buildStaticMemoryProfileSection(): string {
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

  const highPriority = getHighPriorityStaticMemories();
  if (highPriority.length > 0) {
    const lines = highPriority.map((m) => {
      const catLabel = MEMORY_CATEGORIES.find((c) => c.id === m.category)?.label ?? m.category;
      return `- [${catLabel}] ${m.content}`;
    });
    sections.push(
      [
        "## Core Long-Term Preferences",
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
 * Per-turn query-specific memory recall section (attached once to the incoming user turn
 * so it stays permanently anchored in history without mutating `staticPrefix`).
 */
export function buildQueryMemoryRecallSection(userPrompt: string): string {
  if (!settings().memoryEnabled) return "";
  const cleanQuery = userPrompt.trim();
  if (!cleanQuery) return "";
  const staticIds = new Set(getHighPriorityStaticMemories().map((m) => m.id));
  const recalled = searchMemories(cleanQuery, { limit: 6, minScore: 0.08 }).filter(
    (m) => !staticIds.has(m.id),
  );
  if (recalled.length === 0) return "";

  const now = Date.now();
  const touchedIds = new Set(recalled.map((m) => m.id));
  memories.set(
    memories().map((m) =>
      touchedIds.has(m.id) ? { ...m, lastAccessedAt: now, accessCount: m.accessCount + 1 } : m,
    ),
  );

  const lines = recalled.map((m) => {
    const catLabel = MEMORY_CATEGORIES.find((c) => c.id === m.category)?.label ?? m.category;
    return `- [${catLabel}] ${m.content}`;
  });
  return [
    "## Recalled Long-Term Memories (Relevant to This Turn)",
    ...lines,
  ].join("\n");
}

export function buildMemoryPromptSection(userPrompt: string): string {
  return [
    buildStaticMemoryProfileSection(),
    buildQueryMemoryRecallSection(userPrompt),
  ]
    .filter(Boolean)
    .join("\n\n");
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
