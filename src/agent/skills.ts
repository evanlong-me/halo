/**
 * Standard Agent Skills loader & progressive-disclosure manager (`agentskills.io` / `.agents/skills`).
 *
 * Automatically discovers `SKILL.md` skills from:
 *  - `~/.halo/skills`
 *  - `~/.agents/skills` (universal open standard)
 *  - `./.agents/skills` & `./agents/skills` (project-local)
 *  - `~/.claude/skills`, `~/.codex/skills`, `~/.gemini/config/skills`, `~/.gemini/antigravity/skills`
 *  - Any user-configured custom roots
 *
 * Uses Progressive Disclosure: only a compact name+description index is placed in the System Prompt,
 * and full `SKILL.md` / reference files are loaded on demand via `load_skill`.
 */

import { Storage, signal } from "nsh";
import { saveSettings, settings } from "../llm/providers";
import { Native, type DiscoveredSkillFile, type ReadSkillContentResult } from "../native";

const SKILL_USAGE_STORAGE_KEY = "halo.skills.usage.v1";
const ARCHIVE_SKILLS_DIR = "~/.halo/archive/skills";

export const skillUseCounts = signal<Record<string, number>>({});

export async function loadSkillUsageCounts(): Promise<void> {
  try {
    const raw = await Storage.getItem(SKILL_USAGE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        skillUseCounts.set(parsed as Record<string, number>);
      }
    }
  } catch {
    // Non-fatal
  }
}

export function recordSkillUsage(skillId: string): void {
  const key = skillId.trim().toLowerCase();
  if (!key) return;
  const prev = skillUseCounts();
  const next = { ...prev, [key]: (prev[key] ?? 0) + 1 };
  skillUseCounts.set(next);
  void Storage.setItem(SKILL_USAGE_STORAGE_KEY, JSON.stringify(next)).catch(() => undefined);
}

/**
 * Code-enforced protection lock for skills:
 * All user-authored / external skills (non-`auto-*`) and frequently used auto-skills (`useCount >= 3`)
 * are protected from automated removal or destructive overwrite.
 */
export function isProtectedSkill(skill: { id: string; source?: string }): boolean {
  const id = skill.id.trim().toLowerCase();
  if (!id.startsWith("auto-")) return true;
  if (skill.source && skill.source !== "halo") return true;
  return (skillUseCounts()[id] ?? 0) >= 3;
}

/**
 * Creates or revises an auto-crystallized standard `SKILL.md` under `~/.halo/skills/auto-<slug>/SKILL.md`.
 * Always snapshots any previous version into `~/.halo/archive/skills/` before updating.
 */
