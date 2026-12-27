import { isVoiceInteractionMode, settings, type MouseSpeed } from "../../llm/providers";
import { realtimeLiveActive } from "../live/state";
import { isMcpToolName } from "../tools/mcp";
import { Native } from "../../native";
import { buildEffectiveSystemPrompt, buildSplitSystemPrompt, type PlanStepStatus, type TaskPlanStep } from "../memory/context";
import { buildWorkingMemoryEchoSection } from "../memory/flow";
import { buildKnowledgePromptSection } from "../memory/knowledge";
import { buildMemoryPromptSection } from "../memory/index";
import { activeAgent, buildTrajectoryHintForPrompt } from "../memory/sessions";
import { buildSkillsPromptSection } from "../tools/skills";
import { logEvent } from "../system/logger";
import { liveTaskPlan, runtimeState } from "./state";
import { formatTurnContextAnchor, getAppAwareMemoryHintForApp } from "./conversation-store";

export * from "./status-text";
import {
  AGENT_RESEARCH_TOOLS_RULE,
  buildPlanProgressLabel,
  CANVAS_SKETCHING_RULE,
  CONCISE_FINAL_REPLY_RULE,
  EXECUTION_MODE_RULE,
  LONG_TASK_DISCIPLINE_RULE,
  PURE_MOUSE_KEYBOARD_RULE,
  SCREEN_DRAW_WRITE_RULE,
  SPOKEN_OUTPUT_NOTE,
} from "./status-text";
export * from "./gui-trace";

export function resolveEffectiveActionSpeed(): MouseSpeed {
  return isVoiceInteractionMode() ? settings().mouseSpeed : "instant";
}

const MID_RUN_STEER_CANCEL_RULE =
  "MID-RUN STEERING: If the user changes direction or cancels mid-task (`[用户中途实时修改/调整指令]`), immediately adopt the new instruction, update the plan if needed, and act right away—never refuse or defer until the old step finishes.";

const DIAGNOSTIC_LOG_RULE =
  "LOCAL DIAGNOSTICS: When the user mentions a bug, glitch, misclick, slowness, unwanted speech, or asks why a recent action failed, call `logs_query` first to inspect local diagnostic logs and explain the root cause concisely. If they want to report a bug, point them to GitHub Issues (https://github.com/evanlong-me/halo/issues).";

const BUILT_IN_CAPABILITY_DISCOVERY_RULE = [
  "CONTEXTUAL FEATURE DISCOVERY (when the user hits a matching scenario in voice or chat, casually introduce the relevant built-in Halo capability in at most 1 short natural sentence — NEVER dump feature lists unprompted and NEVER repeat the same tip twice in a session):",
  "- Local diagnostic logs (`logs_query`): If the user complains about a bug, lag, or unexpected behavior, briefly check local logs with `logs_query` and let them know logs stay strictly local on their Mac.",
  "- Hands-free voice auto-close (`end_voice_session`): When wrapping up a live voice task or if the user hesitates/asks how to close the call, briefly mention they can simply say「没事了」「先这样」or「拜拜」anytime to end the conversation automatically.",
  "- Mouse-takeover auto-pause & mid-task steering: When resuming after a pause or when the user asks to pause/change direction mid-task, briefly mention they can move the mouse anytime to auto-pause and preserve progress without cursor fights, or speak directly mid-task to redirect/stop.",
  "- On-screen drawing/writing (`annotate_screen`), one-click trajectory replay, long-term memory & local knowledge base: Only mention the one matching capability briefly when the user asks you to point/explain on screen, repeats a routine task, or shares preferences/reference docs they want remembered.",
].join("\n");

/**
 * Builds the KV-cache-stable static prefix and per-turn dynamic tail separately so OpenAI/Gemini
 * prefix caching and Anthropic explicit `cache_control` achieve maximum cache hit rate.
 */
