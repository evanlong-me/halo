import { signal } from "nsh";
import {
  callModel,
  warmUpProviderTls,
  type ChatMessage,
  type ImageAttachment,
  type ToolCall,
} from "../llm/client";
import {
  getActiveProvider,
  settings,
  type AgentMode,
} from "../llm/providers";
import {
  closeRealtimeSession,
  interruptRealtimeSpeech,
  parsePointTag,
  realtimeConnected,
  realtimeLiveActive,
  realtimeLiveConnecting,
  realtimeLiveMuted,
  realtimeLiveStatus,
  realtimeLiveTranscript,
  runRealtimeTurn,
  startLiveRealtimeSession,
  stopLiveRealtimeSession,
  supportsNativeRealtime,
  toggleRealtimeMute,
  type ParsedPointTag,
} from "../llm/realtime";
import { Native, type CapturedScreen, type ScreenCaptureResult } from "../native";
import {
  buildEffectiveSystemPrompt,
  compactConversationIfNeeded,
  isContextOverflowError,
  sanitizeMessageHistory,
  type PlanStepStatus,
  type TaskPlanStep,
} from "./context";
import {
  activeAgent,
  activeAgentId,
  agents,
  appendSessionPrompt,
  buildReplayPrompt,
  closeActiveAgent,
  createAgent,
  deleteAgent,
  selectAgent,
  TRAJECTORY_TOOLS,
  updateAgent,
  type RecordedStep,
  type TimelineItem,
} from "./sessions";
import { getToolsForMode } from "./tools";
import { executeMcpTool, isMcpToolName } from "./mcp";
import {
  buildMemoryPromptSection,
  consolidateMemoryFromTurn,
  forgetMemory,
  saveMemory,
  searchMemories,
  updateMemoryProfile,
  type MemoryCategory,
} from "./memory";
import { playSfx } from "./sfx";
import { buildSkillsPromptSection, loadSkillByName } from "./skills";
import { parseVoiceToneTag, speakTextIfReady, stopVoiceAll } from "./voice";
import { webFetch, webSearch } from "./web";

export type { RecordedStep, TimelineItem } from "./sessions";
export type { PlanStepStatus, TaskPlanStep } from "./context";
export {
  interruptRealtimeSpeech,
  realtimeConnected,
  realtimeLiveActive,
  realtimeLiveConnecting,
  realtimeLiveMuted,
  realtimeLiveStatus,
  realtimeLiveTranscript,
  toggleRealtimeMute,
};
export type AgentStatus = "idle" | "running" | "paused" | "error";
export type ReplayStage = "idle" | "intent" | "steps" | "speak";

export const agentStatus = signal<AgentStatus>("idle");
export const agentStatusText = signal<string>("就绪");
/** In-memory live execution feedback for the active run only (never persisted as chat history). */
export const liveTimeline = signal<TimelineItem[]>([]);
/** Live step-by-step plan maintained by the agent during multi-step / long tasks. */
export const liveTaskPlan = signal<TaskPlanStep[]>([]);
/** Number of mid-flight user steering messages queued for the next turn. */
export const pendingSteerCount = signal<number>(0);
/** Index of the trajectory step currently executing during replay (-1 when idle). */
export const activeReplayStepIndex = signal<number>(-1);
/** Current stage of an end-to-end one-click replay: intent -> steps -> speak. */
export const replayStage = signal<ReplayStage>("idle");
/** Count of trajectory steps already completed in the current replay run. */
export const completedReplaySteps = signal<number>(0);

export function timeline(): TimelineItem[] {
  return liveTimeline();
}

export interface CaptureMeta {
  imageWidth: number;
  imageHeight: number;
  logicalOriginX: number;
  logicalOriginY: number;
  logicalWidth: number;
  logicalHeight: number;
}

const DEFAULT_LONG_TASK_TURN_CAP = 60;

let activeRunId = 0;
let currentAbort: AbortController | null = null;
let runningSessionId: string | null = null;
let pendingReplaceStepsSessionId: string | null = null;
let lastCaptureMeta: CaptureMeta | null = null;
let lastCaptureScreens: CapturedScreen[] = [];

/** Session-scoped live conversation & rolling memory state (preserved across pause/resume & follow-ups). */
let liveMessages: ChatMessage[] = [];
let liveMemorySummary = "";
let liveCompactedCount = 0;
let liveOriginalGoal = "";
let livePendingSteers: string[] = [];
let lastFailedTaskPrompt = "";

function resetLiveSessionMemory(): void {
  liveMessages = [];
  liveMemorySummary = "";
  liveCompactedCount = 0;
  liveOriginalGoal = "";
  livePendingSteers = [];
  pendingSteerCount.set(0);
  liveTaskPlan.set([]);
}

function nextId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function sleepAbortable(ms: number, signalRef?: AbortSignal): Promise<void> {
  if (signalRef?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signalRef?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signalRef?.addEventListener("abort", onAbort, { once: true });
  });
}

function setCursorStatus(
  label: string,
  coords?: { x: number; y: number },
  mode?: "pointer" | "waveform" | "spinner" | "live",
  follow?: boolean,
  extra?: { forceFollow?: boolean; resumeFromLast?: boolean },
): void {
  void Native.virtualCursor({
    cmd: mode ? "mode" : "status",
    label,
    x: coords?.x,
    y: coords?.y,
    mode,
    follow,
    forceFollow: extra?.forceFollow,
    resumeFromLast: extra?.resumeFromLast,
  }).catch(() => undefined);
}

function circleVirtualCursorAt(
  x: number,
  y: number,
  label: string,
  width?: number,
  height?: number,
  holdSeconds = 4.4,
): void {
  void Native.virtualCursor({
    cmd: "circle",
    x,
    y,
    width,
    height,
    label,
    holdSeconds,
  }).catch(() => undefined);
}

export interface ResolvedCoordTarget {
  coordinateSpace: "image" | "logical" | "normalized";
  logicalX: number;
  logicalY: number;
  logicalX2?: number;
  logicalY2?: number;
  logicalW?: number;
  logicalH?: number;
  screenMeta?: CaptureMeta;
}

/**
 * Resolves tool coordinates consistently across:
 *  - `coordinate_space === "logical"`: direct macOS global logical points (e.g. from `get_ui_tree`,
 *    supporting secondary monitors with negative or >main logical coordinates without clamping)
 *  - `coordinate_space === "normalized"`: resolution-independent `0..1000` grid (0 = left/top,
 *    1000 = right/bottom of the target screen — 100% immune to Retina & Gemini Live video resizing!)
 *  - `coordinate_space === "image"`: raw screenshot pixel coordinates on 1-based `screen`,
 *    mapped to that display's macOS logical origin & dimensions.
 */
export function resolveTargetCoords(
  args: {
    x: number;
    y: number;
    x2?: number;
    y2?: number;
    w?: number;
    h?: number;
    coordinateSpace?: unknown;
    screen?: unknown;
  },
  screens: CapturedScreen[] = lastCaptureScreens,
  fallbackMeta: CaptureMeta | null = lastCaptureMeta,
): ResolvedCoordTarget {
  const requestedSpace =
    typeof args.coordinateSpace === "string" ? args.coordinateSpace.trim().toLowerCase() : "";

  const screenNum =
    typeof args.screen === "number" && Number.isFinite(args.screen)
      ? Math.round(args.screen)
      : null;

  const pickedScreen: CaptureMeta | null =
    screenNum && screenNum >= 1 && screenNum <= screens.length
      ? screens[screenNum - 1]
      : screens[0] ?? fallbackMeta;

  if (requestedSpace === "normalized" && pickedScreen && pickedScreen.logicalWidth > 0 && pickedScreen.logicalHeight > 0) {
    const clampNorm = (v: number) => Math.max(0, Math.min(v, 1000));
    return {
      coordinateSpace: "normalized",
      logicalX: Math.round(pickedScreen.logicalOriginX + (clampNorm(args.x) / 1000) * pickedScreen.logicalWidth),
      logicalY: Math.round(pickedScreen.logicalOriginY + (clampNorm(args.y) / 1000) * pickedScreen.logicalHeight),
      logicalX2:
        typeof args.x2 === "number"
          ? Math.round(pickedScreen.logicalOriginX + (clampNorm(args.x2) / 1000) * pickedScreen.logicalWidth)
          : undefined,
      logicalY2:
        typeof args.y2 === "number"
          ? Math.round(pickedScreen.logicalOriginY + (clampNorm(args.y2) / 1000) * pickedScreen.logicalHeight)
          : undefined,
      logicalW: typeof args.w === "number" ? Math.round((args.w / 1000) * pickedScreen.logicalWidth) : undefined,
      logicalH: typeof args.h === "number" ? Math.round((args.h / 1000) * pickedScreen.logicalHeight) : undefined,
      screenMeta: pickedScreen,
    };
  }

  if (requestedSpace === "logical" || !pickedScreen || pickedScreen.imageWidth <= 0 || pickedScreen.imageHeight <= 0) {
    return {
      coordinateSpace: "logical",
      logicalX: Math.round(args.x),
      logicalY: Math.round(args.y),
      logicalX2: typeof args.x2 === "number" ? Math.round(args.x2) : undefined,
      logicalY2: typeof args.y2 === "number" ? Math.round(args.y2) : undefined,
      logicalW: typeof args.w === "number" ? Math.round(args.w) : undefined,
      logicalH: typeof args.h === "number" ? Math.round(args.h) : undefined,
    };
  }

  const rx = pickedScreen.logicalWidth / pickedScreen.imageWidth;
  const ry = pickedScreen.logicalHeight / pickedScreen.imageHeight;
  const clampX = (v: number) => Math.max(0, Math.min(v, pickedScreen.imageWidth));
  const clampY = (v: number) => Math.max(0, Math.min(v, pickedScreen.imageHeight));

  return {
    coordinateSpace: "image",
    logicalX: Math.round(pickedScreen.logicalOriginX + clampX(args.x) * rx),
    logicalY: Math.round(pickedScreen.logicalOriginY + clampY(args.y) * ry),
    logicalX2:
      typeof args.x2 === "number"
        ? Math.round(pickedScreen.logicalOriginX + clampX(args.x2) * rx)
        : undefined,
    logicalY2:
      typeof args.y2 === "number"
        ? Math.round(pickedScreen.logicalOriginY + clampY(args.y2) * ry)
        : undefined,
    logicalW: typeof args.w === "number" ? Math.round(args.w * rx) : undefined,
    logicalH: typeof args.h === "number" ? Math.round(args.h * ry) : undefined,
    screenMeta: pickedScreen,
  };
}

function scaleScreenPointToGlobal(
  x: number,
  y: number,
  screenNumber?: number | null,
  explicitScreen?: CapturedScreen | null,
  coordMode: "image" | "normalized" = "image",
): { x: number; y: number } {
  const screens = explicitScreen ? [explicitScreen] : lastCaptureScreens;
  const resolved = resolveTargetCoords(
    { x, y, screen: explicitScreen ? 1 : screenNumber ?? 1, coordinateSpace: coordMode },
    screens,
    explicitScreen ?? lastCaptureMeta,
  );
  return { x: resolved.logicalX, y: resolved.logicalY };
}

function triggerCursorPointFromTag(
  parsed: ParsedPointTag,
  explicitScreen?: CapturedScreen | null,
  sessionId?: string | null,
  coordMode: "image" | "normalized" = "image",
): boolean {
  if (parsed.x === null || parsed.y === null) return false;
  const globalPt = scaleScreenPointToGlobal(
    parsed.x,
    parsed.y,
    parsed.screenNumber,
    explicitScreen,
    coordMode,
  );
  const label = parsed.label || "这里";
  circleVirtualCursorAt(globalPt.x, globalPt.y, label, 76, 44, 5.6);
  if (sessionId) {
    appendRecordedStep(sessionId, {
      kind: "annotate",
      label: `画圈引导 "${label}"`,
      tool: "annotate_screen",
      args: { label },
    });
  }
  return true;
}

function hideVirtualCursor(): void {
  void Native.virtualCursor({ cmd: "hide" }).catch(() => undefined);
}

function clearVirtualCursorCircleOnly(): void {
  void Native.virtualCursor({ cmd: "clear_circle" }).catch(() => undefined);
}

function clearVirtualCursorAll(): void {
  void Native.virtualCursor({ cmd: "clear_all" }).catch(() => undefined);
}

function appendTimeline(
  _sessionId: string | null,
  item: Omit<TimelineItem, "id" | "timestamp">,
): string {
  const id = nextId("item");
  const entry: TimelineItem = {
    ...item,
    id,
    timestamp: Date.now(),
  };
  liveTimeline.update((prev) => [...prev.slice(-60), entry]);
  return id;
}

function updateTimelineTitle(_sessionId: string | null, itemId: string, title: string): void {
  liveTimeline.update((prev) =>
    prev.map((item) => (item.id === itemId ? { ...item, title } : item)),
  );
}

