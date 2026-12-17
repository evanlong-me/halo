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

import { signal } from "nsh";
import { saveSettings, settings } from "../llm/providers";
import { Native, type DiscoveredSkillFile, type ReadSkillContentResult } from "../native";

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

export async function refreshSkills(): Promise<DiscoveredSkillFile[]> {
  skillsLoading.set(true);
  try {
    const list = await Native.skillsDiscover(settings().extraSkillDirs);
    discoveredSkills.set(Array.isArray(list) ? list : []);
    skillsLoaded.set(true);
    return discoveredSkills();
  } catch (err) {
    console.warn("Failed to discover skills:", err);
    return discoveredSkills();
  } finally {
    skillsLoading.set(false);
  }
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

export async function addExtraSkillDir(dir: string): Promise<void> {
  const clean = dir.trim();
  if (!clean) return;
  const s = settings();
  if (s.extraSkillDirs.includes(clean)) return;
  await saveSettings({
    ...s,
    extraSkillDirs: [...s.extraSkillDirs, clean],
  });
  await refreshSkills();
}

export async function removeExtraSkillDir(dir: string): Promise<void> {
  const s = settings();
  await saveSettings({
    ...s,
    extraSkillDirs: s.extraSkillDirs.filter((d) => d !== dir),
  });
  await refreshSkills();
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
 */
export function buildSkillsPromptSection(maxSkills = 36): string {
  const enabled = getEnabledSkills();
  if (enabled.length === 0) return "";

  const lines = enabled.slice(0, maxSkills).map((s) => {
    const desc = (s.description || "无简介").replace(/\s+/g, " ").trim().slice(0, 150);
    return `- **${s.name}** (${s.source}): ${desc}`;
  });

  const extraNote =
    enabled.length > maxSkills
      ? `\n- ...and ${enabled.length - maxSkills} more installed skills (call \`load_skill\` by name if relevant).`
      : "";

  return [
    "## Installed Agent Skills (`.agents` / `SKILL.md` Standard — Progressive Disclosure)",
    "When the user's request matches any skill below, call `load_skill(name)` FIRST to read its full `SKILL.md` instructions and scripts before executing:",
    ...lines,
  ].join("\n") + extraNote;
}