export function buildSystemPromptParts(
  visionEnabled: boolean,
  liveVoiceMode = false,
  userPromptHint = "",
  excludeEchoSessionId?: string | null,
): { staticPrefix: string; dynamicSections: string[] } {
  const memorySection = buildMemoryPromptSection(userPromptHint);
  const knowledgeSection = buildKnowledgePromptSection(userPromptHint);
  const skillsSection = buildSkillsPromptSection();
  const trajectoryHintSection = buildTrajectoryHintForPrompt(userPromptHint, {
    currentApp: runtimeState.lastFrontmostApp,
    excludeSessionId: excludeEchoSessionId,
  });
  const workingEchoSection =
    runtimeState.liveMessages.length === 0
      ? buildWorkingMemoryEchoSection(runtimeState.recentTaskEchoes, Date.now(), excludeEchoSessionId)
      : "";

  const modeDesc =
    "Act directly with macOS mouse/keyboard tools when asked to do something. To point out, explain, sketch, or write notes directly on screen without clicking, use `annotate_screen` (or inline `[POINT:x,y:label]`).";

  const obsHint = liveVoiceMode && visionEnabled
    ? "LIVE VIDEO STREAM ACTIVE (REAL-TIME SCREEN WATCHING — ZERO SCREENSHOTS): You continuously watch the user's live macOS screen stream automatically when the user speaks and after every action or wait. Never try to take manual screenshots; if a slow page, popup, or reply is still loading, call `wait` (1000-4500ms) so Halo watches the live stream until the screen settles and feeds you the fresh frame automatically."
    : visionEnabled
      ? "LIVE VIDEO STREAM ACTIVE: Complete full-screen frames arrive automatically on each turn and after actions/waits; use `wait` if a slow page is still rendering."
      : "Vision is disabled; use keyboard, app, and shell tools.";

  const voiceModeEnabled = isVoiceInteractionMode();
  if (!voiceModeEnabled) {
    // Lean, MiniSkydive-style immutable Message 0 for Execution Mode:
    // Bakes compact session-stable memory directly into `staticPrefix` and leaves `dynamicSections`
    // EMPTY so `messages` stays 100% pure append-only (maximizing Prefix KV-Cache hit rate from Step 2).
    const compactMemory = memorySection.length > 1200
      ? `${memorySection.slice(0, 1180).trimEnd()}\n…`
      : memorySection;
    const liveFarewellNote = liveVoiceMode
      ? "On interruption, immediately adopt the user's new instruction. When the user says goodbye (「没事了」「拜拜」「关闭对话」), call `end_voice_session`."
      : "";
    const execStaticPrefix = [
      "You are Halo, a fast macOS desktop AI agent.",
      EXECUTION_MODE_RULE,
      PURE_MOUSE_KEYBOARD_RULE,
      MID_RUN_STEER_CANCEL_RULE,
      obsHint,
      liveFarewellNote,
      compactMemory,
    ]
      .filter(Boolean)
      .join("\n\n");
    return {
      staticPrefix: execStaticPrefix,
      dynamicSections: [],
    };
  }

  const liveRules = liveVoiceMode
    ? [
        "LIVE VOICE (知行合一): Converse naturally in real-time voice while seeing, drawing/writing on screen, and operating macOS together.",
        "- TALK WHILE ACTING (CRITICAL): NEVER stay silent across all tool-call turns and dump a long summary only at the very end. Whenever you start a visible desktop action, switch phases in a multi-step task, or invoke a slow tool (such as MCP image generation, web search, shell command, or typing), output ONE short, natural, expressive spoken beat (6-18 Chinese chars, e.g. 「好，我先点进输入框打字」「我先帮你生成这张图，稍等几秒」「图好了，我粘贴发过去」) IN THE SAME RESPONSE alongside your tool call(s) so speech plays while the cursor moves or the tool runs. Speak only for what you are doing right now (never pre-narrate future steps in advance), keep tone warm and continuous with what you just said, never read coordinates aloud, skip narrating trivial back-to-back micro-clicks if you just spoke, and keep the final wrap-up to one crisp sentence.",
        "- When drawing/writing on screen with `annotate_screen`, reveal one clear beat at a time so speech and visual motion feel effortless and synchronized.",
        "- INTERRUPTION & FAREWELL: On interruption (`[被用户打断]` / `User interrupted`), immediately drop the cut-off thought and follow the user's new intent. When the user naturally wraps up, says goodbye, or signals they are done (e.g. 「没事了」「先这样」「好了」「拜拜」「关闭对话」「退下」), say a brief warm farewell and call `end_voice_session` in the same turn so the voice call closes automatically.",
        "- Advance multi-step plans smoothly until visibly completed; never give manual click instructions when you can act directly.",
        SPOKEN_OUTPUT_NOTE,
      ]
        .filter(Boolean)
        .join("\n")
    : "";

  const staticPrefix = [
    "You are Halo, a macOS personal desktop assistant.",
    skillsSection,
    modeDesc,
    liveVoiceMode ? "" : CONCISE_FINAL_REPLY_RULE,
    AGENT_RESEARCH_TOOLS_RULE,
    SCREEN_DRAW_WRITE_RULE,
    CANVAS_SKETCHING_RULE,
    DIAGNOSTIC_LOG_RULE,
    BUILT_IN_CAPABILITY_DISCOVERY_RULE,
    PURE_MOUSE_KEYBOARD_RULE,
    MID_RUN_STEER_CANCEL_RULE,
    LONG_TASK_DISCIPLINE_RULE,
    obsHint,
    "Optionally pass a short 2-6 char `label` on `mouse_click` / `mouse_move`.",
    liveRules,
  ]
    .filter(Boolean)
    .join("\n\n");

  const dynamicSections = [
    memorySection,
    knowledgeSection,
    trajectoryHintSection,
    workingEchoSection,
  ].filter(Boolean);

  return { staticPrefix, dynamicSections };
}