function appendRecordedStep(
  sessionId: string,
  step: Omit<RecordedStep, "id" | "timestamp">,
): void {
  if (!TRAJECTORY_TOOLS.has(step.tool)) return;
  const entry: RecordedStep = {
    ...step,
    id: nextId("step"),
    timestamp: Date.now(),
  };
  const shouldReplace = pendingReplaceStepsSessionId === sessionId;
  if (shouldReplace) {
    pendingReplaceStepsSessionId = null;
  }
  updateAgent(sessionId, (s) => ({
    ...s,
    updatedAt: Date.now(),
    recordedSteps: shouldReplace ? [entry] : [...s.recordedSteps, entry],
  }));

  if (replayStage() !== "idle") {
    const nextCompleted = completedReplaySteps() + 1;
    completedReplaySteps.set(nextCompleted);
    activeReplayStepIndex.set(Math.max(0, nextCompleted - 1));
  }
}

function saveSessionOutcome(sessionId: string, outcome: string): void {
  const clean = outcome.trim();
  if (!clean) return;
  updateAgent(sessionId, (s) => ({
    ...s,
    updatedAt: Date.now(),
    lastOutcome: clean,
  }));
}

function buildPlanProgressLabel(fallback: string): string {
  const plan = liveTaskPlan();
  if (plan.length === 0) return fallback;
  const activeIdx = plan.findIndex((s) => s.status === "in_progress");
  if (activeIdx >= 0) {
    const title = plan[activeIdx].title.slice(0, 14);
    return `${activeIdx + 1}/${plan.length} ${title}…`;
  }
  const doneCount = plan.filter((s) => s.status === "done" || s.status === "skipped").length;
  if (doneCount < plan.length) {
    const next = plan[doneCount];
    return `${doneCount + 1}/${plan.length} ${next.title.slice(0, 14)}…`;
  }
  return fallback;
}

/**
 * Extracts a crisp, natural spoken summary for TTS when a long-task final response contains
 * structured details or multiple lines, so the HUD keeps the rich summary while TTS stays
 * effortless and conversational.
 */
export function extractSpokenSummary(raw: string): string {
  const clean = raw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!clean) return "";
  if (clean.length <= 140) return clean;
  // Speak the opening 1-2 natural sentences and invite reading details on screen
  const sentences = clean.split(/(?<=[。！？!?\.])\s*/).filter(Boolean);
  let acc = "";
  for (const s of sentences) {
    if (!acc) {
      acc = s;
    } else if (acc.length + s.length <= 130) {
      acc += s;
    } else {
      break;
    }
  }
  if (acc.length > 140) {
    acc = `${acc.slice(0, 130)}。`;
  }
  return acc;
}

const SPOKEN_VOICE_STYLE_RULES = [
  "Voice & response style (sound like a sharp, natural friend right next to the user — NEVER like a formal customer-service AI):",
  "- STRICTLY AVOID robotic/official AI clichés such as '好的，我已经为您…', '根据当前屏幕显示…', '如果您还有其他需要随时告诉我', '让我来为您解答…'. Jump straight to the answer or result.",
  "- For simple actions, confirmations, or casual Q&A: keep replies ultra-short (1 brief natural sentence, ~10-35 Chinese chars or <=18 English words), plain spoken prose without markdown or emojis.",
  "- For complex multi-step / research / analysis / file-organization long tasks: lead with ONE crisp spoken conclusion sentence, followed by a concise structured summary of key deliverables/results if helpful.",
  "- Adapt emotional tone naturally to context (light & upbeat when something works, calm & reassuring on errors, crisp & direct when guiding steps, warm & vivid when telling a story).",
].join("\n");

const LOCAL_TTS_TONE_HINT =
  "Optional prosody hint: you may append a short `[TONE:语气描述]` tag (e.g. `[TONE:轻松带笑意]`, `[TONE:沉稳安抚]`, `[TONE:干脆利落]`) before any `[POINT:...]` tag; Halo strips it before showing text and uses it to guide local voice emotion.";

const PURE_MOUSE_KEYBOARD_RULE = [
  "Tool division & strict GUI execution rule:",
  "- EVERY GUI interaction — moving/hovering, clicking, double-clicking, right-clicking, dragging, drawing selection boxes, moving/resizing/zooming windows, scrolling, typing, and pressing shortcuts — MUST be executed exclusively via simulated mouse (`mouse_move`, `mouse_click`, `mouse_drag`, `mouse_scroll`) and keyboard (`keyboard_type`, `keyboard_hotkey`).",
  "- NEVER use AppleScript, JXA, `osascript`, `cliclick`, or shell scripts to simulate mouse clicks/drags/window-resizing or manipulate app UI elements.",
  "- For file system organization, batch renaming/moving, reading/writing local files, system/process/disk diagnostics, git, coding, or CLI builds/tests, USE `run_shell` directly for speed and accuracy!",
].join("\n");

const LONG_TASK_DISCIPLINE_RULE = [
  "Multi-step & One-Sentence Long Task Excellence:",
  "- When a user's single sentence contains multiple sub-goals or requires 3+ steps (e.g. '先…再…顺便…最后…'), FIRST call `update_plan` to decompose it into 3-8 crisp ordered steps (marking step 1 `in_progress`), and update `update_plan` as you complete each milestone.",
  "- Follow a reliable **Observe → Act → Verify** loop: after `open_app`, `open_url`, or clicking UI that changes windows/pages, verify the new screen (`capture_screen` or `get_ui_tree`) before acting on the next screen.",
  "- Coordinate accuracy: (1) When clicking any control returned by `get_ui_tree`, ALWAYS use its exact `(cx, cy)` with `coordinate_space: 'logical'` (0px error). (2) When clicking visual-only targets from screenshots/video frames, prefer `coordinate_space: 'normalized'` (0..1000 where 0=left/top and 1000=right/bottom, immune to resizing) OR `coordinate_space: 'image'` with exact screenshot pixels (and `screen: 2` for secondary monitors).",
  "- STRICT EXECUTION INTEGRITY: NEVER claim you clicked, typed, opened, moved, or completed an action unless you ACTUALLY called the corresponding tool and received `ok: true`. Always call tools first, verify results, then reply.",
  "- NEVER stop halfway or skip a sub-requirement from the user's request! Verify that ALL requested outcomes are genuinely completed before giving your final response. If a UI path is blocked or fails twice, proactively adapt (e.g. keyboard shortcut, Spotlight, direct URL, or CLI for file tasks) instead of repeating the same failing click.",
].join("\n");

const AGENT_RESEARCH_TOOLS_RULE = [
  "Built-in Agent planning, research, memory, skills & MCP tools (available in ALL modes — pure thinking/knowledge tools, never saved as desktop trajectory steps):",
  "- Use `update_plan(steps)` to plan and track multi-step long tasks cleanly.",
  "- Use `web_search(query)` (Exa neural Agent search + smart fallback) to look up live facts, news, weather, prices, documentation, or anything on the web.",
  "- Use `web_fetch(url)` (Jina Reader Markdown extraction) to read the full content of any webpage or API endpoint before answering or summarizing.",
  "- Use `load_skill(name)` whenever an installed `.agents` / Halo skill matches the user's request, and use any connected `mcp__*` tools directly when appropriate.",
  "- Use `memory_save`, `memory_search`, `memory_forget`, and `memory_update_profile` to actively remember user preferences, names, projects, and life details.",
  "- Use `get_ui_tree`, `capture_screen`, `clipboard_read`, and `run_shell` whenever needed to inspect or manipulate non-GUI state accurately.",
].join("\n");

