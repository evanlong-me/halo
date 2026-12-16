import { signal } from "nsh";
import {
  callModel,
  warmUpProviderTls,
  type ChatMessage,
  type ImageAttachment,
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
import { playSfx } from "./sfx";
import { parseVoiceToneTag, speakTextIfReady, stopVoiceAll } from "./voice";
import { webFetch, webSearch } from "./web";

export type { RecordedStep, TimelineItem } from "./sessions";
export {
  interruptRealtimeSpeech,
  realtimeConnected,
  realtimeLiveActive,
  realtimeLiveConnecting,
  realtimeLiveMuted,
  realtimeLiveStatus,
  toggleRealtimeMute,
};
export type AgentStatus = "idle" | "running" | "paused" | "error";
export type ReplayStage = "idle" | "intent" | "steps" | "speak";

export const agentStatus = signal<AgentStatus>("idle");
export const agentStatusText = signal<string>("就绪");
/** In-memory live execution feedback for the active run only (never persisted as chat history). */
export const liveTimeline = signal<TimelineItem[]>([]);
/** Index of the trajectory step currently executing during replay (-1 when idle). */
export const activeReplayStepIndex = signal<number>(-1);
/** Current stage of an end-to-end one-click replay: intent -> steps -> speak. */
export const replayStage = signal<ReplayStage>("idle");
/** Count of trajectory steps already completed in the current replay run. */
export const completedReplaySteps = signal<number>(0);

export function timeline(): TimelineItem[] {
  return liveTimeline();
}

let currentAbort: AbortController | null = null;
let runningSessionId: string | null = null;
let lastCaptureMeta: {
  imageWidth: number;
  imageHeight: number;
  logicalOriginX: number;
  logicalOriginY: number;
  logicalWidth: number;
  logicalHeight: number;
} | null = null;
let lastCaptureScreens: CapturedScreen[] = [];

/** Live in-memory messages for the active run (keeps latest 2 raw screenshots in RAM). */
let liveMessages: ChatMessage[] = [];

function nextId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function setCursorStatus(
  label: string,
  coords?: { x: number; y: number },
  mode?: "pointer" | "waveform" | "spinner" | "live",
  follow?: boolean,
): void {
  void Native.virtualCursor({
    cmd: mode ? "mode" : "status",
    label,
    x: coords?.x,
    y: coords?.y,
    mode,
    follow,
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

function scaleScreenPointToGlobal(
  x: number,
  y: number,
  screenNumber?: number | null,
  explicitScreen?: CapturedScreen | null,
): { x: number; y: number } {
  const screen =
    explicitScreen ??
    (screenNumber && screenNumber >= 1 && screenNumber <= lastCaptureScreens.length
      ? lastCaptureScreens[screenNumber - 1]
      : lastCaptureScreens[0]);

  if (screen && screen.imageWidth > 0 && screen.imageHeight > 0) {
    const cx = Math.max(0, Math.min(x, screen.imageWidth));
    const cy = Math.max(0, Math.min(y, screen.imageHeight));
    return {
      x: Math.round(screen.logicalOriginX + (cx / screen.imageWidth) * screen.logicalWidth),
      y: Math.round(screen.logicalOriginY + (cy / screen.imageHeight) * screen.logicalHeight),
    };
  }
  const scaled = scaleToLogical(x, y);
  return { x: scaled.x, y: scaled.y };
}

function triggerCursorPointFromTag(
  parsed: ParsedPointTag,
  explicitScreen?: CapturedScreen | null,
  sessionId?: string | null,
): boolean {
  if (parsed.x === null || parsed.y === null) return false;
  const globalPt = scaleScreenPointToGlobal(
    parsed.x,
    parsed.y,
    parsed.screenNumber,
    explicitScreen,
  );
  const label = parsed.label || "这里";
  circleVirtualCursorAt(globalPt.x, globalPt.y, label, 76, 44, 4.4);
  if (sessionId) {
    appendRecordedStep(sessionId, {
      kind: "annotate",
      label: `画圈引导 "${label}"`,
      tool: "annotate_screen",
      args: { x: globalPt.x, y: globalPt.y, width: 76, height: 44, label },
      logicalX: globalPt.x,
      logicalY: globalPt.y,
    });
  }
  return true;
}

function hideVirtualCursor(): void {
  void Native.virtualCursor({ cmd: "hide" }).catch(() => undefined);
}

function clearVirtualCursorAll(): void {
  void Native.virtualCursor({ cmd: "clear_all" }).catch(() => undefined);
}

function appendTimeline(_sessionId: string | null, item: Omit<TimelineItem, "id" | "timestamp">): string {
  const id = nextId("item");
  const entry: TimelineItem = {
    ...item,
    id,
    timestamp: Date.now(),
  };
  liveTimeline.update((prev) => [...prev.slice(-40), entry]);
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
  updateAgent(sessionId, (s) => ({
    ...s,
    updatedAt: Date.now(),
    recordedSteps: [...s.recordedSteps, entry],
  }));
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

function scaleToLogical(x: number, y: number, w = 0, h = 0) {
  if (!lastCaptureMeta) {
    return { x, y, w, h };
  }
  const { imageWidth, imageHeight, logicalOriginX, logicalOriginY, logicalWidth, logicalHeight } =
    lastCaptureMeta;
  const rx = imageWidth > 0 ? logicalWidth / imageWidth : 1;
  const ry = imageHeight > 0 ? logicalHeight / imageHeight : 1;
  return {
    x: Math.round(logicalOriginX + x * rx),
    y: Math.round(logicalOriginY + y * ry),
    w: Math.round(w * rx),
    h: Math.round(h * ry),
  };
}

const SPOKEN_VOICE_STYLE_RULES = [
  "Voice output style (sound like a sharp, natural friend right next to the user — NEVER like a formal customer-service AI):",
  "- Keep replies ultra-short: default to 1 brief spoken sentence (~10-35 Chinese chars or <=18 English words) unless the user explicitly asks for a story or deep explanation.",
  "- STRICTLY AVOID robotic/official AI clichés such as '好的，我已经为您…', '根据当前屏幕显示…', '如果您还有其他需要随时告诉我', '让我来为您解答…'. Jump straight to the answer or result.",
  "- Plain spoken prose only: NO markdown, NO bullet lists, NO headings, NO emojis, NO reading raw code syntax verbatim.",
  "- Adapt emotional tone naturally to context (light & upbeat when something works, calm & reassuring on errors, crisp & direct when guiding steps, warm & vivid when telling a story).",
].join("\n");

const LOCAL_TTS_TONE_HINT =
  "Optional prosody hint: you may append a short `[TONE:语气描述]` tag (e.g. `[TONE:轻松带笑意]`, `[TONE:沉稳安抚]`, `[TONE:干脆利落]`) before any `[POINT:...]` tag; Halo strips it before showing text and uses it to guide local voice emotion.";

const PURE_MOUSE_KEYBOARD_RULE = [
  "Strict pure mouse & keyboard execution rule:",
  "- EVERY GUI interaction — moving/hovering, clicking, double-clicking, right-clicking, dragging, drawing selection boxes, moving/resizing/zooming windows, scrolling, typing, and pressing shortcuts — MUST be executed exclusively via simulated mouse (`mouse_move`, `mouse_click`, `mouse_drag`, `mouse_scroll`) and keyboard (`keyboard_type`, `keyboard_hotkey`).",
  "- NEVER use AppleScript, JXA, `osascript`, `cliclick`, or shell scripts to simulate mouse movement/clicks/drags/box-selection/window-resizing/zooming or manipulate UI elements.",
  "- Reserve `run_shell` strictly for read-only system/file/CLI queries or terminal commands the user explicitly asks to run.",
].join("\n");

const AGENT_RESEARCH_TOOLS_RULE = [
  "Built-in Agent research & query tools (available in ALL modes — pure thinking/lookup tools, never saved as desktop trajectory steps):",
  "- Use `web_search(query)` to look up live facts, news, weather, prices, documentation, or anything on the web.",
  "- Use `web_fetch(url)` to read the full content of any webpage or API endpoint before answering or summarizing.",
  "- Use `get_ui_tree`, `capture_screen`, `clipboard_read`, and read-only `run_shell` whenever needed to inspect state accurately.",
].join("\n");

function buildLiveRealtimeSystemPrompt(): string {
  const visionRule = [
    "You automatically receive BOTH live Accessibility UI tree snapshots (with exact element CENTER coordinates in macOS logical points) AND crisp 1:1 logical-resolution visual frames of the user's active screen.",
    "UNIFIED COORDINATE SYSTEM: Both the Accessibility UI tree and the streamed screen images use the EXACT SAME macOS logical coordinates (origin top-left 0,0, matching the reported logical screen width x height). Pass exact logical center coordinates to `mouse_click`, `mouse_move`, `annotate_screen`, and `[POINT:x,y:label]`.",
    "Use UI tree center coordinates for pinpoint accuracy on native controls, and use the visual frames for Dock icons, images, charts, browsers, and visual-only apps. If you just switched apps or need a fresh check, you may also call `get_ui_tree` or `capture_screen`.",
    "Special visual-guide mode: when showing/pointing out an element without clicking it, call `annotate_screen(x, y, width, height, label)` OR append `[POINT:x,y:short label]` at the very end of your response so Halo glides over and hand-draws a circle around it. Otherwise omit `[POINT:...]`.",
  ].join("\n");

  return [
    "You are Halo in LIVE FULL-DUPLEX REALTIME VOICE MODE on macOS.",
    visionRule,
    AGENT_RESEARCH_TOOLS_RULE,
    PURE_MOUSE_KEYBOARD_RULE,
    SPOKEN_VOICE_STYLE_RULES,
    "Execute requested Mac actions or web lookups immediately using your tools when asked, and reply naturally in the same language the user speaks (Chinese/English).",
  ].join("\n\n");
}

function buildSystemPrompt(mode: AgentMode, visionEnabled: boolean, spokenStyle = false): string {
  if (mode === "realtime") {
    return [
      "You are Halo in REALTIME MODE (ultra-fast macOS desktop & research assistant).",
      "Inspect fast via Accessibility UI tree (`get_ui_tree`) or `capture_screen` when visual inspection is needed, and perform ALL desktop interactions using simulated mouse (`mouse_move`, `mouse_click`, `mouse_drag`, `mouse_scroll`), keyboard (`keyboard_type`, `keyboard_hotkey`), and app/URL launch (`open_app`, `open_url`).",
      AGENT_RESEARCH_TOOLS_RULE,
      PURE_MOUSE_KEYBOARD_RULE,
      "Batch independent mouse/keyboard tool calls together in a single turn whenever possible for maximum speed.",
      "When calling `mouse_click` or `mouse_move`, pass a short 2-6 char Chinese `label` (e.g. `点击提交`).",
      spokenStyle
        ? SPOKEN_VOICE_STYLE_RULES
        : "Keep spoken/text responses crisp, natural, and concise (Chinese/English mixed as appropriate).",
    ].join("\n\n");
  }

  const modeDesc = [
    "You operate macOS seamlessly in UNIFIED CONTROL + VISUAL GUIDE mode:",
    "- When the user asks you to PERFORM an action (open, click, drag, select box, move/resize/zoom window, type, scroll, automate), execute it strictly through Halo's simulated mouse (`mouse_move`, `mouse_click`, `mouse_drag`, `mouse_scroll`) and keyboard (`keyboard_type`, `keyboard_hotkey`) so every step is a genuine, replayable mouse/keyboard trajectory.",
    "- Special visual-guide scene: when the user asks WHERE something is, HOW to do something, or asks you to SHOW/TEACH them without clicking, call `annotate_screen(x, y, width, height, label)` OR append `[POINT:x,y:label]` (or `[POINT:x,y:label:screen2]` for secondary monitors) at the very end of your response so Halo's simulated mouse glides over, hand-draws a circle on screen, shows the hint, and slowly fades out.",
  ].join("\n");

  const obsHint = visionEnabled
    ? "Use `capture_screen` when you need a fresh visual observation; screenshots exclude Halo's own windows and include all connected monitors (cursor screen is screen 1). Coordinates are automatically scaled from image pixels to macOS logical points."
    : "Vision is disabled for this model. Use `get_ui_tree` to inspect Accessibility UI elements (with exact logical coordinates) and operate them via `mouse_move`, `mouse_click`, `mouse_drag`, `mouse_scroll`, `keyboard_type`, and `keyboard_hotkey`.";

  return [
    "You are Halo, a minimalist, fast, reliable macOS desktop assistant.",
    modeDesc,
    AGENT_RESEARCH_TOOLS_RULE,
    PURE_MOUSE_KEYBOARD_RULE,
    obsHint,
    "When calling `mouse_click` or `mouse_move`, optionally pass a very short 2-6 character Chinese `label` (e.g. `点击发送`, `打开设置`) that moves alongside Halo's simulated cursor clone and gets saved into the cached mouse/keyboard replay trajectory.",
    spokenStyle
      ? `${SPOKEN_VOICE_STYLE_RULES}\n${LOCAL_TTS_TONE_HINT}`
      : "Be concise, natural, and direct in your final response (avoid stiff AI clichés; reply in Chinese if the user writes in Chinese).",
  ].join("\n\n");
}

function cursorHintForTool(name: string, args: Record<string, unknown>): string | null {
  switch (name) {
    case "web_search":
      return "搜索网页中…";
    case "web_fetch":
      return "读取网页中…";
    case "capture_screen":
      return "观察屏幕…";
    case "get_ui_tree":
      return "读取界面…";
    case "keyboard_type":
      return "输入文字…";
    case "keyboard_hotkey": {
      const keys = Array.isArray(args.keys) ? args.keys.map(String).join("+") : "";
      return keys ? `快捷键 ${keys}` : "快捷键…";
    }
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
      return null;
  }
}

interface ToolExecOutcome {
  content: string;
  images?: ImageAttachment[];
  ok: boolean;
  summary: string;
  recordedStep?: Omit<RecordedStep, "id" | "timestamp">;
}

async function executeTool(
  name: string,
  args: Record<string, unknown>,
  _mode: AgentMode,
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
    case "web_search": {
      const query = String(args.query ?? "").trim();
      const maxResults = typeof args.max_results === "number" ? args.max_results : 6;
      const res = await webSearch(query, maxResults);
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
      const res = await webFetch(url, maxChars);
      const summary = res.ok
        ? `读取网页 ${res.title ? res.title.slice(0, 24) : url.slice(0, 28)}`
        : `读取网页失败: ${res.error || url.slice(0, 28)}`;
      return {
        ok: res.ok,
        summary,
        content: JSON.stringify(res),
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
          imageWidth: cap.imageWidth,
          imageHeight: cap.imageHeight,
          logicalWidth: cap.logicalWidth,
          logicalHeight: cap.logicalHeight,
          screenCount: Math.max(1, lastCaptureScreens.length),
          cursorX: Math.round(cap.cursorX),
          cursorY: Math.round(cap.cursorY),
          frontmostApp: cap.frontmostApp,
          frontmostWindow: cap.frontmostWindow,
        }),
        images: multiImages,
      };
    }

    case "get_ui_tree": {
      const maxNodes = typeof args.max_nodes === "number" ? args.max_nodes : 100;
      const tree = await Native.getUiTree(maxNodes);
      const label = `预览界面 (${tree.frontmostApp || "Desktop"}, ${tree.nodes.length} 控件)`;
      return {
        ok: true,
        summary: label,
        content: JSON.stringify(tree),
      };
    }

    case "mouse_move": {
      const x = Number(args.x ?? 0);
      const y = Number(args.y ?? 0);
      const rawLabel = typeof args.label === "string" ? args.label.trim() : "";
      const cursorLabel = rawLabel || "移动中…";
      const res = await Native.mouseAction({
        action: "move",
        x,
        y,
        imageWidth: lastCaptureMeta?.imageWidth,
        imageHeight: lastCaptureMeta?.imageHeight,
        logicalOriginX: lastCaptureMeta?.logicalOriginX,
        logicalOriginY: lastCaptureMeta?.logicalOriginY,
        logicalWidth: lastCaptureMeta?.logicalWidth,
        logicalHeight: lastCaptureMeta?.logicalHeight,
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
          logicalX: res.logicalX,
          logicalY: res.logicalY,
        },
      };
    }

    case "mouse_click": {
      const x = Number(args.x ?? 0);
      const y = Number(args.y ?? 0);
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
      const res = await Native.mouseAction({
        action,
        x,
        y,
        imageWidth: lastCaptureMeta?.imageWidth,
        imageHeight: lastCaptureMeta?.imageHeight,
        logicalOriginX: lastCaptureMeta?.logicalOriginX,
        logicalOriginY: lastCaptureMeta?.logicalOriginY,
        logicalWidth: lastCaptureMeta?.logicalWidth,
        logicalHeight: lastCaptureMeta?.logicalHeight,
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
          logicalX: res.logicalX,
          logicalY: res.logicalY,
        },
      };
    }

    case "mouse_drag": {
      const fromScaled = scaleToLogical(Number(args.from_x ?? 0), Number(args.from_y ?? 0));
      const toScaled = scaleToLogical(Number(args.to_x ?? 0), Number(args.to_y ?? 0));
      const res = await Native.mouseAction({
        action: "drag",
        x: Number(args.from_x ?? 0),
        y: Number(args.from_y ?? 0),
        x2: Number(args.to_x ?? 0),
        y2: Number(args.to_y ?? 0),
        imageWidth: lastCaptureMeta?.imageWidth,
        imageHeight: lastCaptureMeta?.imageHeight,
        logicalOriginX: lastCaptureMeta?.logicalOriginX,
        logicalOriginY: lastCaptureMeta?.logicalOriginY,
        logicalWidth: lastCaptureMeta?.logicalWidth,
        logicalHeight: lastCaptureMeta?.logicalHeight,
        label: "拖拽中…",
      });
      return {
        ok: true,
        summary: `拖拽至 (${Math.round(toScaled.x)}, ${Math.round(toScaled.y)})`,
        content: JSON.stringify(res),
        recordedStep: {
          kind: "drag",
          label: `拖拽至 (${Math.round(toScaled.x)}, ${Math.round(toScaled.y)})`,
          tool: "mouse_drag",
          args: {
            from_x: Number(args.from_x ?? 0),
            from_y: Number(args.from_y ?? 0),
            to_x: Number(args.to_x ?? 0),
            to_y: Number(args.to_y ?? 0),
          },
          logicalX: fromScaled.x,
          logicalY: fromScaled.y,
          logicalX2: toScaled.x,
          logicalY2: toScaled.y,
        },
      };
    }

    case "mouse_scroll": {
      const dy = Number(args.dy ?? -240);
      const res = await Native.mouseAction({
        action: "scroll",
        x: Number(args.x ?? 400),
        y: Number(args.y ?? 400),
        dx: Number(args.dx ?? 0),
        dy,
        imageWidth: lastCaptureMeta?.imageWidth,
        imageHeight: lastCaptureMeta?.imageHeight,
        logicalOriginX: lastCaptureMeta?.logicalOriginX,
        logicalOriginY: lastCaptureMeta?.logicalOriginY,
        logicalWidth: lastCaptureMeta?.logicalWidth,
        logicalHeight: lastCaptureMeta?.logicalHeight,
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
          args: { dx: Number(args.dx ?? 0), dy },
          logicalX: res.logicalX,
          logicalY: res.logicalY,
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
      const appName = String(args.name ?? "");
      await Native.openTarget({ app: appName });
      return {
        ok: true,
        summary: `打开应用 ${appName}`,
        content: JSON.stringify({ ok: true, app: appName }),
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
      const url = String(args.url ?? "");
      await Native.openTarget({ url });
      return {
        ok: true,
        summary: `打开链接 ${url.slice(0, 32)}`,
        content: JSON.stringify({ ok: true, url }),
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
      const scaled = scaleToLogical(rawX, rawY, rawW, rawH);
      const label = String(args.label ?? "这里").trim() || "这里";
      const boxW = Math.max(40, scaled.w);
      const boxH = Math.max(28, scaled.h);
      // Fly Halo's 120Hz virtual cursor along a Bezier arc and trace a live hand-drawn circle.
      circleVirtualCursorAt(scaled.x, scaled.y, label, boxW, boxH, 4.2);
      return {
        ok: true,
        summary: `画圈引导 "${label}"`,
        content: JSON.stringify({ ok: true, x: scaled.x, y: scaled.y, width: boxW, height: boxH }),
        recordedStep: {
          kind: "annotate",
          label: `画圈引导 "${label}"`,
          tool: "annotate_screen",
          args: { x: scaled.x, y: scaled.y, width: boxW, height: boxH, label },
          logicalX: scaled.x,
          logicalY: scaled.y,
        },
      };
    }

    case "wait": {
      const ms = Math.min(Math.max(Number(args.ms ?? 600), 100), 5000);
      await sleep(ms);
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
      return {
        ok: false,
        summary: `未知工具 ${name}`,
        content: JSON.stringify({ error: `Unknown tool: ${name}` }),
      };
  }
}

async function runRealtimeSessionTurn(
  sessionId: string,
  userPrompt: string,
  forceSpeakOutcome = false,
): Promise<boolean> {
  const { preset, creds } = getActiveProvider();
  if (!supportsNativeRealtime(preset)) {
    return false;
  }

  const tools = getToolsForMode("realtime", false);
  const systemPrompt = buildSystemPrompt("realtime", false, true);

  currentAbort = new AbortController();
  runningSessionId = sessionId;
  const signalRef = currentAbort.signal;

  agentStatus.set("running");
  agentStatusText.set(`实时对话 · ${creds.realtimeModel || preset.defaultRealtimeModel || ""}`);
  setCursorStatus("实时连接中…");

  let streamingItemId: string | null = null;
  let handoffToSpeech = false;

  try {
    const res = await runRealtimeTurn({
      preset,
      creds,
      systemPrompt,
      userText: userPrompt,
      tools,
      signal: signalRef,
      callbacks: {
        onTextDelta: (_delta, accumulated) => {
          if (!streamingItemId) {
            streamingItemId = appendTimeline(sessionId, {
              kind: "assistant",
              title: accumulated,
            });
          } else {
            updateTimelineTitle(sessionId, streamingItemId, accumulated);
          }
          setCursorStatus("实时响应中…");
        },
        onToolCall: async (name, args) => {
          agentStatusText.set(`实时执行 ${name}…`);
          try {
            const outcome = await executeTool(name, args, "realtime");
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
        onNativeAudioBase64: async (pcm24Base64) => {
          await Native.voicePlayPcm(pcm24Base64, 24000);
          handoffToSpeech = true;
        },
      },
    });

    const parsedRtPoint = parsePointTag(res.text);
    const parsedRtTone = parseVoiceToneTag(parsedRtPoint.spokenText);
    const cleanRtText = parsedRtTone.cleanText;

    if (cleanRtText) {
      if (!streamingItemId) {
        appendTimeline(sessionId, {
          kind: "assistant",
          title: cleanRtText,
        });
      } else {
        updateTimelineTitle(sessionId, streamingItemId, cleanRtText);
      }
    }

    if (cleanRtText) {
      saveSessionOutcome(sessionId, cleanRtText);
    }
    liveMessages.push({ role: "assistant", text: cleanRtText || res.text });

    agentStatus.set("idle");
    agentStatusText.set("实时就绪");

    if (!res.usedNativeAudio && cleanRtText) {
      handoffToSpeech = await speakTextIfReady(
        cleanRtText,
        forceSpeakOutcome,
        undefined,
        parsedRtTone.toneInstruct ?? undefined,
        userPrompt,
        forceSpeakOutcome,
      );
    }

    return true;
  } catch (err) {
    if (signalRef.aborted) {
      agentStatus.set("idle");
      agentStatusText.set("已停止");
      return true;
    }
    // If realtime WebSocket handshake fails (e.g., proxy/endpoint doesn't support WS), fall back cleanly
    const msg = err instanceof Error ? err.message : String(err);
    appendTimeline(sessionId, {
      kind: "system",
      title: `实时通道回退至极速无截图模式`,
      detail: msg,
    });
    return false;
  } finally {
    currentAbort = null;
    runningSessionId = null;
    if (!handoffToSpeech) {
      hideVirtualCursor();
    }
  }
}

async function runLoop(sessionId: string, forceSpeakOutcome = false): Promise<void> {
  const s = settings();
  const { preset, creds } = getActiveProvider();
  const isRealtime = s.mode === "realtime";
  const effectiveVision = isRealtime ? false : creds.visionEnabled;
  const tools = getToolsForMode(s.mode, effectiveVision);
  const baseSystemPrompt = buildSystemPrompt(s.mode, effectiveVision, isRealtime || s.voiceAutoSpeak);

  currentAbort = new AbortController();
  runningSessionId = sessionId;
  const signalRef = currentAbort.signal;

  agentStatus.set("running");
  let lastFailedSig = "";
  let repeatFailCount = 0;
  let handoffToSpeech = false;
  let pointedToTarget = false;

  let memorySummary = "";
  let compactedCount = 0;

  try {
    while (true) {
      if (signalRef.aborted) {
        agentStatus.set("idle");
        agentStatusText.set("已停止");
        return;
      }

      const compacted = await compactConversationIfNeeded({
        preset,
        creds,
        baseSystemPrompt,
        messages: liveMessages,
        existingSummary: memorySummary,
        compactedCount,
        signal: signalRef,
      });

      liveMessages = compacted.messages;
      if (compacted.compacted) {
        memorySummary = compacted.memorySummary;
        compactedCount = compacted.compactedCount;
      }

      const currentSession = activeAgent();
      const recorded = currentSession?.recordedSteps.length ?? 0;
      agentStatusText.set(
        isRealtime
          ? "实时响应中…"
          : recorded > 0
            ? `执行中 · 已记录 ${recorded} 步轨迹`
            : "思考中…",
      );
      setCursorStatus(isRealtime ? "实时响应中…" : "思考中…", undefined, "spinner", true);

      const effectivePrompt = buildEffectiveSystemPrompt(baseSystemPrompt, memorySummary);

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
        if (!signalRef.aborted && isContextOverflowError(callErr)) {
          agentStatusText.set("整理步骤上下文…");
          setCursorStatus("整理上下文…");
          const forced = await compactConversationIfNeeded({
            preset,
            creds,
            baseSystemPrompt,
            messages: liveMessages,
            existingSummary: memorySummary,
            compactedCount,
            signal: signalRef,
            force: true,
          });
          liveMessages = forced.messages;
          memorySummary = forced.memorySummary;
          compactedCount = forced.compactedCount;
          setCursorStatus("思考中…");
          response = await callModel({
            preset,
            creds,
            systemPrompt: buildEffectiveSystemPrompt(baseSystemPrompt, memorySummary),
            messages: liveMessages,
            tools,
            signal: signalRef,
          });
        } else {
          throw callErr;
        }
      }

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
        toolCalls: response.toolCalls,
      });

      if (parsedPoint.x !== null && parsedPoint.y !== null) {
        pointedToTarget = triggerCursorPointFromTag(parsedPoint, undefined, sessionId);
      }

      if (response.toolCalls.length === 0) {
        if (displayText) {
          saveSessionOutcome(sessionId, displayText);
        }
        agentStatus.set("idle");
        agentStatusText.set("已完成");
        playSfx("done");
        if (displayText) {
          const lastUserText =
            [...liveMessages].reverse().find((m) => m.role === "user")?.text ?? "";
          handoffToSpeech = await speakTextIfReady(
            displayText,
            forceSpeakOutcome,
            undefined,
            parsedTone.toneInstruct ?? undefined,
            lastUserText,
            forceSpeakOutcome,
          );
        }
        return;
      }

      for (const tc of response.toolCalls) {
        if (signalRef.aborted) {
          agentStatus.set("idle");
          agentStatusText.set("已停止");
          return;
        }

        agentStatusText.set(`执行 ${tc.name}…`);
        try {
          const result = await executeTool(tc.name, tc.arguments, s.mode);
          if (tc.name === "annotate_screen" && result.ok) {
            pointedToTarget = true;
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
                "\n[System hint: this exact tool call has failed 3 times consecutively; try a different strategy or ask the user.]";
              repeatFailCount = 0;
            }
          } else {
            lastFailedSig = "";
            repeatFailCount = 0;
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
            agentStatus.set("paused");
            agentStatusText.set("检测到人工移动鼠标，已暂停");
            playSfx("stop");
            appendTimeline(sessionId, {
              kind: "system",
              title: "已自动暂停：检测到人工移动鼠标",
              detail: "点击「继续」恢复执行，或「停止」结束任务。",
            });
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
    if (signalRef.aborted) {
      agentStatus.set("idle");
      agentStatusText.set("已停止");
      return;
    }
    const msg = err instanceof Error ? err.message : String(err);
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
    currentAbort = null;
    runningSessionId = null;
    if (!handoffToSpeech && !pointedToTarget) {
      hideVirtualCursor();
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

  const tools = getToolsForMode("realtime", false);
  const systemPrompt = buildLiveRealtimeSystemPrompt();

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
          // New spoken turn inside the SAME live call: reset per-turn markers only, NEVER split callSessionId!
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
          // If a tool already ran in this turn before final ASR flushed, merge the spoken demand now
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
            const outcome = await executeTool(name, args, "realtime");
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
          triggerCursorPointFromTag(point, screen, sid);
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

export async function startTask(
  prompt: string,
  opts?: {
    allowBargeIn?: boolean;
    replaceSessionId?: string;
    executionPrompt?: string;
    forceSpeakOutcome?: boolean;
  },
): Promise<void> {
  const trimmed = prompt.trim();
  if (!trimmed) return;

  if (agentStatus() === "running") {
    if (opts?.allowBargeIn) {
      stopTask();
    } else {
      return;
    }
  }

  const s = settings();
  const { preset, creds } = getActiveProvider();
  warmUpProviderTls(preset, creds);

  liveTimeline.set([]);
  activeReplayStepIndex.set(-1);
  completedReplaySteps.set(0);
  replayStage.set("idle");

  let session = null;
  if (opts?.replaceSessionId) {
    // One-click replay fallback: strictly reuse the existing session in-place (NEVER create a duplicate)
    session = selectAgent(opts.replaceSessionId);
    if (!session) return;
    liveMessages = [];
    updateAgent(session.id, (prev) => ({
      ...prev,
      updatedAt: Date.now(),
      recordedSteps: [],
    }));
  } else if (activeAgent()) {
    // Continuing inside the currently open session: keep appending steps into ONE long trajectory
    session = activeAgent()!;
    updateAgent(session.id, (prev) => ({
      ...prev,
      prompt: appendSessionPrompt(prev.prompt, trimmed),
      updatedAt: Date.now(),
    }));
  } else {
    // Starting fresh from Home list: create ONE new session
    liveMessages = [];
    session = createAgent(trimmed, s.mode);
  }

  const sessionId = session.id;
  const effectivePromptText = (opts?.executionPrompt ?? trimmed).trim();

  if (!creds.apiKey.trim() && preset.id !== "custom") {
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

  // REALTIME MODE: connect directly to vendor realtime model!
  if (s.mode === "realtime") {
    liveMessages.push({ role: "user", text: effectivePromptText });

    const handled = await runRealtimeSessionTurn(
      sessionId,
      effectivePromptText,
      Boolean(opts?.forceSpeakOutcome),
    );
    if (!handled) {
      void runLoop(sessionId, Boolean(opts?.forceSpeakOutcome));
    }
    return;
  }

  agentStatus.set("running");
  agentStatusText.set("观察屏幕…");
  setCursorStatus("观察屏幕…", undefined, "spinner", true);

  let turnContext = `User request: ${effectivePromptText}`;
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
        turnContext += `\nScreen capture unavailable; UI tree: ${JSON.stringify(tree).slice(0, 4000)}`;
      }
    }
  } else {
    const tree = await Native.getUiTree(80).catch(() => null);
    if (tree) {
      turnContext += `\nFrontmost UI tree: ${JSON.stringify(tree).slice(0, 4000)}`;
    }
  }

  liveMessages.push({
    role: "user",
    text: turnContext,
    images: images.length > 0 ? images : undefined,
  });

  void runLoop(sessionId, Boolean(opts?.forceSpeakOutcome));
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
 * `get_ui_tree`) and read-only diagnostic shell commands (`run_shell`) that have no standalone effect.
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
    await sleep(180);
    if (signalRef.aborted) return;
    try {
      const st = await Native.voiceStatus();
      if (!st.speaking) return;
    } catch {
      return;
    }
  }
}

async function executeCachedStep(
  step: RecordedStep,
  isFinalStep = false,
): Promise<{ ok: boolean; summary: string }> {
  const args = step.args ?? {};
  switch (step.tool) {
    case "mouse_move": {
      const lx = typeof step.logicalX === "number" ? step.logicalX : Number(args.x ?? 0);
      const ly = typeof step.logicalY === "number" ? step.logicalY : Number(args.y ?? 0);
      await Native.mouseAction({
        action: "move",
        x: lx,
        y: ly,
        label: step.label || "移动中…",
      });
      return { ok: true, summary: step.label || `移动至 (${Math.round(lx)}, ${Math.round(ly)})` };
    }

    case "mouse_click": {
      const button = args.button === "right" ? "right" : "left";
      const clicks = Number(args.clicks ?? 1);
      const action =
        button === "right"
          ? "right_click"
          : clicks === 3
            ? "triple_click"
            : clicks === 2
              ? "double_click"
              : "click";
      const lx = typeof step.logicalX === "number" ? step.logicalX : Number(args.x ?? 0);
      const ly = typeof step.logicalY === "number" ? step.logicalY : Number(args.y ?? 0);
      await Native.mouseAction({
        action,
        x: lx,
        y: ly,
        label: step.label || "点击中…",
      });
      return { ok: true, summary: step.label || `点击 (${Math.round(lx)}, ${Math.round(ly)})` };
    }

    case "mouse_drag": {
      const lx1 = typeof step.logicalX === "number" ? step.logicalX : Number(args.from_x ?? 0);
      const ly1 = typeof step.logicalY === "number" ? step.logicalY : Number(args.from_y ?? 0);
      const lx2 = typeof step.logicalX2 === "number" ? step.logicalX2 : Number(args.to_x ?? lx1);
      const ly2 = typeof step.logicalY2 === "number" ? step.logicalY2 : Number(args.to_y ?? ly1);
      await Native.mouseAction({
        action: "drag",
        x: lx1,
        y: ly1,
        x2: lx2,
        y2: ly2,
        label: step.label || "拖拽中…",
      });
      return { ok: true, summary: step.label || "拖拽完成" };
    }

    case "mouse_scroll": {
      const lx = typeof step.logicalX === "number" ? step.logicalX : Number(args.x ?? 400);
      const ly = typeof step.logicalY === "number" ? step.logicalY : Number(args.y ?? 400);
      await Native.mouseAction({
        action: "scroll",
        x: lx,
        y: ly,
        dx: Number(args.dx ?? 0),
        dy: Number(args.dy ?? -240),
        label: step.label || "滚动中…",
      });
      return { ok: true, summary: step.label || "滚动完成" };
    }

    case "keyboard_type": {
      setCursorStatus("输入文字…", undefined, "pointer", true);
      await Native.keyboardType(String(args.text ?? ""), Boolean(args.press_enter));
      return { ok: true, summary: step.label || "输入文字" };
    }

    case "keyboard_hotkey": {
      const keys = Array.isArray(args.keys) ? args.keys.map(String) : [];
      setCursorStatus(step.label || "快捷键…", undefined, "pointer", true);
      await Native.keyboardHotkey(keys);
      return { ok: true, summary: step.label || `快捷键 ${keys.join("+")}` };
    }

    case "open_app": {
      const appName = String(args.name ?? step.app ?? "");
      setCursorStatus(appName ? `打开 ${appName}` : "打开应用…", undefined, "pointer", true);
      await Native.openTarget({ app: appName });
      await sleep(650);
      return { ok: true, summary: step.label || `打开应用 ${appName}` };
    }

    case "open_url": {
      const url = String(args.url ?? "");
      setCursorStatus("打开链接…", undefined, "pointer", true);
      await Native.openTarget({ url });
      await sleep(700);
      return { ok: true, summary: step.label || `打开链接 ${url.slice(0, 32)}` };
    }

    case "run_shell": {
      const command = String(args.command ?? "");
      if (isForbiddenGuiShellCommand(command)) {
        return { ok: false, summary: "跳过已禁用的界面脚本命令" };
      }
      const cwd = typeof args.cwd === "string" ? args.cwd : undefined;
      setCursorStatus("执行命令…", undefined, "pointer", true);
      const res = await Native.runShell(command, cwd);
      return {
        ok: res.exitCode === 0 && !res.timedOut,
        summary: step.label || `$ ${command.slice(0, 32)}`,
      };
    }

    case "clipboard_write": {
      await Native.clipboardWrite(String(args.text ?? ""));
      return { ok: true, summary: step.label || "写入剪贴板" };
    }

    case "annotate_screen": {
      const lx = typeof step.logicalX === "number" ? step.logicalX : Number(args.x ?? 100);
      const ly = typeof step.logicalY === "number" ? step.logicalY : Number(args.y ?? 100);
      const label =
        String(args.label ?? step.label ?? "这里")
          .replace(/^画圈(?:引导)?\s*"?|"$/g, "")
          .trim() || "这里";
      const w = Math.max(40, Number(args.width ?? 88));
      const h = Math.max(28, Number(args.height ?? 44));
      circleVirtualCursorAt(lx, ly, label, w, h, isFinalStep ? 4.8 : 3.4);
      await sleep(isFinalStep ? 750 : 580);
      return { ok: true, summary: step.label || `画圈引导 "${label}"` };
    }

    case "wait": {
      const ms = Math.min(Math.max(Number(args.ms ?? 600), 100), 5000);
      await sleep(ms);
      return { ok: true, summary: step.label || `等待 ${ms}ms` };
    }

    default:
      return { ok: false, summary: `不支持缓存回放的工具: ${step.tool}` };
  }
}

/**
 * One-click end-to-end replay of a saved task trajectory:
 *   1. Demand kick-off (`intent`): show original prompt + floating cursor intent pill
 *   2. Trajectory execution (`steps`): execute every recorded desktop/mouse/keyboard/circle step
 *   3. Final voice broadcast (`speak`): speak the recorded conclusion (or natural fallback) aloud
 * If no cached desktop steps exist or a step fails due to UI shift, seamlessly re-runs from the
 * original demand via the Agent with guaranteed final voice broadcast.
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
  liveMessages = [];
  liveTimeline.set([]);
  activeReplayStepIndex.set(-1);
  completedReplaySteps.set(0);

  const originalIntent = source.prompt || source.title;
  const cachedSteps = getReplayableCachedSteps(source.recordedSteps);

  // If no desktop/mouse trajectory steps exist yet, execute from original demand through final voice broadcast
  if (cachedSteps.length === 0) {
    await startTask(originalIntent, {
      replaceSessionId: source.id,
      forceSpeakOutcome: true,
    });
    return;
  }

  currentAbort = new AbortController();
  runningSessionId = source.id;
  const signalRef = currentAbort.signal;

  // Stage 1: Demand kick-off (需求端启动)
  replayStage.set("intent");
  agentStatus.set("running");
  agentStatusText.set(`需求启动 · ${source.title}`);
  setCursorStatus(`复用：${source.title}`, undefined, "spinner", true);
  playSfx("send");

  await Native.resetCursorTracking().catch(() => undefined);
  await sleep(260);

  if (signalRef.aborted) {
    replayStage.set("idle");
    agentStatus.set("idle");
    agentStatusText.set("已停止");
    currentAbort = null;
    runningSessionId = null;
    hideVirtualCursor();
    return;
  }

  let lastWasCircle = false;
  let handoffToSpeech = false;
  let fallbackToAgent = false;

  try {
    // Stage 2: Execute every trajectory step in order (所有轨迹执行)
    replayStage.set("steps");
    for (let i = 0; i < cachedSteps.length; i++) {
      if (signalRef.aborted) {
        agentStatus.set("idle");
        agentStatusText.set("已停止");
        return;
      }

      if (i > 0 && settings().mouseTakeoverGuard) {
        try {
          const takeover = await Native.checkHumanTakeover(65);
          if (takeover.moved) {
            agentStatus.set("paused");
            agentStatusText.set("检测到鼠标接管 · 已暂停");
            appendTimeline(source.id, {
              kind: "system",
              title: "检测到你移动了鼠标，轨迹复用已暂停",
            });
            return;
          }
        } catch {
          // ignore probe errors
        }
      }

      const step = cachedSteps[i];
      activeReplayStepIndex.set(i);
      agentStatusText.set(`执行轨迹 ${i + 1}/${cachedSteps.length} · ${step.label}`);
      lastWasCircle = step.tool === "annotate_screen";

      try {
        const res = await executeCachedStep(step, i === cachedSteps.length - 1);
        if (!res.ok) {
          fallbackToAgent = true;
          break;
        }
        completedReplaySteps.set(i + 1);
      } catch {
        fallbackToAgent = true;
        break;
      }

      if (i + 1 < cachedSteps.length && step.tool !== "open_app" && step.tool !== "open_url") {
        await sleep(220);
      }
    }

    if (fallbackToAgent) {
      activeReplayStepIndex.set(-1);
      completedReplaySteps.set(0);
      replayStage.set("idle");
      agentStatus.set("idle");
      currentAbort = null;
      runningSessionId = null;
      await startTask(originalIntent, {
        replaceSessionId: source.id,
        executionPrompt: buildReplayPrompt(source),
        forceSpeakOutcome: true,
      });
      return;
    }

    // Stage 3: Final voice broadcast (最后语音播报)
    activeReplayStepIndex.set(-1);
    replayStage.set("speak");
    playSfx("done");

    const replyText = resolveReplaySpokenOutcome(source, cachedSteps.length);
    updateAgent(source.id, (prev) => ({
      ...prev,
      updatedAt: Date.now(),
      lastOutcome: prev.lastOutcome.trim() ? prev.lastOutcome : replyText,
    }));
    appendTimeline(source.id, {
      kind: "assistant",
      title: replyText,
    });

    agentStatusText.set("语音播报中…");
    handoffToSpeech = await speakTextIfReady(
      replyText,
      true,
      undefined,
      undefined,
      originalIntent,
      true,
    );
    if (handoffToSpeech) {
      await waitForSpeechPlaybackFinish(signalRef);
    }

    if (!signalRef.aborted) {
      agentStatus.set("idle");
      agentStatusText.set("已完成");
    }
  } finally {
    activeReplayStepIndex.set(-1);
    completedReplaySteps.set(0);
    replayStage.set("idle");
    if (!fallbackToAgent) {
      currentAbort = null;
      runningSessionId = null;
      if (!handoffToSpeech && !lastWasCircle) {
        hideVirtualCursor();
      }
    }
  }
}

export async function resumeTask(): Promise<void> {
  if (agentStatus() !== "paused") return;
  const session = activeAgent();
  if (!session) return;
  await Native.resetCursorTracking().catch(() => undefined);
  void runLoop(session.id);
}

export function stopTask(): void {
  const wasRunning = agentStatus() === "running" || realtimeLiveActive();
  if (currentAbort) {
    currentAbort.abort();
    currentAbort = null;
  }
  runningSessionId = null;
  void closeRealtimeSession();
  void stopLiveRealtimeSession();
  stopVoiceAll();
  clearVirtualCursorAll();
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
    clearVirtualCursorAll();
    liveTimeline.set([]);
    activeReplayStepIndex.set(-1);
    completedReplaySteps.set(0);
    replayStage.set("idle");
  }
  const found = selectAgent(id);
  if (found) {
    liveMessages = [];
    if (agentStatus() !== "running") {
      agentStatus.set("idle");
      agentStatusText.set("就绪");
    }
  }
}

export function backToAgentsHome(): void {
  if (agentStatus() === "running") {
    stopTask();
  } else {
    clearVirtualCursorAll();
  }
  void closeRealtimeSession();
  closeActiveAgent();
  liveMessages = [];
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
    liveMessages = [];
    liveTimeline.set([]);
    activeReplayStepIndex.set(-1);
    completedReplaySteps.set(0);
    replayStage.set("idle");
    agentStatus.set("idle");
    agentStatusText.set("就绪");
  }
}
