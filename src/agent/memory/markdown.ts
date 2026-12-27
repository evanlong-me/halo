import { isProtectedMemory, MEMORY_CATEGORIES, type MemoryCategory, type MemoryItem, type MemoryProfile } from "./types";

export function defaultProfile(): MemoryProfile {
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


export function nextMemoryId(): string {
  return `mem_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function normalizeCategory(raw: unknown): MemoryCategory {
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

export function clampImportance(raw: unknown, fallback = 3): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(5, Math.max(1, Math.round(n)));
}

export function renderProfileMarkdown(p: MemoryProfile): string {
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

export function renderMemoriesMarkdown(items: MemoryItem[]): string {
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