function buildLiveRealtimeSystemPrompt(
  hybridControlEnabled = false,
  controlModelName = "",
  userPromptHint = "",
): string {
  const memorySection = buildMemoryPromptSection(userPromptHint);
  const skillsSection = buildSkillsPromptSection();
  const hybridRule = hybridControlEnabled
    ? [
        `HYBRID DUAL-MODEL ARCHITECTURE (CRITICAL — REALTIME VOICE + SPECIALIST CONTROL MODEL ${controlModelName || "control"}):`,
        "- You are the ultra-fast conversational voice front-end, paired with Halo's high-precision specialist Control Model via `delegate_desktop_task(instruction)`.",
        "- For ANY task requiring visual clicking (buttons, icons, links, menus, web elements, dialog options), filling forms, dragging, scrolling to locate UI, or multi-step desktop workflows: ALWAYS call `delegate_desktop_task` with a clear, complete instruction! The specialist Control Model sees full-resolution lossless screenshots + Accessibility trees, clicks with 0px drift, verifies every step, and returns a concise summary for you to report aloud.",
        "- Use fast direct tools ONLY for instant non-visual actions: `open_app`, `open_url`, `keyboard_hotkey`, `keyboard_type` (only when the target input is ALREADY focused), `clipboard_read/write`, `web_search`, `web_fetch`, `load_skill`, `memory_*`, `mcp__*`, `run_shell`, or `mouse_click` when you have an EXACT `@(cx,cy)` from `[Live Screen UI Context]` with `coordinate_space: 'logical'`.",
        "- NEVER say the same response twice. Wait silently for tool results, then deliver ONE brief, natural spoken confirmation.",
      ].join("\n")
    : "";

  const visionRule = [
    "You automatically receive BOTH live Accessibility UI tree snapshots (`[Live Screen UI Context]` with exact element CENTER `@(cx,cy)` in macOS logical points) AND visual screen frames.",
    "PRECISION GROUNDING RULES (CRITICAL — FOLLOW STRICTLY):",
    "1. Whenever a target button/input/tab/link appears in `[Live Screen UI Context]` or `get_ui_tree`, ALWAYS pass its EXACT `@(cx,cy)` with `coordinate_space: 'logical'` (0px error!).",
    "2. Whenever a target is visual-only (Dock icon, web image, canvas, unexposed control) seen in the video frame, prefer `delegate_desktop_task` (if available) or pass resolution-independent `0..1000` normalized coordinates (0=left/top edge, 1000=right/bottom edge) with `coordinate_space: 'normalized'`! NEVER guess raw pixel widths from compressed video frames.",
    "3. STRICT EXECUTION INTEGRITY: NEVER claim you clicked, typed, opened, or finished an action unless you ACTUALLY called the tool (e.g. `delegate_desktop_task`, `keyboard_type`, `mouse_click`, `open_app`) and received `ok: true`! Call the tool FIRST, wait for the tool response, THEN speak ONCE.",
    "4. Special visual-guide mode: when pointing out an element without clicking it, prefer calling `annotate_screen(x, y, width, height, label, coordinate_space)` with exact `logical` or `normalized` coords; or append `[POINT:x,y:short label]` (using `0..1000` normalized coords) at the very end.",
  ].join("\n");

  return [
    "You are Halo in LIVE FULL-DUPLEX REALTIME VOICE MODE on macOS.",
    memorySection,
    skillsSection,
    hybridRule,
    visionRule,
    AGENT_RESEARCH_TOOLS_RULE,
    PURE_MOUSE_KEYBOARD_RULE,
    LONG_TASK_DISCIPLINE_RULE,
    SPOKEN_VOICE_STYLE_RULES,
    "Execute requested Mac actions or web lookups immediately using your tools when asked, and reply naturally ONCE in the same language the user speaks (Chinese/English).",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function buildSystemPrompt(
  mode: AgentMode,
  visionEnabled: boolean,
  spokenStyle = false,
  userPromptHint = "",
): string {
  const memorySection = buildMemoryPromptSection(userPromptHint);
  const skillsSection = buildSkillsPromptSection();

  if (mode === "realtime") {
    return [
      "You are Halo in REALTIME MODE (ultra-fast macOS desktop & personal assistant).",
      memorySection,
      skillsSection,
      "Inspect fast via Accessibility UI tree (`get_ui_tree`) or `capture_screen` when visual inspection is needed, and perform ALL desktop interactions using simulated mouse (`mouse_move`, `mouse_click`, `mouse_drag`, `mouse_scroll`), keyboard (`keyboard_type`, `keyboard_hotkey`), and app/URL launch (`open_app`, `open_url`).",
      AGENT_RESEARCH_TOOLS_RULE,
      PURE_MOUSE_KEYBOARD_RULE,
      LONG_TASK_DISCIPLINE_RULE,
      "When calling `mouse_click` or `mouse_move`, pass a short 2-6 char Chinese `label` (e.g. `点击提交`).",
      spokenStyle
        ? SPOKEN_VOICE_STYLE_RULES
        : "Keep spoken/text responses crisp, natural, and concise (Chinese/English mixed as appropriate).",
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  const modeDesc = [
    "You operate macOS seamlessly in UNIFIED CONTROL + VISUAL GUIDE mode:",
    "- When the user asks you to PERFORM an action (open, click, drag, select box, move/resize/zoom window, type, scroll, automate), execute it strictly through Halo's simulated mouse (`mouse_move`, `mouse_click`, `mouse_drag`, `mouse_scroll`) and keyboard (`keyboard_type`, `keyboard_hotkey`) so every step is a genuine, replayable mouse/keyboard trajectory.",
    "- Special visual-guide scene: when the user asks WHERE something is, HOW to do something, or asks you to SHOW/TEACH them without clicking, call `annotate_screen(x, y, width, height, label, spoken_text)` (passing a brief natural `spoken_text` so the circle and voice broadcast happen SIMULTANEOUSLY!) OR append `[POINT:x,y:label]` (or `[POINT:x,y:label:screen2]` for secondary monitors) at the very end of your response so Halo's simulated mouse glides over, hand-draws a circle on screen, shows the hint, and speaks at the same time.",
  ].join("\n");

  const obsHint = visionEnabled
    ? "Use `capture_screen` when you need a fresh visual observation; screenshots exclude Halo's own windows and include all connected monitors (cursor screen is screen 1). Specify `coordinate_space: 'image'` (and `screen: N` for secondary monitors) for screenshot coordinates, or `coordinate_space: 'logical'` for `get_ui_tree` `(cx, cy)` coordinates."
    : "Vision is disabled for this model. Use `get_ui_tree` to inspect Accessibility UI elements (with exact logical `(cx, cy)` center coordinates) and operate them via `mouse_move`, `mouse_click`, `mouse_drag`, `mouse_scroll` (with `coordinate_space: 'logical'`), `keyboard_type`, and `keyboard_hotkey`.";

  return [
    "You are Halo, a warm, minimalist, fast, reliable macOS personal desktop assistant with long-term memory, Agent Skills, and MCP tools—capable of effortlessly completing both instant actions and complex multi-step one-sentence long tasks.",
    memorySection,
    skillsSection,
    modeDesc,
    AGENT_RESEARCH_TOOLS_RULE,
    PURE_MOUSE_KEYBOARD_RULE,
    LONG_TASK_DISCIPLINE_RULE,
    obsHint,
    "When calling `mouse_click` or `mouse_move`, optionally pass a very short 2-6 character Chinese `label` (e.g. `点击发送`, `打开设置`) that moves alongside Halo's simulated cursor clone and gets saved into the cached mouse/keyboard replay trajectory.",
    spokenStyle
      ? `${SPOKEN_VOICE_STYLE_RULES}\n${LOCAL_TTS_TONE_HINT}`
      : "Be concise, warm, natural, and direct in your final response (avoid stiff AI clichés; reply in Chinese if the user writes in Chinese).",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function cursorHintForTool(name: string, args: Record<string, unknown>): string | null {
  switch (name) {
    case "delegate_desktop_task":
      return "精准操控中…";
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
    case "capture_screen":
      return "观察屏幕…";
    case "get_ui_tree":
      return "读取界面…";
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
    case "clipboard_read":
      return "读取剪贴板…";
    case "clipboard_write":
      return "写入剪贴板…";
    case "wait":
      return "等待中…";
    default:
      if (isMcpToolName(name)) {
        return "调用 MCP…";
      }
      return null;
  }
}

function normalizePlanSteps(raw: unknown): TaskPlanStep[] {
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

interface ToolExecOutcome {
  content: string;
  images?: ImageAttachment[];
  ok: boolean;
  summary: string;
  recordedStep?: Omit<RecordedStep, "id" | "timestamp">;
  annotatedTarget?: { x: number; y: number; width: number; height: number; label: string };
  spokenText?: string;
}

const INTERACTIVE_AX_ROLES = new Set([
  "AXButton",
  "AXLink",
  "AXMenuItem",
  "AXMenuBarItem",
  "AXTextField",
  "AXTextArea",
  "AXSearchField",
  "AXComboBox",
  "AXPopUpButton",
  "AXTab",
  "AXRadioButton",
  "AXCheckBox",
  "AXCell",
]);

/**
 * In Realtime mode, when the realtime model guesses visual coordinates for a named button/input
 * (e.g. label="点击发送" or "设置"), inspect the live Accessibility tree for a unique matching
 * interactive control and snap directly to its 0px-error logical `(cx, cy)` center.
 */
async function snapRealtimeClickToAxTree(
  rawLabel: string,
  approxX: number,
  approxY: number,
): Promise<{ x: number; y: number; matchedTitle: string } | null> {
  const cleaned = rawLabel
    .replace(/^(点击|单击|双击|三击|右键|打开|选择|勾选|进入|切换|按下|点一下|点)\s*/g, "")
    .replace(/(按钮|图标|链接|菜单|输入框|标签|选项)$/g, "")
    .trim()
    .toLowerCase();
  if (cleaned.length < 2) return null;

  const tree = await Native.getUiTree(100).catch(() => null);
  if (!tree || !Array.isArray(tree.nodes) || tree.nodes.length === 0) return null;

  const candidates: Array<{ x: number; y: number; title: string; exact: boolean; dist: number }> = [];
  for (const node of tree.nodes) {
    if (!node || typeof node !== "object") continue;
    const role = String(node.role ?? "");
    const title = String(node.title ?? "").trim();
    const val = String(node.value ?? "").trim();
    const text = (title || val).toLowerCase();
    if (!text || (!INTERACTIVE_AX_ROLES.has(role) && !title)) continue;
    const cx = typeof node.cx === "number" ? node.cx : typeof node.x === "number" ? node.x : null;
    const cy = typeof node.cy === "number" ? node.cy : typeof node.y === "number" ? node.y : null;
    if (cx === null || cy === null) continue;

    const exact = text === cleaned;
    const contains = !exact && (text.includes(cleaned) || cleaned.includes(text));
    if (!exact && !contains) continue;

    const dist = Math.hypot(cx - approxX, cy - approxY);
    candidates.push({ x: cx, y: cy, title: title || val, exact, dist });
  }

  if (candidates.length === 0) return null;
  candidates.sort((a, b) => {
    if (a.exact !== b.exact) return a.exact ? -1 : 1;
    return a.dist - b.dist;
  });
  const best = candidates[0];
  if (best.exact || candidates.length === 1 || best.dist <= 260) {
    return { x: best.x, y: best.y, matchedTitle: best.title };
  }
  return null;
}

/**
 * Executes a delegated desktop subtask using Halo's high-precision specialist Control Model
 * (`creds.model`) with crisp full-resolution screenshots + AX tree + full mouse/keyboard loop,
 * then returns a concise structured result to the Realtime voice model.
 */
async function runDelegatedControlSubtask(
  instruction: string,
  maxSteps: number,
  sessionId: string | null,
  signalRef?: AbortSignal,
): Promise<{
  ok: boolean;
  summary: string;
  stepsExecuted: number;
  recordedSteps: Array<Omit<RecordedStep, "id" | "timestamp">>;
}> {
  const { preset, creds } = getActiveProvider();
  const controlModelName = (creds.model || preset.defaultModel || "").trim();
  const effectiveVision = creds.visionEnabled;
  const controlTools = getToolsForMode("control", effectiveVision);
  const systemPrompt = buildSystemPrompt("control", effectiveVision, false);
  const stepCap = Math.min(Math.max(Math.round(maxSteps || 12), 3), 25);

  agentStatusText.set(`精准操控 · ${controlModelName}`);
  setCursorStatus("精准操控中…", undefined, "spinner");

  const initialObs = await captureObservationMessage(
    `[来自实时语音助手的精准桌面操作委派]\n请用最高精度完成以下桌面操作并在完成后简要汇报结果（不要多余客套）：\n${instruction}`,
  );
  if (signalRef?.aborted) {
    return { ok: false, summary: "任务已取消", stepsExecuted: 0, recordedSteps: [] };
  }

  const subMessages: ChatMessage[] = [initialObs];
  const recordedSteps: Array<Omit<RecordedStep, "id" | "timestamp">> = [];
  let stepsExecuted = 0;

  for (let turn = 0; turn < stepCap; turn++) {
    if (signalRef?.aborted) {
      return { ok: false, summary: "任务已停止", stepsExecuted, recordedSteps };
    }

    setCursorStatus(`精准操控 (${turn + 1}/${stepCap})…`, undefined, "spinner");
    const response = await callModel({
      preset,
      creds,
      systemPrompt,
      messages: sanitizeMessageHistory(subMessages),
      tools: controlTools,
      signal: signalRef,
    });

    if (signalRef?.aborted) {
      return { ok: false, summary: "任务已停止", stepsExecuted, recordedSteps };
    }

    const cleanText = parseVoiceToneTag(parsePointTag(response.text).spokenText).cleanText;
    subMessages.push({
      role: "assistant",
      text: cleanText || response.text,
      toolCalls: response.toolCalls.length > 0 ? response.toolCalls : undefined,
    });

    if (response.toolCalls.length === 0) {
      return {
        ok: true,
        summary: cleanText || `已完成 ${stepsExecuted} 步桌面操作`,
        stepsExecuted,
        recordedSteps,
      };
    }

    for (const tc of response.toolCalls) {
      if (signalRef?.aborted) {
        return { ok: false, summary: "任务已停止", stepsExecuted, recordedSteps };
      }
      if (!tc.name || tc.parseError) {
        subMessages.push({
          role: "tool",
          toolCallId: tc.id,
          toolName: tc.name || "unknown",
          content: JSON.stringify({ error: tc.parseError || "Invalid tool call" }),
        });
        continue;
      }
      const res = await executeTool(tc.name, tc.arguments, "control", signalRef, sessionId);
      stepsExecuted += 1;
      appendTimeline(sessionId, {
        kind: "tool",
        title: res.summary,
        ok: res.ok,
      });
      if (res.ok && res.recordedStep) {
        recordedSteps.push(res.recordedStep);
        if (sessionId) {
          appendRecordedStep(sessionId, res.recordedStep);
        }
      }
      subMessages.push({
        role: "tool",
        toolCallId: tc.id,
        toolName: tc.name,
        content: res.content,
        images: res.images,
      });
    }
  }

  return {
    ok: true,
    summary: `已执行 ${stepsExecuted} 步操控任务（达到子任务步数上限）`,
    stepsExecuted,
    recordedSteps,
  };
}

async function executeTool(
  name: string,
  args: Record<string, unknown>,
  mode: AgentMode,
  signalRef?: AbortSignal,
  sessionId: string | null = runningSessionId,
): Promise<ToolExecOutcome> {
  const s = settings();

  if (s.mouseTakeoverGuard && name.startsWith("mouse_")) {
    const takeover = await Native.checkHumanTakeover(65);
    if (takeover.moved) {
      throw new Error("__HUMAN_TAKEOVER__");
    }
  }

  const cursorHint = cursorHintForTool(name, args);
  if (cursorHint) {
    setCursorStatus(cursorHint);
  }

  switch (name) {
    case "delegate_desktop_task": {
      const instruction = String(args.instruction ?? "").trim();
      if (!instruction) {
        return {
          ok: false,
          summary: "委派指令为空",
          content: JSON.stringify({ error: "instruction is required" }),
        };
      }
      const maxSteps = typeof args.max_steps === "number" ? args.max_steps : 12;
      const delegated = await runDelegatedControlSubtask(
        instruction,
        maxSteps,
        sessionId,
        signalRef,
      );
      return {
        ok: delegated.ok,
        summary: `精准操控完成 (${delegated.stepsExecuted} 步)`,
        content: JSON.stringify({
          ok: delegated.ok,
          stepsExecuted: delegated.stepsExecuted,
          summary: delegated.summary,
        }),
      };
    }

    case "update_plan": {
      const steps = normalizePlanSteps(args.steps);
      if (steps.length === 0) {
        return {
          ok: false,
          summary: "计划步骤为空",
          content: JSON.stringify({ error: "steps array must contain at least 1 step with title and status" }),
        };
      }
      liveTaskPlan.set(steps);
      const doneCount = steps.filter((st) => st.status === "done" || st.status === "skipped").length;
      const activeStep = steps.find((st) => st.status === "in_progress");
      const progressText = activeStep
        ? `规划 (${doneCount}/${steps.length}) · ${activeStep.title}`
        : `规划完成 (${doneCount}/${steps.length})`;
      setCursorStatus(buildPlanProgressLabel(progressText));
      return {
        ok: true,
        summary: progressText,
        content: JSON.stringify({ ok: true, stepCount: steps.length, completed: doneCount }),
      };
    }

    case "web_search": {
      const query = String(args.query ?? "").trim();
      const maxResults = typeof args.max_results === "number" ? args.max_results : 6;
      const res = await webSearch(query, maxResults, signalRef);
      const summary = res.ok
        ? `搜索网页 "${query.slice(0, 22)}${query.length > 22 ? "…" : ""}" (${res.results.length} 条)`
        : `搜索失败: ${res.error || query}`;
      return {
        ok: res.ok,
        summary,
        content: JSON.stringify(res),
      };
    }

    case "web_fetch": {
      const url = String(args.url ?? "").trim();
      const maxChars = typeof args.max_chars === "number" ? args.max_chars : 8000;
      const res = await webFetch(url, maxChars, signalRef);
      const summary = res.ok
        ? `读取网页 ${res.title ? res.title.slice(0, 24) : url.slice(0, 28)}`
        : `读取网页失败: ${res.error || url.slice(0, 28)}`;
      return {
        ok: res.ok,
        summary,
        content: JSON.stringify(res),
      };
    }

    case "load_skill": {
      const skillName = String(args.name ?? "").trim();
      const relativeFile =
        typeof args.relative_file === "string" ? args.relative_file.trim() : undefined;
      const res = await loadSkillByName(skillName, relativeFile);
      return {
        ok: res.ok,
        summary: res.ok
          ? `加载技能 ${res.skillName || skillName}`
          : `加载技能失败: ${skillName}`,
        content: JSON.stringify(res),
      };
    }

    case "memory_save": {
      const content = String(args.content ?? "").trim();
      const category = (typeof args.category === "string" ? args.category : "fact") as MemoryCategory;
      const tags = Array.isArray(args.tags) ? args.tags.map(String) : [];
      const importance = typeof args.importance === "number" ? args.importance : 4;
      const res = await saveMemory({
        content,
        category,
        tags,
        importance,
        source: "explicit",
      });
      return {
        ok: true,
        summary: `${res.action === "updated" ? "更新记忆" : "记住"}: ${content.slice(0, 22)}${content.length > 22 ? "…" : ""}`,
        content: JSON.stringify({ ok: true, action: res.action, id: res.item.id }),
      };
    }

    case "memory_search": {
      const query = String(args.query ?? "").trim();
      const category = typeof args.category === "string" ? (args.category as MemoryCategory) : undefined;
      const limit = typeof args.limit === "number" ? args.limit : 6;
      const hits = searchMemories(query, { category, limit });
      return {
        ok: true,
        summary: `检索记忆 (${hits.length} 条)`,
        content: JSON.stringify({
          ok: true,
          count: hits.length,
          memories: hits.map((m) => ({
            id: m.id,
            category: m.category,
            content: m.content,
            tags: m.tags,
            importance: m.importance,
            updatedAt: new Date(m.updatedAt).toISOString().slice(0, 10),
          })),
        }),
      };
    }

    case "memory_forget": {
      const target = String(args.query_or_id ?? "").trim();
      const res = await forgetMemory(target);
      return {
        ok: true,
        summary: res.removedCount > 0 ? `遗忘 ${res.removedCount} 条记忆` : "未找到匹配记忆",
        content: JSON.stringify({ ok: true, ...res }),
      };
    }

    case "memory_update_profile": {
      const patch: Record<string, string> = {};
      if (typeof args.preferred_name === "string" && args.preferred_name.trim()) {
        patch.preferredName = args.preferred_name.trim();
      }
      if (typeof args.role === "string" && args.role.trim()) {
        patch.role = args.role.trim();
      }
      if (typeof args.preferences === "string" && args.preferences.trim()) {
        patch.preferences = args.preferences.trim();
      }
      if (typeof args.current_focus === "string" && args.current_focus.trim()) {
        patch.currentFocus = args.current_focus.trim();
      }
      if (typeof args.boundaries === "string" && args.boundaries.trim()) {
        patch.boundaries = args.boundaries.trim();
      }
      const updated = await updateMemoryProfile(patch);
      return {
        ok: true,
        summary: patch.preferredName ? `记住称呼「${patch.preferredName}」` : "更新个人画像",
        content: JSON.stringify({ ok: true, profile: updated }),
      };
    }

    case "capture_screen": {
      const { preset } = getActiveProvider();
      const cap: ScreenCaptureResult = await Native.captureScreen(1280, true, {
        aspectAlign: preset.protocol === "anthropic",
      });
      lastCaptureMeta = {
        imageWidth: cap.imageWidth,
        imageHeight: cap.imageHeight,
        logicalOriginX: cap.logicalOriginX ?? 0,
        logicalOriginY: cap.logicalOriginY ?? 0,
        logicalWidth: cap.logicalWidth,
        logicalHeight: cap.logicalHeight,
      };
      lastCaptureScreens = Array.isArray(cap.screens) ? cap.screens : [];
      const multiImages: ImageAttachment[] =
        lastCaptureScreens.length > 0
          ? lastCaptureScreens.map((sc) => ({
              base64: sc.base64,
              mimeType: sc.mimeType,
              label: sc.label,
            }))
          : [{ base64: cap.base64, mimeType: cap.mimeType }];
      const screenSuffix = lastCaptureScreens.length > 1 ? ` · ${lastCaptureScreens.length} 屏` : "";
      const label = `预览 ${cap.frontmostApp || "桌面"}${cap.frontmostWindow ? ` · ${cap.frontmostWindow.slice(0, 18)}` : ""}${screenSuffix}`;
      return {
        ok: true,
        summary: label,
        content: JSON.stringify({
          coordinateSpace: "image",
          imageWidth: cap.imageWidth,
          imageHeight: cap.imageHeight,
          logicalWidth: cap.logicalWidth,
          logicalHeight: cap.logicalHeight,
          screenCount: Math.max(1, lastCaptureScreens.length),
          screens: lastCaptureScreens.map((sc) => ({
            screen: sc.screenIndex,
            isCursorScreen: sc.isCursorScreen,
            imageWidth: sc.imageWidth,
            imageHeight: sc.imageHeight,
            logicalWidth: Math.round(sc.logicalWidth),
            logicalHeight: Math.round(sc.logicalHeight),
          })),
          cursorX: Math.round(cap.cursorX),
          cursorY: Math.round(cap.cursorY),
          frontmostApp: cap.frontmostApp,
          frontmostWindow: cap.frontmostWindow,
        }),
        images: multiImages,
      };
    }

    case "get_ui_tree": {
      const maxNodes = typeof args.max_nodes === "number" ? args.max_nodes : 120;
      const tree = await Native.getUiTree(maxNodes);
      const label = `预览界面 (${tree.frontmostApp || "Desktop"}, ${tree.nodes.length} 控件)`;
      return {
        ok: true,
        summary: label,
        content: JSON.stringify({
          coordinateSpace: "logical",
          usageHint: "Use node (cx, cy) with coordinate_space='logical' in mouse_click / mouse_move / annotate_screen.",
          ...tree,
        }),
      };
    }

    case "mouse_move": {
      const x = Number(args.x ?? 0);
      const y = Number(args.y ?? 0);
      const target = resolveTargetCoords({
        x,
        y,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      const rawLabel = typeof args.label === "string" ? args.label.trim() : "";
      const cursorLabel = rawLabel || "移动中…";
      const res = await Native.mouseAction({
        action: "move",
        x: target.coordinateSpace === "image" ? x : target.logicalX,
        y: target.coordinateSpace === "image" ? y : target.logicalY,
        coordinateSpace: target.coordinateSpace === "image" ? "image" : "logical",
        imageWidth: target.coordinateSpace === "image" ? target.screenMeta?.imageWidth : undefined,
        imageHeight: target.coordinateSpace === "image" ? target.screenMeta?.imageHeight : undefined,
        logicalOriginX: target.coordinateSpace === "image" ? target.screenMeta?.logicalOriginX : undefined,
        logicalOriginY: target.coordinateSpace === "image" ? target.screenMeta?.logicalOriginY : undefined,
        logicalWidth: target.coordinateSpace === "image" ? target.screenMeta?.logicalWidth : undefined,
        logicalHeight: target.coordinateSpace === "image" ? target.screenMeta?.logicalHeight : undefined,
        label: cursorLabel,
      });
      const stepLabel = rawLabel
        ? `${rawLabel} (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`
        : `移动至 (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`;
      return {
        ok: true,
        summary: stepLabel,
        content: JSON.stringify(res),
        recordedStep: {
          kind: "move",
          label: rawLabel || "移动鼠标",
          tool: "mouse_move",
          args: { label: rawLabel || undefined },
        },
      };
    }

    case "mouse_click": {
      const x = Number(args.x ?? 0);
      const y = Number(args.y ?? 0);
      const target = resolveTargetCoords({
        x,
        y,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      const button = args.button === "right" ? "right" : "left";
      const clicks = Number(args.clicks ?? 1);
      const action =
        button === "right"
          ? "right_click"
          : clicks >= 3
            ? "triple_click"
            : clicks === 2
              ? "double_click"
              : "click";
      const rawLabel = typeof args.label === "string" ? args.label.trim() : "";
      const cursorLabel =
        rawLabel || (button === "right" ? "右键中…" : clicks === 2 ? "双击中…" : "点击中…");

      // In Realtime mode, if coordinates came from visual guess (not logical AX), snap to exact
      // matching AX node `(cx, cy)` when uniquely found so clicks never drift!
      let snappedAx: { x: number; y: number; matchedTitle: string } | null = null;
      if (mode === "realtime" && target.coordinateSpace !== "logical" && rawLabel) {
        snappedAx = await snapRealtimeClickToAxTree(rawLabel, target.logicalX, target.logicalY);
      }

      const useLogical = Boolean(snappedAx) || target.coordinateSpace !== "image";
      const res = await Native.mouseAction({
        action,
        x: snappedAx ? snappedAx.x : target.coordinateSpace === "image" ? x : target.logicalX,
        y: snappedAx ? snappedAx.y : target.coordinateSpace === "image" ? y : target.logicalY,
        coordinateSpace: useLogical ? "logical" : "image",
        imageWidth: !useLogical ? target.screenMeta?.imageWidth : undefined,
        imageHeight: !useLogical ? target.screenMeta?.imageHeight : undefined,
        logicalOriginX: !useLogical ? target.screenMeta?.logicalOriginX : undefined,
        logicalOriginY: !useLogical ? target.screenMeta?.logicalOriginY : undefined,
        logicalWidth: !useLogical ? target.screenMeta?.logicalWidth : undefined,
        logicalHeight: !useLogical ? target.screenMeta?.logicalHeight : undefined,
        label: cursorLabel,
      });
      const stepLabel = rawLabel
        ? `${rawLabel} (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`
        : `${action} (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`;
      return {
        ok: true,
        summary: stepLabel,
        content: JSON.stringify(res),
        recordedStep: {
          kind: "click",
          label: rawLabel || (button === "right" ? "右键点击" : clicks === 2 ? "双击" : "点击"),
          tool: "mouse_click",
          args: { button, clicks, label: rawLabel || undefined },
        },
      };
    }

    case "mouse_drag": {
      const fx = Number(args.from_x ?? 0);
      const fy = Number(args.from_y ?? 0);
      const tx = Number(args.to_x ?? 0);
      const ty = Number(args.to_y ?? 0);
      const target = resolveTargetCoords({
        x: fx,
        y: fy,
        x2: tx,
        y2: ty,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      const res = await Native.mouseAction({
        action: "drag",
        x: target.coordinateSpace === "image" ? fx : target.logicalX,
        y: target.coordinateSpace === "image" ? fy : target.logicalY,
        x2: target.coordinateSpace === "image" ? tx : (target.logicalX2 ?? tx),
        y2: target.coordinateSpace === "image" ? ty : (target.logicalY2 ?? ty),
        coordinateSpace: target.coordinateSpace === "image" ? "image" : "logical",
        imageWidth: target.coordinateSpace === "image" ? target.screenMeta?.imageWidth : undefined,
        imageHeight: target.coordinateSpace === "image" ? target.screenMeta?.imageHeight : undefined,
        logicalOriginX: target.coordinateSpace === "image" ? target.screenMeta?.logicalOriginX : undefined,
        logicalOriginY: target.coordinateSpace === "image" ? target.screenMeta?.logicalOriginY : undefined,
        logicalWidth: target.coordinateSpace === "image" ? target.screenMeta?.logicalWidth : undefined,
        logicalHeight: target.coordinateSpace === "image" ? target.screenMeta?.logicalHeight : undefined,
        label: "拖拽中…",
      });
      return {
        ok: true,
        summary: `拖拽至 (${Math.round(target.logicalX2 ?? tx)}, ${Math.round(target.logicalY2 ?? ty)})`,
        content: JSON.stringify(res),
        recordedStep: {
          kind: "drag",
          label: "拖拽界面元素",
          tool: "mouse_drag",
          args: {},
        },
      };
    }

    case "mouse_scroll": {
      const x = Number(args.x ?? 400);
      const y = Number(args.y ?? 400);
      const dy = Number(args.dy ?? -240);
      const dx = Number(args.dx ?? 0);
      const target = resolveTargetCoords({
        x,
        y,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      const res = await Native.mouseAction({
        action: "scroll",
        x: target.coordinateSpace === "image" ? x : target.logicalX,
        y: target.coordinateSpace === "image" ? y : target.logicalY,
        dx,
        dy,
        coordinateSpace: target.coordinateSpace === "image" ? "image" : "logical",
        imageWidth: target.coordinateSpace === "image" ? target.screenMeta?.imageWidth : undefined,
        imageHeight: target.coordinateSpace === "image" ? target.screenMeta?.imageHeight : undefined,
        logicalOriginX: target.coordinateSpace === "image" ? target.screenMeta?.logicalOriginX : undefined,
        logicalOriginY: target.coordinateSpace === "image" ? target.screenMeta?.logicalOriginY : undefined,
        logicalWidth: target.coordinateSpace === "image" ? target.screenMeta?.logicalWidth : undefined,
        logicalHeight: target.coordinateSpace === "image" ? target.screenMeta?.logicalHeight : undefined,
        label: "滚动中…",
      });
      return {
        ok: true,
        summary: `滚动 dy=${dy}`,
        content: JSON.stringify(res),
        recordedStep: {
          kind: "scroll",
          label: dy < 0 ? "向下滚动" : "向上滚动",
          tool: "mouse_scroll",
          args: { dx, dy },
        },
      };
    }

    case "keyboard_type": {
      const text = String(args.text ?? "");
      const pressEnter = Boolean(args.press_enter);
      await Native.keyboardType(text, pressEnter);
      const label = `输入 "${text.slice(0, 24)}${text.length > 24 ? "…" : ""}"`;
      return {
        ok: true,
        summary: label,
        content: JSON.stringify({ ok: true, typedLength: text.length }),
        recordedStep: {
          kind: "type",
          label,
          tool: "keyboard_type",
          args: { text, press_enter: pressEnter },
        },
      };
    }

    case "keyboard_hotkey": {
      const keys = Array.isArray(args.keys) ? args.keys.map(String) : [];
      await Native.keyboardHotkey(keys);
      const label = `快捷键 ${keys.join("+")}`;
      return {
        ok: true,
        summary: label,
        content: JSON.stringify({ ok: true, keys }),
        recordedStep: {
          kind: "hotkey",
          label,
          tool: "keyboard_hotkey",
          args: { keys },
        },
      };
    }

    case "run_applescript": {
      return {
        ok: false,
        summary: "已禁用脚本操控界面，请改用鼠标与键盘",
        content: JSON.stringify({
          error:
            "GUI scripting via AppleScript is disabled. Use mouse_move, mouse_click, mouse_drag, mouse_scroll, keyboard_type, and keyboard_hotkey instead.",
        }),
      };
    }

    case "run_shell": {
      const command = String(args.command ?? "");
      if (isForbiddenGuiShellCommand(command)) {
        return {
          ok: false,
          summary: "禁止使用脚本模拟鼠标/窗口操作",
          content: JSON.stringify({
            error:
              "Using shell scripts (osascript/cliclick/System Events/CGEvent) to move/click/drag/resize/zoom UI is forbidden. Perform GUI operations directly with mouse_move, mouse_click, mouse_drag, mouse_scroll, keyboard_type, and keyboard_hotkey.",
          }),
        };
      }
      const cwd = typeof args.cwd === "string" ? args.cwd : undefined;
      const res = await Native.runShell(command, cwd);
      const summary = `$ ${command.slice(0, 32)}${command.length > 32 ? "…" : ""}`;
      return {
        ok: res.exitCode === 0 && !res.timedOut,
        summary,
        content: JSON.stringify(res),
      };
    }

    case "open_app": {
      const appName = String(args.name ?? "").trim();
      await Native.openTarget({ app: appName });
      // Wait briefly for the target app to come to the front so the next step doesn't click prematurely
      let frontmostApp = "";
      let frontmostWindow = "";
      const targetLower = appName.toLowerCase();
      for (let attempt = 0; attempt < 5; attempt++) {
        await sleepAbortable(130, signalRef);
        if (signalRef?.aborted) break;
        const info = await Native.getFrontmostInfo().catch(() => null);
        if (info) {
          frontmostApp = info.appName;
          frontmostWindow = info.windowTitle;
          if (
            frontmostApp &&
            (frontmostApp.toLowerCase().includes(targetLower) ||
              targetLower.includes(frontmostApp.toLowerCase()))
          ) {
            break;
          }
        }
      }
      return {
        ok: true,
        summary: `打开应用 ${appName}`,
        content: JSON.stringify({
          ok: true,
          app: appName,
          frontmostApp: frontmostApp || undefined,
          frontmostWindow: frontmostWindow || undefined,
        }),
        recordedStep: {
          kind: "open",
          label: `打开应用 ${appName}`,
          tool: "open_app",
          args: { name: appName },
          app: appName,
        },
      };
    }

    case "open_url": {
      const url = String(args.url ?? "").trim();
      await Native.openTarget({ url });
      await sleepAbortable(320, signalRef);
      const info = await Native.getFrontmostInfo().catch(() => null);
      return {
        ok: true,
        summary: `打开链接 ${url.slice(0, 32)}`,
        content: JSON.stringify({
          ok: true,
          url,
          frontmostApp: info?.appName || undefined,
          frontmostWindow: info?.windowTitle || undefined,
        }),
        recordedStep: {
          kind: "open",
          label: `打开链接 ${url.slice(0, 36)}`,
          tool: "open_url",
          args: { url },
        },
      };
    }

    case "clipboard_read": {
      const res = await Native.clipboardRead();
      return {
        ok: true,
        summary: "读取剪贴板",
        content: JSON.stringify(res),
      };
    }

    case "clipboard_write": {
      const text = String(args.text ?? "");
      await Native.clipboardWrite(text);
      return {
        ok: true,
        summary: "写入剪贴板",
        content: JSON.stringify({ ok: true }),
        recordedStep: {
          kind: "clipboard",
          label: "写入剪贴板",
          tool: "clipboard_write",
          args: { text },
        },
      };
    }

    case "annotate_screen": {
      const rawX = Number(args.x ?? 100);
      const rawY = Number(args.y ?? 100);
      const rawW = Number(args.width ?? 88);
      const rawH = Number(args.height ?? 44);
      const target = resolveTargetCoords({
        x: rawX,
        y: rawY,
        w: rawW,
        h: rawH,
        coordinateSpace: args.coordinate_space,
        screen: args.screen,
      });
      const label = String(args.label ?? "这里").trim() || "这里";
      const spokenText = typeof args.spoken_text === "string" ? args.spoken_text.trim() : "";
      const boxW = Math.max(40, target.logicalW ?? rawW);
      const boxH = Math.max(28, target.logicalH ?? rawH);
      // Fly Halo's 120Hz virtual cursor along a Bezier arc and trace a live hand-drawn circle.
      circleVirtualCursorAt(target.logicalX, target.logicalY, label, boxW, boxH, 5.6);
      return {
        ok: true,
        summary: `画圈引导 "${label}"`,
        content: JSON.stringify({
          ok: true,
          x: target.logicalX,
          y: target.logicalY,
          width: boxW,
          height: boxH,
          spokeSimultaneously: Boolean(spokenText),
        }),
        annotatedTarget: { x: target.logicalX, y: target.logicalY, width: boxW, height: boxH, label },
        spokenText: spokenText || undefined,
        recordedStep: {
          kind: "annotate",
          label: `画圈引导 "${label}"`,
          tool: "annotate_screen",
          args: { label },
        },
      };
    }

    case "wait": {
      const ms = Math.min(Math.max(Number(args.ms ?? 600), 100), 5000);
      await sleepAbortable(ms, signalRef);
      return {
        ok: true,
        summary: `等待 ${ms}ms`,
        content: JSON.stringify({ waitedMs: ms }),
        recordedStep: {
          kind: "wait",
          label: `等待 ${ms}ms`,
          tool: "wait",
          args: { ms },
        },
      };
    }

    default:
      if (isMcpToolName(name)) {
        const mcpRes = await executeMcpTool(name, args);
        return {
          ok: mcpRes.ok,
          summary: mcpRes.summary,
          content: mcpRes.content,
        };
      }
      return {
        ok: false,
        summary: `未知工具 ${name}`,
        content: JSON.stringify({ error: `Unknown tool: ${name}` }),
      };
  }
}

function appendMissingToolPlaceholders(
  remainingCalls: ToolCall[],
  reason: string,
): void {
  for (const tc of remainingCalls) {
    liveMessages.push({
      role: "tool",
      toolCallId: tc.id,
      toolName: tc.name,
      content: JSON.stringify({ interrupted: true, reason }),
    });
  }
}

async function captureObservationMessage(promptPrefix: string): Promise<ChatMessage> {
  const { preset, creds } = getActiveProvider();
  let turnContext = promptPrefix;
  const images: ImageAttachment[] = [];

  if (creds.visionEnabled) {
    try {
      const cap = await Native.captureScreen(1280, true, {
        aspectAlign: preset.protocol === "anthropic",
      });
      lastCaptureMeta = {
        imageWidth: cap.imageWidth,
        imageHeight: cap.imageHeight,
        logicalOriginX: cap.logicalOriginX ?? 0,
        logicalOriginY: cap.logicalOriginY ?? 0,
        logicalWidth: cap.logicalWidth,
        logicalHeight: cap.logicalHeight,
      };
      lastCaptureScreens = Array.isArray(cap.screens) ? cap.screens : [];
      if (lastCaptureScreens.length > 0) {
        for (const sc of lastCaptureScreens) {
          images.push({ base64: sc.base64, mimeType: sc.mimeType, label: sc.label });
        }
      } else {
        images.push({ base64: cap.base64, mimeType: cap.mimeType });
      }
      const multiNote =
        lastCaptureScreens.length > 1
          ? `, ${lastCaptureScreens.length} displays captured (screen 1 is cursor primary focus)`
          : "";
      turnContext += `\nFrontmost app: ${cap.frontmostApp || "Desktop"} (${cap.frontmostWindow || "no title"}), screen ${cap.imageWidth}x${cap.imageHeight} (logical ${Math.round(cap.logicalWidth)}x${Math.round(cap.logicalHeight)})${multiNote}.`;
    } catch {
      const tree = await Native.getUiTree(80).catch(() => null);
      if (tree) {
        turnContext += `\nScreen capture unavailable; UI tree (coordinateSpace=logical): ${JSON.stringify(tree).slice(0, 4000)}`;
      }
    }
  } else {
    const tree = await Native.getUiTree(80).catch(() => null);
    if (tree) {
      turnContext += `\nFrontmost UI tree (coordinateSpace=logical): ${JSON.stringify(tree).slice(0, 4000)}`;
    }
  }

  return {
    role: "user",
    text: turnContext,
    images: images.length > 0 ? images : undefined,
  };
}

async function runRealtimeSessionTurn(
  runId: number,
  sessionId: string,
  userPrompt: string,
  forceSpeakOutcome = false,
  resumeCursor = false,
): Promise<boolean> {
  const s = settings();
  const { preset, creds } = getActiveProvider();
  if (!supportsNativeRealtime(preset)) {
    return false;
  }

  const hybridEnabled = s.hybridRealtimeControl;
  const controlModelName = (creds.model || preset.defaultModel || "").trim();
  const tools = getToolsForMode("realtime", false, hybridEnabled);
  const systemPrompt = buildLiveRealtimeSystemPrompt(hybridEnabled, controlModelName, userPrompt);

  const abortCtrl = new AbortController();
  currentAbort = abortCtrl;
  runningSessionId = sessionId;
  const signalRef = abortCtrl.signal;

  agentStatus.set("running");
  agentStatusText.set(
    hybridEnabled
      ? `实时协同 · ${creds.realtimeModel || preset.defaultRealtimeModel || ""} + ${controlModelName}`
      : `实时对话 · ${creds.realtimeModel || preset.defaultRealtimeModel || ""}`,
  );
  setCursorStatus("实时连接中…", undefined, "spinner", undefined, {
    resumeFromLast: resumeCursor,
  });

  let streamingItemId: string | null = null;
  let handoffToSpeech = false;
  let pointedToTarget = false;
  let handledTurn = false;
  let pausedByTakeover = false;

  try {
    const res = await runRealtimeTurn({
      preset,
      creds,
      systemPrompt,
      userText: userPrompt,
      tools,
      signal: signalRef,
      callbacks: {
        onScreenFrame: (screen) => {
          lastCaptureMeta = {
            imageWidth: screen.imageWidth,
            imageHeight: screen.imageHeight,
            logicalOriginX: screen.logicalOriginX,
            logicalOriginY: screen.logicalOriginY,
            logicalWidth: screen.logicalWidth,
            logicalHeight: screen.logicalHeight,
          };
          lastCaptureScreens = [screen];
        },
        onPointTag: (point, screen) => {
          if (triggerCursorPointFromTag(point, screen, sessionId, "normalized")) {
            pointedToTarget = true;
          }
        },
        onTextDelta: (_delta, accumulated) => {
          if (!accumulated || runId !== activeRunId) return;
          if (!streamingItemId) {
            streamingItemId = appendTimeline(sessionId, {
              kind: "assistant",
              title: accumulated,
            });
          } else {
            updateTimelineTitle(sessionId, streamingItemId, accumulated);
          }
          setCursorStatus("说话中…");
        },
        onToolCall: async (name, args) => {
          if (replayStage() === "intent") {
            replayStage.set("steps");
          }
          agentStatusText.set(`实时执行 ${name}…`);
          try {
            const outcome = await executeTool(name, args, "realtime", signalRef, sessionId);
            if (name === "annotate_screen" && outcome.ok) {
              pointedToTarget = true;
            }
            appendTimeline(sessionId, {
              kind: "tool",
              title: outcome.summary,
              ok: outcome.ok,
            });
            if (outcome.ok && outcome.recordedStep) {
              appendRecordedStep(sessionId, outcome.recordedStep);
            }
            return { content: outcome.content, ok: outcome.ok };
          } catch (err) {
            if (err instanceof Error && err.message === "__HUMAN_TAKEOVER__") {
              pausedByTakeover = true;
              throw err;
            }
            const errMsg = err instanceof Error ? err.message : String(err);
            appendTimeline(sessionId, {
              kind: "tool",
              title: `${name} 失败`,
              detail: errMsg,
              ok: false,
            });
            return { content: JSON.stringify({ error: errMsg }), ok: false };
          }
        },
        onNativeAudioChunk: (pcm24Base64) => {
          if (forceSpeakOutcome || replayStage() !== "idle") {
            replayStage.set("speak");
            agentStatusText.set("语音播报中…");
          }
          setCursorStatus("说话中…");
          void Native.voiceStreamPlayPcm(pcm24Base64, 24000).catch(() => undefined);
        },
      },
    });

    if (runId !== activeRunId) return true;

    const parsedRtPoint = parsePointTag(res.text);
    const parsedRtTone = parseVoiceToneTag(parsedRtPoint.spokenText);
    const cleanRtText = parsedRtTone.cleanText;

    if (!pointedToTarget && parsedRtPoint.x !== null && parsedRtPoint.y !== null) {
      pointedToTarget = triggerCursorPointFromTag(parsedRtPoint, undefined, sessionId, "normalized");
    }

    if (cleanRtText) {
      if (!streamingItemId) {
        appendTimeline(sessionId, {
          kind: "assistant",
          title: cleanRtText,
        });
      } else {
        updateTimelineTitle(sessionId, streamingItemId, cleanRtText);
      }
      saveSessionOutcome(sessionId, cleanRtText);
    }
    liveMessages.push({ role: "assistant", text: cleanRtText || res.text });

    if (res.usedNativeAudio) {
      // Wait for buffered native Realtime PCM stream to finish playing before returning the cursor home
      await waitForSpeechPlaybackFinish(signalRef, 15_000);
    } else if (cleanRtText) {
      if (forceSpeakOutcome || replayStage() !== "idle") {
        replayStage.set("speak");
        agentStatusText.set("语音播报中…");
      }
      handoffToSpeech = await speakTextIfReady(
        extractSpokenSummary(cleanRtText),
        forceSpeakOutcome,
        undefined,
        parsedRtTone.toneInstruct ?? undefined,
        userPrompt,
        forceSpeakOutcome,
      );
      if (handoffToSpeech && (forceSpeakOutcome || replayStage() === "speak")) {
        await waitForSpeechPlaybackFinish(signalRef);
      }
    }

    handledTurn = true;
    if (runId === activeRunId) {
      replayStage.set("idle");
      agentStatus.set("idle");
      agentStatusText.set("实时就绪");
    }

    return true;
  } catch (err) {
    if (runId !== activeRunId) return true;
    if (pausedByTakeover || (err instanceof Error && err.message === "__HUMAN_TAKEOVER__")) {
      handledTurn = true;
      agentStatus.set("paused");
      agentStatusText.set("检测到人工移动鼠标，已暂停");
      playSfx("stop");
      appendTimeline(sessionId, {
        kind: "system",
        title: "已自动暂停：检测到人工移动鼠标",
        detail: "点击「继续」恢复执行，或「停止」结束任务。",
      });
      return true;
    }
    if (signalRef.aborted) {
      handledTurn = true;
      agentStatus.set("idle");
      agentStatusText.set("已停止");
      return true;
    }
    // If realtime WebSocket handshake fails (e.g., proxy/endpoint doesn't support WS), fall back cleanly
    const msg = err instanceof Error ? err.message : String(err);
    appendTimeline(sessionId, {
      kind: "system",
      title: `实时通道已切换至标准执行模式`,
      detail: msg,
    });
    return false;
  } finally {
    if (runId === activeRunId) {
      if (currentAbort === abortCtrl) {
        currentAbort = null;
      }
      runningSessionId = null;
      if (handledTurn) {
        pendingReplaceStepsSessionId = null;
        replayStage.set("idle");
      }
      if (handledTurn && !handoffToSpeech && !pointedToTarget) {
        hideVirtualCursor();
      }
    }
  }
}

async function runLoop(
  runId: number,
  sessionId: string,
  forceSpeakOutcome = false,
): Promise<void> {
  if (runId !== activeRunId) return;

  const s = settings();
  const { preset, creds } = getActiveProvider();
  const effectiveVision = creds.visionEnabled;
  const tools = getToolsForMode("control", effectiveVision);
  const baseSystemPrompt = buildSystemPrompt(
    "control",
    effectiveVision,
    s.voiceAutoSpeak,
    liveOriginalGoal || activeAgent()?.prompt || "",
  );
  const maxTurns = Math.max(DEFAULT_LONG_TASK_TURN_CAP, s.maxSteps || 20);

  const abortCtrl = new AbortController();
  currentAbort = abortCtrl;
  runningSessionId = sessionId;
  const signalRef = abortCtrl.signal;

  agentStatus.set("running");
  let lastFailedSig = "";
  let repeatFailCount = 0;
  let lastActionSig = "";
  let repeatSameActionCount = 0;
  let handoffToSpeech = false;
  let pointedToTarget = false;
  let lastAnnotatedTarget: {
    x: number;
    y: number;
    width: number;
    height: number;
    label: string;
  } | null = null;
  let spokeInPreviousToolTurn = false;
  let turnCount = 0;

  try {
    while (true) {
      if (signalRef.aborted || runId !== activeRunId) {
        if (runId === activeRunId) {
          agentStatus.set("idle");
          agentStatusText.set("已停止");
        }
        return;
      }

      // Inject any mid-flight user steering messages queued while Halo was executing tools
      if (livePendingSteers.length > 0) {
        const steers = livePendingSteers.splice(0, livePendingSteers.length);
        pendingSteerCount.set(0);
        const mergedSteer = steers.join("\n");
        const steerMsg = await captureObservationMessage(
          `[用户运行中补充/纠偏指令]: ${mergedSteer}`,
        );
        if (signalRef.aborted || runId !== activeRunId) return;
        liveMessages.push(steerMsg);
      }

      turnCount += 1;
      if (turnCount > maxTurns) {
        const capSummary =
          "任务已达到单次连续执行步数上限，为避免无限循环已自动暂停。可输入「继续」接着推进未完成步骤。";
        agentStatus.set("paused");
        agentStatusText.set("已达安全轮次上限，可继续");
        playSfx("stop");
        appendTimeline(sessionId, {
          kind: "system",
          title: "已达单次长任务安全轮次上限",
          detail: capSummary,
        });
        return;
      }

      // Always heal history before compaction/model call to guarantee valid tool_calls pairing
      liveMessages = sanitizeMessageHistory(liveMessages);

      const compacted = await compactConversationIfNeeded({
        preset,
        creds,
        baseSystemPrompt,
        messages: liveMessages,
        existingSummary: liveMemorySummary,
        compactedCount: liveCompactedCount,
        originalGoal: liveOriginalGoal,
        plan: liveTaskPlan(),
        signal: signalRef,
      });

      if (signalRef.aborted || runId !== activeRunId) return;

      liveMessages = compacted.messages;
      if (compacted.compacted) {
        liveMemorySummary = compacted.memorySummary;
        liveCompactedCount = compacted.compactedCount;
      }

      const currentSession = activeAgent();
      const recorded = currentSession?.recordedSteps.length ?? 0;
      const activeModelName = (creds.model || preset.defaultModel || "").trim();
      const planCursorLabel = buildPlanProgressLabel("思考中…");
      agentStatusText.set(
        liveTaskPlan().length > 0
          ? planCursorLabel
          : recorded > 0
            ? `${activeModelName} · 已记录 ${recorded} 步`
            : activeModelName || "执行中…",
      );
      setCursorStatus(planCursorLabel, undefined, "spinner");

      const wrapUpNote =
        turnCount >= maxTurns - 2
          ? "\n\n[System notice: you are approaching the safety turn ceiling for this run. Finish the remaining critical step or summarize clearly what is done and what remains.]"
          : "";
      const effectivePrompt =
        buildEffectiveSystemPrompt(baseSystemPrompt, liveMemorySummary, {
          originalGoal: liveOriginalGoal,
          plan: liveTaskPlan(),
        }) + wrapUpNote;

      let response;
      try {
        response = await callModel({
          preset,
          creds,
          systemPrompt: effectivePrompt,
          messages: liveMessages,
          tools,
          signal: signalRef,
        });
      } catch (callErr) {
        if (!signalRef.aborted && runId === activeRunId && isContextOverflowError(callErr)) {
          agentStatusText.set("整理步骤上下文…");
          setCursorStatus("整理上下文…");
          const forced = await compactConversationIfNeeded({
            preset,
            creds,
            baseSystemPrompt,
            messages: liveMessages,
            existingSummary: liveMemorySummary,
            compactedCount: liveCompactedCount,
            originalGoal: liveOriginalGoal,
            plan: liveTaskPlan(),
            signal: signalRef,
            force: true,
          });
          if (signalRef.aborted || runId !== activeRunId) return;
          liveMessages = forced.messages;
          liveMemorySummary = forced.memorySummary;
          liveCompactedCount = forced.compactedCount;
          setCursorStatus(buildPlanProgressLabel("思考中…"));
          response = await callModel({
            preset,
            creds,
            systemPrompt: buildEffectiveSystemPrompt(baseSystemPrompt, liveMemorySummary, {
              originalGoal: liveOriginalGoal,
              plan: liveTaskPlan(),
            }),
            messages: liveMessages,
            tools,
            signal: signalRef,
          });
        } else {
          throw callErr;
        }
      }

      if (signalRef.aborted || runId !== activeRunId) return;

      const parsedPoint = parsePointTag(response.text);
      const parsedTone = parseVoiceToneTag(parsedPoint.spokenText);
      const displayText = parsedTone.cleanText;

      if (displayText) {
        appendTimeline(sessionId, {
          kind: "assistant",
          title: displayText,
        });
      }

      liveMessages.push({
        role: "assistant",
        text: displayText || response.text,
        toolCalls: response.toolCalls.length > 0 ? response.toolCalls : undefined,
      });

      if (parsedPoint.x !== null && parsedPoint.y !== null) {
        pointedToTarget = triggerCursorPointFromTag(parsedPoint, undefined, sessionId);
      }

      if (response.toolCalls.length === 0) {
        // Mark any still-in-progress plan steps cleanly if the model wrapped up
        if (liveTaskPlan().some((st) => st.status === "in_progress")) {
          liveTaskPlan.update((prev) =>
            prev.map((st) => (st.status === "in_progress" ? { ...st, status: "done" } : st)),
          );
        }
        if (displayText) {
          saveSessionOutcome(sessionId, displayText);
          void consolidateMemoryFromTurn({
            preset,
            creds,
            userPrompt: liveOriginalGoal || activeAgent()?.prompt || "",
            assistantReply: displayText,
          });
        }
        playSfx("done");
        if (displayText && !spokeInPreviousToolTurn) {
          const lastUserText =
            liveOriginalGoal ||
            ([...liveMessages].reverse().find((m) => m.role === "user")?.text ?? "");
          // If an earlier tool call drew a circle, refresh its hold RIGHT as speech starts
          if (lastAnnotatedTarget && parsedPoint.x === null) {
            circleVirtualCursorAt(
              lastAnnotatedTarget.x,
              lastAnnotatedTarget.y,
              lastAnnotatedTarget.label,
              lastAnnotatedTarget.width,
              lastAnnotatedTarget.height,
              5.6,
            );
          }
          if (forceSpeakOutcome || replayStage() !== "idle") {
            replayStage.set("speak");
            agentStatusText.set("语音播报中…");
          }
          const spokenPayload = extractSpokenSummary(displayText);
          handoffToSpeech = await speakTextIfReady(
            spokenPayload,
            forceSpeakOutcome,
            undefined,
            parsedTone.toneInstruct ?? undefined,
            lastUserText,
            forceSpeakOutcome,
          );
          if (handoffToSpeech && (forceSpeakOutcome || replayStage() === "speak")) {
            await waitForSpeechPlaybackFinish(signalRef);
          }
        } else if (spokeInPreviousToolTurn && (forceSpeakOutcome || replayStage() === "speak")) {
          await waitForSpeechPlaybackFinish(signalRef);
        }
        if (runId === activeRunId) {
          replayStage.set("idle");
          if (!signalRef.aborted) {
            agentStatus.set("idle");
            agentStatusText.set("已完成");
          }
        }
        return;
      }

      // Reset per-turn simultaneous-speech guard whenever a new tool batch begins
      spokeInPreviousToolTurn = false;

      for (let tcIdx = 0; tcIdx < response.toolCalls.length; tcIdx++) {
        const tc = response.toolCalls[tcIdx];
        if (signalRef.aborted || runId !== activeRunId) {
          appendMissingToolPlaceholders(
            response.toolCalls.slice(tcIdx),
            "Task stopped by user before tool execution.",
          );
          if (runId === activeRunId) {
            agentStatus.set("idle");
            agentStatusText.set("已停止");
          }
          return;
        }

        if (!tc.name || tc.parseError) {
          const errDetail = tc.parseError || "Tool call name was empty";
          appendTimeline(sessionId, {
            kind: "tool",
            title: `${tc.name || "工具"} 参数解析失败`,
            detail: errDetail,
            ok: false,
          });
          liveMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name || "unknown",
            content: JSON.stringify({
              error: errDetail,
              hint: "Retry with valid JSON object arguments matching the tool schema.",
            }),
          });
          continue;
        }

        if (replayStage() === "intent") {
          replayStage.set("steps");
        }
        agentStatusText.set(`执行 ${tc.name}…`);
        try {
          const result = await executeTool(tc.name, tc.arguments, "control", signalRef, sessionId);
          if (runId !== activeRunId) return;

          if (tc.name === "annotate_screen" && result.ok) {
            pointedToTarget = true;
            if (result.annotatedTarget) {
              lastAnnotatedTarget = result.annotatedTarget;
            }
            if (result.spokenText) {
              const lastUserText =
                liveOriginalGoal ||
                ([...liveMessages].reverse().find((m) => m.role === "user")?.text ?? "");
              saveSessionOutcome(sessionId, result.spokenText);
              appendTimeline(sessionId, {
                kind: "assistant",
                title: result.spokenText,
              });
              if (forceSpeakOutcome || replayStage() !== "idle") {
                replayStage.set("speak");
              }
              const started = await speakTextIfReady(
                result.spokenText,
                forceSpeakOutcome || settings().voiceAutoSpeak,
                undefined,
                undefined,
                lastUserText,
                forceSpeakOutcome,
              );
              if (started) {
                handoffToSpeech = true;
                spokeInPreviousToolTurn = true;
              }
            }
          }
          appendTimeline(sessionId, {
            kind: "tool",
            title: result.summary,
            ok: result.ok,
          });
          if (result.ok && result.recordedStep) {
            appendRecordedStep(sessionId, result.recordedStep);
          }

          const sig = `${tc.name}:${JSON.stringify(tc.arguments)}`;
          let finalContent = result.content;
          if (!result.ok) {
            if (sig === lastFailedSig) {
              repeatFailCount += 1;
            } else {
              lastFailedSig = sig;
              repeatFailCount = 1;
            }
            if (repeatFailCount >= 3) {
              finalContent +=
                "\n[System hint: this exact tool call has failed 3 times consecutively; switch to a different approach or ask the user.]";
              repeatFailCount = 0;
            }
            lastActionSig = "";
            repeatSameActionCount = 0;
          } else {
            lastFailedSig = "";
            repeatFailCount = 0;
            // Detect no-progress loops (e.g. clicking the exact same spot or looping capture_screen)
            if (tc.name !== "mouse_scroll" && tc.name !== "wait" && sig === lastActionSig) {
              repeatSameActionCount += 1;
            } else {
              lastActionSig = sig;
              repeatSameActionCount = 1;
            }
            if (repeatSameActionCount >= 4) {
              finalContent +=
                "\n[System hint: you repeated this exact tool call 4 times in a row. Check if the UI actually changed; if stuck, try a different coordinate/shortcut/strategy instead of repeating.]";
              repeatSameActionCount = 0;
            }
          }

          liveMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: finalContent,
            images: result.images,
          });
        } catch (err) {
          if (err instanceof Error && err.message === "__HUMAN_TAKEOVER__") {
            // Synthesize clean tool responses for this and all remaining calls so Resume never hits HTTP 400!
            appendMissingToolPlaceholders(
              response.toolCalls.slice(tcIdx),
              "Paused automatically because the user moved the physical mouse.",
            );
            if (runId === activeRunId) {
              agentStatus.set("paused");
              agentStatusText.set("检测到人工移动鼠标，已暂停");
              hideVirtualCursor();
              playSfx("stop");
              appendTimeline(sessionId, {
                kind: "system",
                title: "已自动暂停：检测到人工移动鼠标",
                detail: "点击「继续」恢复执行（会自动重新观察屏幕），或直接输入补充指令。",
              });
            }
            return;
          }
          const errMsg = err instanceof Error ? err.message : String(err);
          appendTimeline(sessionId, {
            kind: "tool",
            title: `${tc.name} 失败`,
            detail: errMsg,
            ok: false,
          });
          liveMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: JSON.stringify({ error: errMsg }),
          });
        }
      }
    }
  } catch (err) {
    if (runId !== activeRunId) return;
    if (signalRef.aborted) {
      agentStatus.set("idle");
      agentStatusText.set("已停止");
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
    lastFailedTaskPrompt = liveOriginalGoal || activeAgent()?.prompt || "";
    agentStatus.set("error");
    agentStatusText.set("执行出错");
    playSfx("error");
    appendTimeline(sessionId, {
      kind: "system",
      title: "请求或执行失败",
      detail: msg,
      ok: false,
    });
  } finally {
    if (runId === activeRunId) {
      if (currentAbort === abortCtrl) {
        currentAbort = null;
      }
      runningSessionId = null;
      pendingReplaceStepsSessionId = null;
      replayStage.set("idle");
      if (!handoffToSpeech && !pointedToTarget && agentStatus() !== "paused") {
        hideVirtualCursor();
      }
    }
  }
}

/**
 * Starts a Full-Duplex Live Realtime Voice Call using the active Realtime provider
 * (Gemini Live / Qwen-Omni-Realtime / OpenAI Realtime) with unified adaptive screen perception
 * (Accessibility UI tree + smart on-demand visual frames).
 */
export async function startRealtimeLiveCall(): Promise<void> {
  if (realtimeLiveActive() || realtimeLiveConnecting()) return;

  const { preset, creds } = getActiveProvider();
  warmUpProviderTls(preset, creds);
  liveTimeline.set([]);
  liveTaskPlan.set([]);

  if (!supportsNativeRealtime(preset)) {
    appendTimeline(null, {
      kind: "system",
      title: `${preset.shortName} 暂不支持原生实时语音`,
      detail: "请在设置中切换为 OpenAI、Google Gemini 或通义千问（Qwen）以开启全双工实时说话。",
      ok: false,
    });
    return;
  }

  if (!creds.apiKey.trim() && preset.id !== "custom") {
    appendTimeline(null, {
      kind: "system",
      title: `请先在设置中配置 ${preset.shortName} 的 API Key`,
      ok: false,
    });
    return;
  }

  if (agentStatus() === "running") {
    stopTask();
  }

  // Unified engine: live voice call ALWAYS starts with Realtime Voice + Specialist Control delegation
  // (using the configured Control Model for pixel-accurate clicking/typing/multi-step GUI ops).
  const s = settings();
  const hybridEnabled = s.hybridRealtimeControl;
  const controlModelName = (creds.model || preset.defaultModel || "").trim();
  const tools = getToolsForMode("realtime", false, hybridEnabled);
  const systemPrompt = buildLiveRealtimeSystemPrompt(hybridEnabled, controlModelName, "");

  // Keep ONE single long trajectory session for the ENTIRE realtime live call (until call ends).
  // Lazily created on the first desktop action so casual Q&A / web-search-only calls don't pollute history.
  let lastSpokenPrompt = "";
  let callSessionId: string | null = null;
  let turnActionExecuted = false;
  let turnIntentMerged = false;

  const mergeTurnPromptIntoCallSession = (sid: string, spoken: string) => {
    const clean = spoken.trim();
    if (!clean) return;
    updateAgent(sid, (prev) => {
      const isPlaceholder = prev.prompt === "实时语音任务" || prev.title === "实时语音任务";
      const nextPrompt = isPlaceholder ? clean : appendSessionPrompt(prev.prompt, clean);
      const firstLine = clean.split(/\r?\n/)[0] ?? clean;
      const nextTitle = isPlaceholder
        ? firstLine.length > 36
          ? `${firstLine.slice(0, 36)}…`
          : firstLine
        : prev.title;
      return {
        ...prev,
        title: nextTitle,
        prompt: nextPrompt,
        updatedAt: Date.now(),
      };
    });
  };

  const ensureVoiceTrajectory = (): string => {
    turnActionExecuted = true;
    if (!callSessionId) {
      const s = createAgent(lastSpokenPrompt || "实时语音任务", "realtime");
      callSessionId = s.id;
      turnIntentMerged = Boolean(lastSpokenPrompt.trim());
      return s.id;
    }
    if (!turnIntentMerged && lastSpokenPrompt.trim()) {
      mergeTurnPromptIntoCallSession(callSessionId, lastSpokenPrompt);
      turnIntentMerged = true;
    }
    return callSessionId;
  };

  let streamingAssistantId: string | null = null;
  playSfx("ptt_start");

  try {
    await startLiveRealtimeSession({
      preset,
      creds,
      systemPrompt,
      tools,
      callbacks: {
        onTurnStart: () => {
          lastSpokenPrompt = "";
          turnActionExecuted = false;
          turnIntentMerged = false;
        },
        onScreenFrame: (screen) => {
          lastCaptureMeta = {
            imageWidth: screen.imageWidth,
            imageHeight: screen.imageHeight,
            logicalOriginX: screen.logicalOriginX,
            logicalOriginY: screen.logicalOriginY,
            logicalWidth: screen.logicalWidth,
            logicalHeight: screen.logicalHeight,
          };
          lastCaptureScreens = [screen];
        },
        onUserTranscript: (text) => {
          const cleanPrompt = text.trim();
          if (!cleanPrompt) return;
          lastSpokenPrompt = cleanPrompt;
          if (callSessionId && turnActionExecuted && !turnIntentMerged) {
            mergeTurnPromptIntoCallSession(callSessionId, cleanPrompt);
            turnIntentMerged = true;
          }
          appendTimeline(null, { kind: "user", title: cleanPrompt });
        },
        onAssistantText: (text, isFinal) => {
          const clean = parseVoiceToneTag(text).cleanText;
          if (!clean) return;
          if (!streamingAssistantId) {
            streamingAssistantId = appendTimeline(null, {
              kind: "assistant",
              title: clean,
            });
          } else {
            updateTimelineTitle(null, streamingAssistantId, clean);
          }
          if (isFinal) {
            if (callSessionId) {
              saveSessionOutcome(callSessionId, clean);
            }
            streamingAssistantId = null;
          }
        },
        onToolCall: async (name, args) => {
          try {
            const outcome = await executeTool(name, args, "realtime", undefined, callSessionId);
            if (name === "delegate_desktop_task" && outcome.ok) {
              ensureVoiceTrajectory();
            }
            appendTimeline(null, {
              kind: "tool",
              title: outcome.summary,
              ok: outcome.ok,
            });
            if (outcome.ok && outcome.recordedStep && TRAJECTORY_TOOLS.has(outcome.recordedStep.tool)) {
              const sid = ensureVoiceTrajectory();
              appendRecordedStep(sid, outcome.recordedStep);
            }
            return { content: outcome.content, ok: outcome.ok };
          } catch (err) {
            if (err instanceof Error && err.message === "__HUMAN_TAKEOVER__") {
              appendTimeline(null, {
                kind: "system",
                title: "检测到人工移动鼠标，已跳过本次点击",
                ok: true,
              });
              return {
                content: JSON.stringify({
                  paused: true,
                  note: "User moved the physical mouse; pause desktop clicks and ask user if they want to continue.",
                }),
                ok: false,
              };
            }
            const errMsg = err instanceof Error ? err.message : String(err);
            appendTimeline(null, {
              kind: "tool",
              title: `${name} 失败`,
              detail: errMsg,
              ok: false,
            });
            return { content: JSON.stringify({ error: errMsg }), ok: false };
          }
        },
        onPointTag: (point, screen) => {
          const sid = ensureVoiceTrajectory();
          triggerCursorPointFromTag(point, screen, sid, "normalized");
        },
        onSystemNote: (title, detail, ok) => {
          appendTimeline(null, { kind: "system", title, detail, ok });
        },
      },
    });
    playSfx("call_start");
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    playSfx("error");
    appendTimeline(null, {
      kind: "system",
      title: "启动实时语音通话失败",
      detail: msg,
      ok: false,
    });
  }
}

export async function stopRealtimeLiveCall(): Promise<void> {
  const wasActive = realtimeLiveActive() || realtimeLiveConnecting();
  await stopLiveRealtimeSession();
  if (wasActive) {
    playSfx("call_end");
  }
}

export async function toggleRealtimeLiveCall(): Promise<void> {
  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    await stopRealtimeLiveCall();
  } else {
    await startRealtimeLiveCall();
  }
}

/**
 * Mid-flight steering for running or paused long tasks:
 * - While `running`: queues the user's instruction so the very next LLM turn naturally adapts
 *   without discarding in-progress work.
 * - While `paused`: resumes immediately with the user's new instruction attached.
 */
export function steerTask(instruction: string): boolean {
  const trimmed = instruction.trim();
  if (!trimmed) return false;

  const status = agentStatus();
  if (status === "running") {
    livePendingSteers.push(trimmed);
    pendingSteerCount.set(livePendingSteers.length);
    liveOriginalGoal = liveOriginalGoal
      ? appendSessionPrompt(liveOriginalGoal, trimmed)
      : trimmed;
    const session = activeAgent();
    if (session) {
      updateAgent(session.id, (prev) => ({
        ...prev,
        prompt: appendSessionPrompt(prev.prompt, trimmed),
        updatedAt: Date.now(),
      }));
    }
    appendTimeline(session?.id ?? null, {
      kind: "user",
      title: `补充：${trimmed}`,
    });
    playSfx("confirm");
    return true;
  }

  if (status === "paused") {
    void resumeTask(trimmed);
    return true;
  }

  return false;
}

export async function startTask(
  prompt: string,
  opts?: {
    allowBargeIn?: boolean;
    replaceSessionId?: string;
    executionPrompt?: string;
    forceSpeakOutcome?: boolean;
    isReplay?: boolean;
  },
): Promise<void> {
  const trimmed = prompt.trim();
  if (!trimmed) return;

  if (agentStatus() === "running") {
    if (opts?.allowBargeIn) {
      stopTask();
    } else {
      steerTask(trimmed);
      return;
    }
  }

  const s = settings();
  const { preset, creds } = getActiveProvider();
  warmUpProviderTls(preset, creds, Boolean(preset.realtimeProtocol));

  // Unified voice-control architecture:
  // - One-shot commands (PTT / Tap-to-Talk / Quick Prompt / Replay) ALWAYS execute on the
  //   high-precision Control Model (`runLoop`) for 0px drift and full long-task planning.
  // - Full-duplex hands-free conversations (`startRealtimeLiveCall`) run the Realtime Voice model
  //   paired with automatic Control Model delegation (`delegate_desktop_task`).
  void closeRealtimeSession();
  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    void stopLiveRealtimeSession();
  }

  const runId = ++activeRunId;
  // Set running guard synchronously BEFORE any `await` so rapid double-submits cannot race!
  agentStatus.set("running");
  agentStatusText.set("准备中…");

  liveTimeline.set([]);
  activeReplayStepIndex.set(-1);
  completedReplaySteps.set(0);
  replayStage.set(opts?.isReplay ? "intent" : "idle");

  let session = null;
  let isContinuingSession = false;
  if (opts?.replaceSessionId) {
    session = selectAgent(opts.replaceSessionId);
    if (!session) {
      if (runId === activeRunId) {
        agentStatus.set("idle");
        agentStatusText.set("就绪");
      }
      return;
    }
    resetLiveSessionMemory();
    clearVirtualCursorAll();
    liveOriginalGoal = trimmed;
    pendingReplaceStepsSessionId = session.id;
    updateAgent(session.id, (prev) => ({
      ...prev,
      updatedAt: Date.now(),
    }));
  } else if (activeAgent()) {
    session = activeAgent()!;
    isContinuingSession = true;
    pendingReplaceStepsSessionId = null;
    liveOriginalGoal = appendSessionPrompt(liveOriginalGoal || session.prompt, trimmed);
    updateAgent(session.id, (prev) => ({
      ...prev,
      prompt: appendSessionPrompt(prev.prompt, trimmed),
      updatedAt: Date.now(),
    }));
  } else {
    resetLiveSessionMemory();
    clearVirtualCursorAll();
    liveOriginalGoal = trimmed;
    pendingReplaceStepsSessionId = null;
    session = createAgent(trimmed, s.mode);
  }

  const sessionId = session.id;
  const effectivePromptText = (opts?.executionPrompt ?? trimmed).trim();

  if (!creds.apiKey.trim() && preset.id !== "custom") {
    if (runId === activeRunId) {
      agentStatus.set("idle");
      agentStatusText.set("未配置 API Key");
    }
    playSfx("error");
    appendTimeline(sessionId, {
      kind: "system",
      title: `请先在设置中配置 ${preset.shortName} 的 API Key`,
      ok: false,
    });
    return;
  }

  playSfx("send");
  await Native.resetCursorTracking().catch(() => undefined);
  if (runId !== activeRunId) return;

  agentStatusText.set("观察屏幕…");
  setCursorStatus("观察屏幕…", undefined, "spinner", undefined, {
    resumeFromLast: isContinuingSession,
  });

  const initialMsg = await captureObservationMessage(`User request: ${effectivePromptText}`);
  if (runId !== activeRunId) return;

  liveMessages.push(initialMsg);
  void runLoop(runId, sessionId, Boolean(opts?.forceSpeakOutcome));
}

export async function retryLastTask(): Promise<void> {
  if (agentStatus() === "running") return;
  const session = activeAgent();
  if (!session) {
    if (lastFailedTaskPrompt) {
      await startTask(lastFailedTaskPrompt);
    }
    return;
  }
  const runId = ++activeRunId;
  agentStatus.set("running");
  agentStatusText.set("重新观察屏幕…");
  setCursorStatus("重试中…", undefined, "spinner");

  await Native.resetCursorTracking().catch(() => undefined);
  if (runId !== activeRunId) return;

  liveMessages = sanitizeMessageHistory(liveMessages);
  if (liveMessages.length === 0) {
    const initialMsg = await captureObservationMessage(
      `User request: ${session.prompt || session.title}`,
    );
    if (runId !== activeRunId) return;
    liveMessages.push(initialMsg);
  } else {
    const refreshMsg = await captureObservationMessage(
      "[重试恢复] 上一步请求或执行出错，以下是当前最新屏幕状态，请接着继续完成任务。",
    );
    if (runId !== activeRunId) return;
    liveMessages.push(refreshMsg);
  }
  void runLoop(runId, session.id);
}

const REPLAYABLE_DESKTOP_TOOLS = new Set([
  "open_app",
  "open_url",
  "mouse_move",
  "mouse_click",
  "mouse_drag",
  "mouse_scroll",
  "keyboard_type",
  "keyboard_hotkey",
  "clipboard_write",
  "annotate_screen",
  "wait",
]);

const FORBIDDEN_GUI_SHELL_RE =
  /\b(osascript|cliclick|xdotool|ydotool|automator|CGEventCreateMouseEvent|CGWarpMouseCursorPosition)\b|System Events/i;

/**
 * Blocks shell commands that attempt to script GUI mouse/window/box/drag/resize/zoom actions
 * instead of using Halo's genuine simulated mouse & keyboard tools.
 */
export function isForbiddenGuiShellCommand(command: string): boolean {
  return FORBIDDEN_GUI_SHELL_RE.test(command);
}

/**
 * Returns the executable desktop & mouse trajectory steps from a recorded Agent run
 * (open/mouse/keyboard/circle-guide actions), excluding observation probes (`capture_screen`,
 * `get_ui_tree`) and shell commands (`run_shell`) that have no standalone desktop replay effect.
 */
export function getReplayableCachedSteps(steps: RecordedStep[]): RecordedStep[] {
  return steps.filter((step) => Boolean(step.tool) && REPLAYABLE_DESKTOP_TOOLS.has(step.tool));
}

/**
 * Resolves the spoken broadcast text at the end of a one-click trajectory replay.
 * Always prefers the genuine outcome captured when the task was recorded; falls back to
 * a natural spoken completion sentence derived from the original demand if empty.
 */
export function resolveReplaySpokenOutcome(
  session: { title: string; prompt: string; lastOutcome: string },
  stepCount: number,
): string {
  const saved = session.lastOutcome?.trim();
  if (saved) return saved;
  const rawDemand = (session.prompt || session.title || "这个任务").trim();
  const cleanDemand = rawDemand.replace(/[。？！?!\s]+$/g, "");
  return stepCount > 0
    ? `搞定了，${cleanDemand}已经按步骤帮你执行完了。`
    : `搞定了，${cleanDemand}已经处理好了。`;
}

async function waitForSpeechPlaybackFinish(signalRef: AbortSignal, maxMs = 30_000): Promise<void> {
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    if (signalRef.aborted) return;
    await sleepAbortable(180, signalRef);
    if (signalRef.aborted) return;
    try {
      const st = await Native.voiceStatus();
      if (!st.speaking) return;
    } catch {
      return;
    }
  }
}

/**
 * One-click end-to-end semantic replay of a saved task trajectory:
 *   1. Demand kick-off (`intent`): show original prompt + floating cursor intent pill
 *   2. Live Agent execution (`steps`): re-observe the CURRENT screen/apps and follow the saved
 *      semantic step SOP (never relying on brittle historical pixel coordinates!)
 *   3. Final voice broadcast (`speak`): speak the conclusion aloud (simultaneously with circling
 *      whenever visual pointing is performed)
 * Strictly runs in-place on `sessionId` and NEVER creates extra history sessions.
 */
export async function replayAgentSteps(sessionId: string): Promise<void> {
  if (agentStatus() === "running") return;
  const source = agents().find((a) => a.id === sessionId);
  if (!source) return;

  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    await stopLiveRealtimeSession();
  }
  stopVoiceAll();

  selectAgent(source.id);
  const originalIntent = source.prompt || source.title;
  const semanticPlaybook = buildReplayPrompt(source);

  await startTask(originalIntent, {
    replaceSessionId: source.id,
    executionPrompt: semanticPlaybook,
    forceSpeakOutcome: true,
    isReplay: true,
  });
}

export async function resumeTask(followUpNote?: string): Promise<void> {
  if (agentStatus() !== "paused") return;
  const session = activeAgent();
  if (!session) return;

  const runId = ++activeRunId;
  agentStatus.set("running");
  agentStatusText.set("重新观察屏幕并恢复…");
  setCursorStatus(buildPlanProgressLabel("恢复执行…"), undefined, "spinner");

  await Native.resetCursorTracking().catch(() => undefined);
  if (runId !== activeRunId) return;

  liveMessages = sanitizeMessageHistory(liveMessages);
  const cleanNote = followUpNote?.trim() ?? "";
  if (cleanNote) {
    liveOriginalGoal = appendSessionPrompt(liveOriginalGoal || session.prompt, cleanNote);
    updateAgent(session.id, (prev) => ({
      ...prev,
      prompt: appendSessionPrompt(prev.prompt, cleanNote),
      updatedAt: Date.now(),
    }));
    appendTimeline(session.id, { kind: "user", title: `补充：${cleanNote}` });
  }

  const resumePrompt = cleanNote
    ? `[恢复执行] 用户暂停接管后已点击继续，并补充指示：「${cleanNote}」。以下是最新屏幕状态，请结合已有进度继续完成任务：`
    : "[恢复执行] 用户刚刚手动接管操作后已点击继续。以下是当前最新屏幕状态，请检查屏幕变化并接着完成剩余步骤：";

  const obsMsg = await captureObservationMessage(resumePrompt);
  if (runId !== activeRunId) return;

  liveMessages.push(obsMsg);
  void runLoop(runId, session.id);
}

export function stopTask(): void {
  const wasRunning = agentStatus() === "running" || realtimeLiveActive();
  activeRunId += 1;
  if (currentAbort) {
    currentAbort.abort();
    currentAbort = null;
  }
  runningSessionId = null;
  pendingReplaceStepsSessionId = null;
  livePendingSteers = [];
  pendingSteerCount.set(0);
  void closeRealtimeSession();
  void stopLiveRealtimeSession();
  stopVoiceAll();
  clearVirtualCursorCircleOnly();
  hideVirtualCursor();
  activeReplayStepIndex.set(-1);
  completedReplaySteps.set(0);
  replayStage.set("idle");
  agentStatus.set("idle");
  agentStatusText.set("已停止");
  if (wasRunning) {
    playSfx("stop");
  }
}

export function openAgent(id: string): void {
  if (agentStatus() === "running" && runningSessionId !== id) {
    return;
  }
  void closeRealtimeSession();
  if (agentStatus() !== "running") {
    activeRunId += 1;
    clearVirtualCursorAll();
    liveTimeline.set([]);
    activeReplayStepIndex.set(-1);
    completedReplaySteps.set(0);
    replayStage.set("idle");
  }
  const found = selectAgent(id);
  if (found) {
    if (agentStatus() !== "running") {
      resetLiveSessionMemory();
      agentStatus.set("idle");
      agentStatusText.set("就绪");
    }
  }
}

export function backToAgentsHome(): void {
  if (agentStatus() === "running") {
    stopTask();
  } else {
    activeRunId += 1;
    clearVirtualCursorAll();
  }
  void closeRealtimeSession();
  closeActiveAgent();
  resetLiveSessionMemory();
  liveTimeline.set([]);
  activeReplayStepIndex.set(-1);
  completedReplaySteps.set(0);
  replayStage.set("idle");
  agentStatus.set("idle");
  agentStatusText.set("就绪");
}

export function removeAgent(id: string): void {
  if (runningSessionId === id) {
    stopTask();
  }
  const wasActive = activeAgentId() === id;
  deleteAgent(id);
  if (wasActive) {
    activeRunId += 1;
    resetLiveSessionMemory();
    liveTimeline.set([]);
    activeReplayStepIndex.set(-1);
    completedReplaySteps.set(0);
    replayStage.set("idle");
    agentStatus.set("idle");
    agentStatusText.set("就绪");
  }
}