export function buildSystemPrompt(
  visionEnabled: boolean,
  liveVoiceMode = false,
  userPromptHint = "",
  excludeEchoSessionId?: string | null,
): string {
  const { staticPrefix, dynamicSections } = buildSystemPromptParts(
    visionEnabled,
    liveVoiceMode,
    userPromptHint,
    excludeEchoSessionId,
  );
  return dynamicSections.length > 0
    ? `${staticPrefix}\n\n${dynamicSections.join("\n\n")}`
    : staticPrefix;
}

export function cursorHintForTool(name: string, args: Record<string, unknown>): string | null {
  switch (name) {
    case "update_plan":
      return buildPlanProgressLabel("规划步骤…");
    case "web_search":
      return "搜索网页中…";
    case "web_fetch":
      return "读取网页中…";
    case "load_skill":
      return "加载技能中…";
    case "memory_save":
    case "memory_update_profile":
      return "记录记忆中…";
    case "memory_search":
      return "检索记忆中…";
    case "memory_forget":
      return "整理记忆中…";
    case "kb_search":
    case "kb_read":
      return "查阅知识库…";
    case "kb_save":
      return "沉淀知识中…";
    case "capture_screen":
      return realtimeLiveActive() ? "同步画面…" : "观察屏幕…";
    case "keyboard_type":
    case "keyboard_hotkey":
      // Native Rust `keyboard_type` / `keyboard_hotkey` drives live typing caret & keycap visuals directly
      return null;
    case "run_shell":
      return "执行命令…";
    case "run_applescript":
      return "执行脚本…";
    case "open_app": {
      const appName = String(args.name ?? "").trim();
      return appName ? `打开 ${appName}` : "打开应用…";
    }
    case "open_url":
      return "打开链接…";
    case "open_path":
      return "打开文件…";
    case "annotate_screen":
      return "屏幕标注…";
    case "mouse_sketch": {
      const lbl = String(args.label ?? "").trim();
      return lbl ? `${lbl}…` : "画板勾勒…";
    }
    case "clipboard_read":
      return "读取剪贴板…";
    case "clipboard_write":
      return "写入剪贴板…";
    case "logs_query":
      return "查询诊断日志…";
    case "wait":
      return "等待中…";
    case "wait_for_speech":
      return "等待播报完成…";
    case "end_voice_session":
      return "结束实时对话…";
    default:
      if (isMcpToolName(name)) {
        const parts = name.split("__");
        const rawTool = parts[parts.length - 1] ?? "";
        return rawTool ? `MCP · ${rawTool.slice(0, 14)}` : "调用 MCP…";
      }
      return null;
  }
}

export function normalizePlanSteps(raw: unknown): TaskPlanStep[] {
  if (!Array.isArray(raw)) return [];
  const validStatuses = new Set<PlanStepStatus>(["pending", "in_progress", "done", "skipped"]);
  const out: TaskPlanStep[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const title = String(obj.title ?? "").trim().slice(0, 60);
    if (!title) continue;
    const rawStatus = String(obj.status ?? "pending").trim() as PlanStepStatus;
    const status: PlanStepStatus = validStatuses.has(rawStatus) ? rawStatus : "pending";
    out.push({ title, status });
    if (out.length >= 12) break;
  }
  return out;
}