export async function upsertAutoSkill(params: {
  slug: string;
  name: string;
  description: string;
  bodyMarkdown: string;
}): Promise<{ ok: boolean; skillId: string; path: string; archivePath?: string }> {
  const rawSlug = params.slug
    .trim()
    .toLowerCase()
    .replace(/^auto-+/, "")
    .replace(/[^a-z0-9\u4e00-\u9fff-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  const safeSlug = rawSlug || `workflow-${Date.now().toString(36)}`;
  const skillId = `auto-${safeSlug}`;
  const mdPath = `~/.halo/skills/${skillId}/SKILL.md`;
  let archivePath: string | undefined;

  try {
    const existing = await Native.fsReadText(mdPath, 64 * 1024);
    if (existing.ok && existing.exists && existing.content.trim()) {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      archivePath = `${ARCHIVE_SKILLS_DIR}/${skillId}-${stamp}.md`;
      await Native.fsWriteText(archivePath, existing.content);
    }
  } catch {
    // Headless fallback
  }

  const fullContent = [
    "---",
    `name: ${JSON.stringify(params.name.trim().slice(0, 60) || skillId)}`,
    `description: ${JSON.stringify(params.description.trim().slice(0, 180))}`,
    "auto_generated: true",
    `updated_at: ${JSON.stringify(new Date().toISOString())}`,
    "---",
    "",
    params.bodyMarkdown.trim(),
    "",
  ].join("\n");

  try {
    await Native.fsWriteText(mdPath, fullContent);
    await refreshSkills();
    return { ok: true, skillId, path: mdPath, archivePath };
  } catch {
    return { ok: false, skillId, path: mdPath, archivePath };
  }
}

export interface LoadedSkillItem extends DiscoveredSkillFile {
  enabled: boolean;
}

export const discoveredSkills = signal<DiscoveredSkillFile[]>([]);
export const skillsLoading = signal(false);
export const skillsLoaded = signal(false);
export const lastSkillLoadedHint = signal<string | null>(null);

export function getSkillsList(): LoadedSkillItem[] {
  const disabled = new Set(settings().disabledSkillIds.map((x) => x.toLowerCase()));
  return discoveredSkills().map((skill) => ({
    ...skill,
    enabled: !disabled.has(skill.id.toLowerCase()),
  }));
}

export function getEnabledSkills(): DiscoveredSkillFile[] {
  if (!settings().skillsEnabled) return [];
  const disabled = new Set(settings().disabledSkillIds.map((x) => x.toLowerCase()));
  return discoveredSkills().filter((s) => !disabled.has(s.id.toLowerCase()));
}

let skillsRefreshInFlight: Promise<DiscoveredSkillFile[]> | null = null;
let skillsRefreshQueued = false;

export async function refreshSkills(): Promise<DiscoveredSkillFile[]> {
  if (skillsRefreshInFlight) {
    skillsRefreshQueued = true;
    return skillsRefreshInFlight;
  }

  skillsRefreshInFlight = (async () => {
    skillsLoading.set(true);
    try {
      do {
        skillsRefreshQueued = false;
        const list = await Native.skillsDiscover(settings().extraSkillDirs);
        discoveredSkills.set(Array.isArray(list) ? list : []);
        skillsLoaded.set(true);
      } while (skillsRefreshQueued);
      return discoveredSkills();
    } catch (err) {
      console.warn("Failed to discover skills:", err);
      return discoveredSkills();
    } finally {
      skillsLoading.set(false);
      skillsRefreshInFlight = null;
    }
  })();

  return skillsRefreshInFlight;
}

export function toggleSkillEnabled(skillId: string): void {
  const clean = skillId.trim().toLowerCase();
  if (!clean) return;
  const s = settings();
  const current = new Set(s.disabledSkillIds.map((x) => x.toLowerCase()));
  if (current.has(clean)) {
    current.delete(clean);
  } else {
    current.add(clean);
  }
  void saveSettings({
    ...s,
    disabledSkillIds: Array.from(current),
  });
}

export function setSkillsMasterEnabled(enabled: boolean): void {
  const s = settings();
  void saveSettings({ ...s, skillsEnabled: enabled });
}

export async function openHaloSkillsFolder(): Promise<void> {
  try {
    const { haloDir } = await Native.fsHomeDir();
    const target = `${haloDir}/skills`;
    // Ensure folder exists by writing a lightweight README if missing
    const readmePath = `${target}/README.md`;
    const existing = await Native.fsReadText(readmePath, 2048);
    if (!existing.exists) {
      await Native.fsWriteText(
        readmePath,
        [
          "# Halo Skills Directory",
          "",
          "Place any standard `SKILL.md` folder here (e.g. `~/.halo/skills/my-skill/SKILL.md`).",
          "Halo also automatically loads skills from `~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills`, and `~/.gemini/antigravity/skills`.",
        ].join("\n"),
      );
    }
    await Native.openTarget({ path: target });
  } catch (err) {
    console.warn("Failed to open skills folder:", err);
  }
}

export async function loadSkillByName(
  skillNameOrId: string,
  relativeFile?: string,
): Promise<ReadSkillContentResult & { skillName?: string; source?: string }> {
  const query = skillNameOrId.trim().toLowerCase();
  if (!query) {
    return {
      ok: false,
      path: "",
      content: "",
      relatedFiles: [],
      error: "请提供要加载的 skill 名称",
    };
  }

  if (!skillsLoaded()) {
    await refreshSkills();
  }

  const all = getEnabledSkills();
  const match =
    all.find((s) => s.id.toLowerCase() === query || s.name.toLowerCase() === query) ??
    all.find((s) => s.id.toLowerCase().includes(query) || s.name.toLowerCase().includes(query));

  if (!match) {
    return {
      ok: false,
      path: "",
      content: "",
      relatedFiles: [],
      error: `未找到名为 "${skillNameOrId}" 的已启用技能。当前可用技能: ${all
        .slice(0, 12)
        .map((s) => s.name)
        .join(", ")}`,
    };
  }

  const res = await Native.skillsRead(match.skillMdPath, relativeFile);
  if (res.ok) {
    lastSkillLoadedHint.set(`已激活技能：${match.name}`);
    recordSkillUsage(match.id);
  }
  return {
    ...res,
    skillName: match.name,
    source: match.source,
  };
}

/**
 * Builds a concise Progressive-Disclosure catalog for the System Prompt.
 * Keeps token overhead minimal while letting the agent immediately recognize when to call `load_skill`.
 * When `relevantOnlyPrompt` is supplied (used for compact on-device MLX models), filters to skills
 * with actual lexical relevance to the current request instead of dumping dozens of unrelated skills.
 */
export function buildSkillsPromptSection(maxSkills = 36, relevantOnlyPrompt?: string): string {
  const enabled = getEnabledSkills();
  if (enabled.length === 0) return "";

  let selected = enabled;
  if (relevantOnlyPrompt !== undefined) {
    const query = relevantOnlyPrompt.trim().toLowerCase();
    if (!query) return "";
    const tokens = query
      .split(/[\s,，。！？!?、;；:：/\\()[\]{}"'`]+/)
      .filter((t) => t.length >= 2);
    const scored = enabled
      .map((s) => {
        const hay = `${s.id} ${s.name} ${s.description || ""}`.toLowerCase();
        let score = 0;
        if (query.includes(s.id.toLowerCase()) || query.includes(s.name.toLowerCase())) {
          score += 10;
        }
        for (const tok of tokens) {
          if (hay.includes(tok)) score += 2;
        }
        return { skill: s, score };
      })
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score);
    if (scored.length === 0) return "";
    selected = scored.map((item) => item.skill);
  }

  const lines = selected.slice(0, maxSkills).map((s) => {
    const maxDesc = relevantOnlyPrompt !== undefined ? 80 : 150;
    const desc = (s.description || "无简介").replace(/\s+/g, " ").trim().slice(0, maxDesc);
    return `- **${s.name}** (${s.source}): ${desc}`;
  });

  const extraNote =
    relevantOnlyPrompt === undefined && selected.length > maxSkills
      ? `\n- ...and ${selected.length - maxSkills} more installed skills (call \`load_skill\` by name if relevant).`
      : "";

  return [
    "## Installed Agent Skills (`.agents` / `SKILL.md` Standard — Progressive Disclosure)",
    "When the user's request matches any skill below, call `load_skill(name)` FIRST to read its full `SKILL.md` instructions and scripts before executing:",
    ...lines,
  ].join("\n") + extraNote;
}
