import { signal } from "nsh";
import { callModel, type ChatMessage, type ImageAttachment } from "../llm/client";
import { getActiveProvider, settings, type AgentMode } from "../llm/providers";
import {
  closeRealtimeSession,
  realtimeConnected,
  runRealtimeTurn,
  supportsNativeRealtime,
} from "../llm/realtime";
import { Native, type ScreenCaptureResult } from "../native";
import {
  buildEffectiveSystemPrompt,
  compactConversationIfNeeded,
  isContextOverflowError,
} from "./context";
import {
  activeAgent,
  activeAgentId,
  agents,
  buildReplayPrompt,
  closeActiveAgent,
  createAgent,
  deleteAgent,
  selectAgent,
  updateAgent,
  type RecordedStep,
  type TimelineItem,
} from "./sessions";
import { getToolsForMode } from "./tools";
import { speakTextIfReady, stopVoiceAll } from "./voice";

export type { RecordedStep, TimelineItem } from "./sessions";
export { realtimeConnected };
export type AgentStatus = "idle" | "running" | "paused" | "error";

export interface ScreenAnnotation {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  label: string;
  kind: "box" | "ring";
  transient?: boolean;
}

export const agentStatus = signal<AgentStatus>("idle");
export const agentStatusText = signal<string>("就绪");
export const annotations = signal<ScreenAnnotation[]>([]);

/** Reactive trajectory items of the currently open Agent session. */
export function timeline(): TimelineItem[] {
  return activeAgent()?.timeline ?? [];
}

let currentAbort: AbortController | null = null;
let runningSessionId: string | null = null;
let lastCaptureMeta: {
  imageWidth: number;
  imageHeight: number;
  logicalWidth: number;
  logicalHeight: number;
} | null = null;

/** Live in-memory messages for the active run (keeps latest 2 raw screenshots in RAM). */
let liveMessages: ChatMessage[] = [];

function nextId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function setCursorStatus(label: string, coords?: { x: number; y: number }): void {
  void Native.virtualCursor({
    cmd: "status",
    label,
    x: coords?.x,
    y: coords?.y,
  }).catch(() => undefined);
}

function hideVirtualCursor(): void {
  void Native.virtualCursor({ cmd: "hide" }).catch(() => undefined);
}

function appendTimeline(sessionId: string, item: Omit<TimelineItem, "id" | "timestamp">): string {
  const id = nextId("item");
  const entry: TimelineItem = {
    ...item,
    id,
    timestamp: Date.now(),
  };
  updateAgent(sessionId, (s) => ({
    ...s,
    updatedAt: Date.now(),
    timeline: [...s.timeline, entry],
  }));
  return id;
}

function updateTimelineTitle(sessionId: string, itemId: string, title: string): void {
  updateAgent(sessionId, (s) => ({
    ...s,
    updatedAt: Date.now(),
    timeline: s.timeline.map((item) => (item.id === itemId ? { ...item, title } : item)),
  }));
}

