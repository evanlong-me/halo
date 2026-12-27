import { callBridge } from "./call-bridge";
import type {
  AnnotateScreenResult,
  ExecResult,
  FrontmostInfo,
  HumanTakeoverResult,
  KeyboardTypeResult,
  MouseActionResult,
  ScreenCaptureResult,
  ScreenStreamPulse,
  ScreenSweepSampleResult,
} from "./types/desktop";

export const desktopBridge = {
  cancelActiveExecution: () => callBridge<{ ok: boolean }>("cancel_active_execution"),
  softFinishActiveStroke: () => callBridge<{ ok: boolean }>("soft_finish_active_stroke"),
  stopCaptureStream: () => callBridge<{ ok: boolean }>("stop_capture_stream"),
  screenStreamPulse: () => callBridge<ScreenStreamPulse>("screen_stream_pulse"),
  screenStreamMarkBaseline: () => callBridge<{ ok: boolean }>("screen_stream_mark_baseline"),
  captureScreen: (
    maxWidth = 1920,
    showCursor = true,
    opts?: {
      aspectAlign?: boolean;
      quality?: number;
      useStreamCache?: boolean;
      requireFreshAfterAction?: boolean;
      freshWaitBudgetMs?: number;
      maxFrameAgeMs?: number;
    },
  ) =>
    callBridge<ScreenCaptureResult>("capture_screen", {
      maxWidth,
      showCursor,
      cursorOnly: false,
      aspectAlign: opts?.aspectAlign ?? false,
      quality: opts?.quality,
      useStreamCache: opts?.useStreamCache ?? true,
      skipIfUnchanged: false,
      requireFreshAfterAction: opts?.requireFreshAfterAction ?? false,
      freshWaitBudgetMs: opts?.freshWaitBudgetMs,
      maxFrameAgeMs: opts?.maxFrameAgeMs,
      composeMultiDisplay: false,
    }),
  ensureWindowsShareable: () =>
    callBridge<{ ok: boolean }>("ensure_windows_shareable"),
  getFrontmostInfo: () => callBridge<FrontmostInfo>("get_frontmost_info"),
  mouseAction: (args: {
    action:
      | "click"
      | "double_click"
      | "triple_click"
      | "right_click"
      | "middle_click"
      | "move"
      | "drag"
      | "right_drag"
      | "sketch"
      | "scroll";
    x: number;
    y: number;
    x2?: number;
    y2?: number;
    strokes?: Array<Array<{ x: number; y: number; pauseMs?: number; pressure?: number }>>;
    sketchStyle?: "sketch" | "fluid" | "precise";
    sketchPace?: "delicate" | "thoughtful" | "expressive";
    sketchWeight?: "light" | "medium" | "heavy";
    strokeWeights?: Array<"light" | "medium" | "heavy" | null>;
    coordinateSpace?: "image" | "logical";
    imageWidth?: number;
    imageHeight?: number;
    logicalOriginX?: number;
    logicalOriginY?: number;
    logicalWidth?: number;
    logicalHeight?: number;
    dx?: number;
    dy?: number;
    label?: string;
    modifiers?: string[];
    speed?: "instant" | "fast" | "balanced" | "cinematic";
    skipAxProbe?: boolean;
  }) => callBridge<MouseActionResult>("mouse_action", args),
  annotateScreen: (args: {
    x: number;
    y: number;
    toX?: number;
    toY?: number;
    points?: Array<[number, number]>;
    width?: number;
    height?: number;
    style?:
      | "auto"
      | "circle"
      | "underline"
      | "box"
      | "arrow"
      | "bracket"
      | "line"
      | "highlight"
      | "check"
      | "cross"
      | "star"
      | "freehand"
      | "text"
      | "clear";
    text?: string;
    label?: string;
    color?: "coral" | "amber" | "emerald" | "sky" | "rose" | "violet" | "ink";
    keepExisting?: boolean;
    fontSize?: number;
    holdSeconds?: number;
    speed?: "instant" | "fast" | "balanced" | "cinematic";
    logicalOriginX?: number;
    logicalOriginY?: number;
    logicalWidth?: number;
    logicalHeight?: number;
  }) => callBridge<AnnotateScreenResult>("annotate_screen", args),
  screenSweepSample: (args: {
    mode: "scrub" | "scroll" | "probe";
    fromX: number;
    fromY: number;
    toX?: number;
    toY?: number;
    points?: Array<{ x: number; y: number; action?: "hover" | "click"; label?: string }>;
    dx?: number;
    dy?: number;
    samples?: number;
    holdButton?: boolean;
    wakeHover?: boolean;
    settleMs?: number;
    coordinateSpace?: "image" | "logical";
    imageWidth?: number;
    imageHeight?: number;
    logicalOriginX?: number;
    logicalOriginY?: number;
    logicalWidth?: number;
    logicalHeight?: number;
    label?: string;
  }) => callBridge<ScreenSweepSampleResult>("screen_sweep_sample", args),
  virtualCursor: (args: {
    cmd:
      | "move"
      | "glide_step"
      | "click"
      | "right_click"
      | "drag_start"
      | "drag_move"
      | "drag_end"
      | "scroll"
      | "typing"
      | "hotkey"
      | "status"
      | "hide"
      | "point"
      | "circle"
      | "mode"
      | "clear_circle"
      | "refresh_circle_hold"
      | "clear_all";
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    dx?: number;
    dy?: number;
    duration?: number;
    label?: string;
    mode?: "pointer" | "waveform" | "spinner" | "live";
    level?: number;
    follow?: boolean;
    forceFollow?: boolean;
    resumeFromLast?: boolean;
    holdSeconds?: number;
    shape?:
      | "arrow"
      | "hand"
      | "open_hand"
      | "closed_hand"
      | "grab"
      | "ibeam"
      | "ibeam_vertical"
      | "crosshair"
      | "resize_ew"
      | "resize_ns"
      | "resize_nwse"
      | "resize_nesw"
      | "not_allowed"
      | "busy"
      | "drag_copy"
      | "drag_link"
      | "context_menu"
      | "zoom_in"
      | "zoom_out";
    style?:
      | "auto"
      | "circle"
      | "underline"
      | "box"
      | "arrow"
      | "bracket"
      | "line"
      | "highlight"
      | "check"
      | "cross"
      | "star"
      | "freehand"
      | "text"
      | "clear";
    ime?: string;
    badge?: string;
    mirrorSystemCursor?: boolean;
  }) => callBridge<{ ok: boolean }>("virtual_cursor", args),
  checkHumanTakeover: (thresholdPx = 65) =>
    callBridge<HumanTakeoverResult>("check_human_takeover", { thresholdPx }),
  resetCursorTracking: () => callBridge<{ ok: boolean }>("reset_cursor_tracking"),
  keyboardType: (
    text: string,
    pressEnter = false,
    opts?: { useActiveIme?: boolean; speed?: "instant" | "fast" | "balanced" | "cinematic" },
  ) =>
    callBridge<KeyboardTypeResult>("keyboard_type", {
      text,
      pressEnter,
      useActiveIme: opts?.useActiveIme ?? true,
      speed: opts?.speed ?? "fast",
    }),
  keyboardHotkey: (keys: string[]) => callBridge<{ ok: boolean }>("keyboard_hotkey", { keys }),
  runShell: (command: string, cwd?: string, timeoutMs = 30000) =>
    callBridge<ExecResult>("run_shell", { command, cwd, timeoutMs }),
  openTarget: (args: { app?: string; url?: string; path?: string }) =>
    callBridge<{ ok: boolean }>("open_target", args),
  clipboardRead: () => callBridge<{ text: string }>("clipboard_read"),
  clipboardWrite: (
    arg: string | { text?: string; imagePath?: string; filePaths?: string[] },
  ) =>
    callBridge<{ ok: boolean; verified?: boolean; length?: number }>(
      "clipboard_write",
      typeof arg === "string" ? { text: arg } : arg,
    ),
  quicklookPreview: (path: string) =>
    callBridge<{ ok: boolean }>("quicklook_preview", { path }),
  revealPathInFinder: (path: string) =>
    callBridge<{ ok: boolean }>("reveal_path_in_finder", { path }),
};
