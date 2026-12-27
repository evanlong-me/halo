import type { TaskPlanStep } from "./history";

export function formatTaskPlanMarkdown(plan: TaskPlanStep[]): string {
  if (plan.length === 0) return "";
  return plan
    .map((step, i) => {
      const mark =
        step.status === "done"
          ? "[x]"
          : step.status === "in_progress"
            ? "[>]"
            : step.status === "skipped"
              ? "[-]"
              : "[ ]";
      return `${i + 1}. ${mark} ${step.title}`;
    })
    .join("\n");
}

export interface SplitSystemPrompt {
  staticPrefix: string;
  dynamicTail: string;
}

/**
 * Separates the immutable system prompt prefix (rules, identity, skills catalog, stable profile)
 * from per-turn dynamic state (active goal, plan progress, rolling memory, board summary,
 * task echoes) so OpenAI/Gemini implicit prefix caches and Anthropic explicit `cache_control`
 * breakpoints achieve maximum KV-cache reuse across multi-step desktop runs.
 */
export function buildSplitSystemPrompt(
  basePrompt: string,
  memorySummary: string,
  opts?: {
    originalGoal?: string;
    plan?: TaskPlanStep[];
    extraDynamicSections?: string[];
  },
): SplitSystemPrompt {
  const dynamicSections: string[] = [];

  const goal = opts?.originalGoal?.trim() ?? "";
  if (goal) {
    dynamicSections.push(
      [
        "## Original User Request (Authoritative Goal — Do Not Forget Any Sub-Requirement)",
        goal,
      ].join("\n"),
    );
  }

  const plan = opts?.plan ?? [];
  if (plan.length > 0) {
    dynamicSections.push(
      [
        "## Active Task Plan Progress",
        formatTaskPlanMarkdown(plan),
        "Continue from the current `[>]` / `[ ]` step and update progress via `update_plan` until every required step is `[x]` done.",
      ].join("\n"),
    );
  }

  const trimmed = memorySummary.trim();
  if (trimmed) {
    dynamicSections.push(
      [
        "---",
        "## Rolling Conversation Memory (Verified Earlier Context)",
        "The following structured memory preserves all key goals, facts, paths, decisions, and completed actions from earlier turns of this Agent session. Treat it as authoritative continuity and never ask the user to repeat information already recorded here:",
        trimmed,
      ].join("\n\n"),
    );
  }

  if (opts?.extraDynamicSections) {
    for (const s of opts.extraDynamicSections) {
      const clean = s.trim();
      if (clean) dynamicSections.push(clean);
    }
  }

  return {
    staticPrefix: basePrompt,
    dynamicTail: dynamicSections.join("\n\n"),
  };
}

export function buildEffectiveSystemPrompt(
  basePrompt: string,
  memorySummary: string,
  opts?: {
    originalGoal?: string;
    plan?: TaskPlanStep[];
    extraDynamicSections?: string[];
  },
): string {
  const split = buildSplitSystemPrompt(basePrompt, memorySummary, opts);
  return split.dynamicTail ? `${split.staticPrefix}\n\n${split.dynamicTail}` : split.staticPrefix;
}