function appendRecordedStep(
  sessionId: string,
  step: Omit<RecordedStep, "id" | "timestamp">,
): void {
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

function syncSessionState(
  sessionId: string,
  patch: {
    messages?: ChatMessage[];
    memorySummary?: string;
    compactedCount?: number;
  },
): void {
  updateAgent(sessionId, (s) => ({
    ...s,
    updatedAt: Date.now(),
    messages: patch.messages ?? s.messages,
    memorySummary: patch.memorySummary ?? s.memorySummary,
    compactedCount: patch.compactedCount ?? s.compactedCount,
  }));
}

function scaleToLogical(x: number, y: number, w = 0, h = 0) {
  if (!lastCaptureMeta) {
    return { x, y, w, h };
  }
  const { imageWidth, imageHeight, logicalWidth, logicalHeight } = lastCaptureMeta;
  const rx = imageWidth > 0 ? logicalWidth / imageWidth : 1;
  const ry = imageHeight > 0 ? logicalHeight / imageHeight : 1;
  return {
    x: Math.round(x * rx),
    y: Math.round(y * ry),
    w: Math.round(w * rx),
    h: Math.round(h * ry),
  };
}

function buildSystemPrompt(mode: AgentMode, visionEnabled: boolean): string {
  if (mode === "realtime") {
    return [
      "You are Halo in REALTIME MODE (Skydive-fast zero-screenshot desktop assistant).",
      "NEVER request or wait for screenshots. Operate directly and immediately using Accessibility UI tree (`get_ui_tree`), native macOS commands (`open_app`, `open_url`, `run_applescript`, `run_shell`), virtual mouse (`mouse_click`, `mouse_drag`, `mouse_scroll`), and keyboard (`keyboard_type`, `keyboard_hotkey`).",
      "Batch independent tool calls together in a single turn whenever possible for maximum speed.",
      "When calling `mouse_click`, pass a short 2-6 char Chinese `label` (e.g. `点击提交`).",
      "Keep spoken/text responses crisp, natural, and concise (Chinese/English mixed as appropriate).",
    ].join("\n\n");
  }

  const modeDesc =
    mode === "guide"
      ? "You are in GUIDE MODE. Observe the Mac screen and draw helpful visual highlights using `annotate_screen`, or explain clearly what the user should click next. Do NOT take over the mouse or keyboard."
      : "You are in CONTROL MODE. You operate macOS through Halo's independent virtual cursor (non-intrusive Accessibility click + synthetic fallback), keyboard, AppleScript, and zsh shell.";

  const obsHint = visionEnabled
    ? "Use `capture_screen` when you need a fresh visual observation; screenshots are automatically scaled from image pixels to macOS logical points when calling `mouse_click`/`mouse_drag`/`mouse_scroll`."
    : "Vision is disabled for this model. Use `get_ui_tree` to inspect Accessibility UI elements (with exact logical coordinates) and `run_applescript` / `run_shell` to automate tasks reliably.";

  return [
    "You are Halo, a minimalist, fast, reliable macOS desktop assistant.",
    modeDesc,
    obsHint,
    "Prefer fast native commands (`open_app`, `run_applescript`, `run_shell`) when appropriate, and GUI clicks/typing when interacting with visual apps.",
    "When calling `mouse_click`, optionally pass a very short 2-6 character Chinese `label` (e.g. `点击发送`, `打开设置`) that appears smoothly beside Halo's virtual cursor and gets saved into the reusable workflow step log.",
    "Be concise in your final response to the user (in Chinese if the user writes in Chinese).",
  ].join("\n\n");
}

function cursorHintForTool(name: string, args: Record<string, unknown>): string | null {
  switch (name) {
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
  mode: AgentMode,
): Promise<ToolExecOutcome> {
  const s = settings();

  if (mode === "realtime" && name === "capture_screen") {
    return {
      ok: false,
      summary: "实时模式跳过截屏",
      content: JSON.stringify({
        error: "capture_screen is disabled in realtime mode; use get_ui_tree or native commands.",
      }),
    };
  }

  if (mode !== "guide" && s.mouseTakeoverGuard && name.startsWith("mouse_")) {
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
    case "capture_screen": {
      const cap: ScreenCaptureResult = await Native.captureScreen(1280, true);
      lastCaptureMeta = {
        imageWidth: cap.imageWidth,
        imageHeight: cap.imageHeight,
        logicalWidth: cap.logicalWidth,
        logicalHeight: cap.logicalHeight,
      };
      const label = `预览 ${cap.frontmostApp || "桌面"}${cap.frontmostWindow ? ` · ${cap.frontmostWindow.slice(0, 18)}` : ""}`;
      return {
        ok: true,
        summary: label,
        content: JSON.stringify({
          imageWidth: cap.imageWidth,
          imageHeight: cap.imageHeight,
          logicalWidth: cap.logicalWidth,
          logicalHeight: cap.logicalHeight,
          cursorX: Math.round(cap.cursorX),
          cursorY: Math.round(cap.cursorY),
          frontmostApp: cap.frontmostApp,
          frontmostWindow: cap.frontmostWindow,
        }),
        images: [{ base64: cap.base64, mimeType: cap.mimeType }],
        recordedStep: {
          kind: "preview",
          label,
          tool: "capture_screen",
          args: {},
          app: cap.frontmostApp || undefined,
          windowTitle: cap.frontmostWindow || undefined,
        },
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
        recordedStep: {
          kind: "preview",
          label,
          tool: "get_ui_tree",
          args: { max_nodes: maxNodes },
          app: tree.frontmostApp || undefined,
          windowTitle: tree.windowTitle || undefined,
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
      const res = await Native.mouseAction({
        action: "drag",
        x: Number(args.from_x ?? 0),
        y: Number(args.from_y ?? 0),
        x2: Number(args.to_x ?? 0),
        y2: Number(args.to_y ?? 0),
        imageWidth: lastCaptureMeta?.imageWidth,
        imageHeight: lastCaptureMeta?.imageHeight,
        label: "拖拽中…",
      });
      return {
        ok: true,
        summary: `拖拽至 (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`,
        content: JSON.stringify(res),
        recordedStep: {
          kind: "drag",
          label: `拖拽至 (${Math.round(res.logicalX)}, ${Math.round(res.logicalY)})`,
          tool: "mouse_drag",
          args: {
            from_x: Number(args.from_x ?? 0),
            from_y: Number(args.from_y ?? 0),
            to_x: Number(args.to_x ?? 0),
            to_y: Number(args.to_y ?? 0),
          },
          logicalX: res.logicalX,
          logicalY: res.logicalY,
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
      const script = String(args.script ?? "");
      const language = args.language === "javascript" ? "javascript" : "applescript";
      const res = await Native.runAppleScript(script, language);
      return {
        ok: res.exitCode === 0 && !res.timedOut,
        summary: `AppleScript (${res.exitCode === 0 ? "成功" : `exit ${res.exitCode}`})`,
        content: JSON.stringify(res),
      };
    }

    case "run_shell": {
      const command = String(args.command ?? "");
      const cwd = typeof args.cwd === "string" ? args.cwd : undefined;
      const res = await Native.runShell(command, cwd);
      return {
        ok: res.exitCode === 0 && !res.timedOut,
        summary: `$ ${command.slice(0, 32)}${command.length > 32 ? "…" : ""}`,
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
      };
    }

    case "annotate_screen": {
      const rawX = Number(args.x ?? 100);
      const rawY = Number(args.y ?? 100);
      const rawW = Number(args.width ?? 140);
      const rawH = Number(args.height ?? 48);
      const scaled = scaleToLogical(rawX, rawY, rawW, rawH);
      const label = String(args.label ?? "");
      const kind = args.kind === "ring" ? "ring" : "box";
      annotations.update((list) => [
        ...list.filter((a) => !a.transient).slice(-5),
        {
          id: nextId("ann"),
          x: scaled.x,
          y: scaled.y,
          width: Math.max(32, scaled.w),
          height: Math.max(32, scaled.h),
          label,
          kind,
        },
      ]);
      return {
        ok: true,
        summary: `屏幕标注 "${label}"`,
        content: JSON.stringify({ ok: true, x: scaled.x, y: scaled.y }),
        recordedStep: {
          kind: "preview",
          label: `标注 "${label}"`,
          tool: "annotate_screen",
          args: { label, kind },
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
): Promise<boolean> {
  const { preset, creds } = getActiveProvider();
  if (!supportsNativeRealtime(preset)) {
    return false;
  }

  const tools = getToolsForMode("realtime", false);
  const currentSession = activeAgent();
  const basePrompt = buildSystemPrompt("realtime", false);
  const systemPrompt = buildEffectiveSystemPrompt(basePrompt, currentSession?.memorySummary ?? "");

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

    if (res.text && !streamingItemId) {
      appendTimeline(sessionId, {
        kind: "assistant",
        title: res.text,
      });
    }

    liveMessages.push({ role: "assistant", text: res.text });
    syncSessionState(sessionId, { messages: liveMessages });

    agentStatus.set("idle");
    agentStatusText.set("实时就绪");

    if (!res.usedNativeAudio && res.text) {
      handoffToSpeech = await speakTextIfReady(res.text);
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

async function runLoop(sessionId: string): Promise<void> {
  const s = settings();
  const { preset, creds } = getActiveProvider();
  const isRealtime = s.mode === "realtime";
  const effectiveVision = isRealtime ? false : creds.visionEnabled;
  const tools = getToolsForMode(s.mode, effectiveVision);
  const baseSystemPrompt = buildSystemPrompt(s.mode, effectiveVision);

  currentAbort = new AbortController();
  runningSessionId = sessionId;
  const signalRef = currentAbort.signal;

  agentStatus.set("running");
  let lastFailedSig = "";
  let repeatFailCount = 0;
  let handoffToSpeech = false;

  try {
    while (true) {
      if (signalRef.aborted) {
        agentStatus.set("idle");
        agentStatusText.set("已停止");
        return;
      }

      const currentSession = activeAgent();
      let memorySummary = currentSession?.memorySummary ?? "";
      let compactedCount = currentSession?.compactedCount ?? 0;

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
        syncSessionState(sessionId, {
          messages: liveMessages,
          memorySummary,
          compactedCount,
        });
      }

      const recorded = currentSession?.recordedSteps.length ?? 0;
      agentStatusText.set(
        isRealtime
          ? "实时极速响应中…"
          : recorded > 0
            ? `思考中 · 已记录 ${recorded} 步操作`
            : "思考中…",
      );
      setCursorStatus(isRealtime ? "实时响应中…" : "思考中…");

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
          agentStatusText.set("压缩上下文记忆中…");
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
          syncSessionState(sessionId, {
            messages: liveMessages,
            memorySummary,
            compactedCount,
          });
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

      if (response.text.trim()) {
        appendTimeline(sessionId, {
          kind: "assistant",
          title: response.text.trim(),
        });
      }

      liveMessages.push({
        role: "assistant",
        text: response.text,
        toolCalls: response.toolCalls,
      });

      syncSessionState(sessionId, {
        messages: liveMessages,
        memorySummary,
        compactedCount,
      });

      if (response.toolCalls.length === 0) {
        agentStatus.set("idle");
        agentStatusText.set("已完成");
        if (response.text.trim()) {
          handoffToSpeech = await speakTextIfReady(response.text.trim());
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
          syncSessionState(sessionId, { messages: liveMessages });
        } catch (err) {
          if (err instanceof Error && err.message === "__HUMAN_TAKEOVER__") {
            agentStatus.set("paused");
            agentStatusText.set("检测到人工移动鼠标，已暂停");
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
          syncSessionState(sessionId, { messages: liveMessages });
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
    appendTimeline(sessionId, {
      kind: "system",
      title: "请求或执行失败",
      detail: msg,
      ok: false,
    });
  } finally {
    currentAbort = null;
    runningSessionId = null;
    if (!handoffToSpeech) {
      hideVirtualCursor();
    }
  }
}

export async function startTask(prompt: string): Promise<void> {
  const trimmed = prompt.trim();
  if (!trimmed || agentStatus() === "running") return;

  const s = settings();
  const { preset, creds } = getActiveProvider();

  let session = activeAgent();
  const isNewSession = !session;
  if (!session) {
    session = createAgent(trimmed, s.mode);
    liveMessages = [];
  } else if (liveMessages.length === 0 && session.messages.length > 0) {
    liveMessages = [...session.messages];
  }

  const sessionId = session.id;

  if (!creds.apiKey.trim() && preset.id !== "custom") {
    appendTimeline(sessionId, {
      kind: "system",
      title: `请先在设置中配置 ${preset.shortName} 的 API Key`,
      ok: false,
    });
    return;
  }

  annotations.set([]);
  await Native.resetCursorTracking().catch(() => undefined);

  appendTimeline(sessionId, {
    kind: "user",
    title: trimmed,
  });

  // REALTIME MODE: ZERO screenshots — connect directly to vendor realtime model!
  if (s.mode === "realtime") {
    liveMessages.push({ role: "user", text: trimmed });
    syncSessionState(sessionId, { messages: liveMessages });

    const handled = await runRealtimeSessionTurn(sessionId, trimmed);
    if (!handled) {
      void runLoop(sessionId);
    }
    return;
  }

  agentStatus.set("running");
  agentStatusText.set("观察屏幕…");
  setCursorStatus("观察屏幕…");

  let turnContext = isNewSession ? `User request: ${trimmed}` : `User follow-up: ${trimmed}`;
  const images: ImageAttachment[] = [];

  if (creds.visionEnabled) {
    try {
      const cap = await Native.captureScreen(1280, true);
      lastCaptureMeta = {
        imageWidth: cap.imageWidth,
        imageHeight: cap.imageHeight,
        logicalWidth: cap.logicalWidth,
        logicalHeight: cap.logicalHeight,
      };
      images.push({ base64: cap.base64, mimeType: cap.mimeType });
      turnContext += `\nFrontmost app: ${cap.frontmostApp || "Desktop"} (${cap.frontmostWindow || "no title"}), screen ${cap.imageWidth}x${cap.imageHeight} (logical ${Math.round(cap.logicalWidth)}x${Math.round(cap.logicalHeight)}).`;
      appendRecordedStep(sessionId, {
        kind: "preview",
        label: `预览 ${cap.frontmostApp || "桌面"}`,
        tool: "capture_screen",
        args: {},
        app: cap.frontmostApp || undefined,
        windowTitle: cap.frontmostWindow || undefined,
      });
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
  syncSessionState(sessionId, { messages: liveMessages });

  void runLoop(sessionId);
}

/**
 * Reuses a previously learned Agent's recorded mouse/input/preview steps as a structured playbook
 * (e.g. repeating a tax-filing or multi-form submission sequence).
 */
export async function replayAgentSteps(sessionId: string): Promise<void> {
  if (agentStatus() === "running") return;
  const source = agents().find((a) => a.id === sessionId);
  if (!source || source.recordedSteps.length === 0) return;

  selectAgent(source.id);
  liveMessages = [...source.messages];
  const replayPrompt = buildReplayPrompt(source);
  await startTask(replayPrompt);
}

export async function resumeTask(): Promise<void> {
  if (agentStatus() !== "paused") return;
  const session = activeAgent();
  if (!session) return;
  await Native.resetCursorTracking().catch(() => undefined);
  void runLoop(session.id);
}

export function stopTask(): void {
  if (currentAbort) {
    currentAbort.abort();
    currentAbort = null;
  }
  runningSessionId = null;
  void closeRealtimeSession();
  stopVoiceAll();
  hideVirtualCursor();
  annotations.set([]);
  agentStatus.set("idle");
  agentStatusText.set("已停止");
}

export function openAgent(id: string): void {
  if (agentStatus() === "running" && runningSessionId !== id) {
    return;
  }
  void closeRealtimeSession();
  const found = selectAgent(id);
  if (found) {
    liveMessages = [...found.messages];
    annotations.set([]);
    if (agentStatus() !== "running") {
      agentStatus.set("idle");
      agentStatusText.set("就绪");
    }
  }
}

export function backToAgentsHome(): void {
  if (agentStatus() === "running") {
    stopTask();
  }
  void closeRealtimeSession();
  closeActiveAgent();
  liveMessages = [];
  annotations.set([]);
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
    annotations.set([]);
    agentStatus.set("idle");
    agentStatusText.set("就绪");
  }
}
