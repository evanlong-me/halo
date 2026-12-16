import { MacBridge } from "halo-native";

export interface PermissionItem {
  id: string;
  name: string;
  category: "core" | "extended";
  status: "granted" | "denied" | "unknown";
  required: boolean;
  canPrompt: boolean;
  settingsUrl: string;
  detail: string;
}

export interface RuntimeIdentity {
  executable: string;
  bundlePath: string | null;
  isBundled: boolean;
  pid: number;
}

export interface ScreenCaptureResult {
  base64: string;
  mimeType: string;
  imageWidth: number;
  imageHeight: number;
  logicalWidth: number;
  logicalHeight: number;
  cursorX: number;
  cursorY: number;
  frontmostApp: string;
  frontmostWindow: string;
}

export interface AxNode {
  role: string;
  title?: string;
  value?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

export interface UiTreeResult {
  frontmostApp: string;
  windowTitle: string;
  pid: number;
  logicalWidth: number;
  logicalHeight: number;
  accessibilityTrusted: boolean;
  nodes: AxNode[];
}

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface MouseActionResult {
  ok: boolean;
  logicalX: number;
  logicalY: number;
}

export interface HumanTakeoverResult {
  moved: boolean;
  distance: number;
  cursorX: number;
  cursorY: number;
}

export interface VoicePresetOption {
  id: string;
  label: string;
  note: string;
}

export interface VoiceModelState {
  id: "asr" | "tts";
  name: string;
  status: "not_downloaded" | "downloading" | "ready" | "error";
  downloadedBytes: number;
  totalBytes: number;
  progress: number;
  speedBytesPerSec: number;
  sourceLabel: string;
  currentFile: string;
  error?: string | null;
}

export interface VoiceStatusResult {
  asr: VoiceModelState;
  tts: VoiceModelState;
  recording: boolean;
  speaking: boolean;
  voices: VoicePresetOption[];
}

export interface TranscribeResult {
  ok: boolean;
  text: string;
}

async function callBridge<T>(action: string, payload: Record<string, unknown> = {}): Promise<T> {
  const raw = await MacBridge.call(action, JSON.stringify(payload));
  return JSON.parse(raw) as T;
}

export const Native = {
  runtimeIdentity: () => callBridge<RuntimeIdentity>("runtime_identity"),
  checkPermissions: () => callBridge<PermissionItem[]>("check_permissions"),
  requestPermission: (id: string) => callBridge<PermissionItem[]>("request_permission", { id }),
  requestAllCorePermissions: () => callBridge<PermissionItem[]>("request_all_core_permissions"),
  openSystemSettings: (url: string) => callBridge<{ ok: boolean }>("open_system_settings", { url }),
  captureScreen: (maxWidth = 1280, showCursor = true) =>
    callBridge<ScreenCaptureResult>("capture_screen", { maxWidth, showCursor }),
  getUiTree: (maxNodes = 100) => callBridge<UiTreeResult>("get_ui_tree", { maxNodes }),
  mouseAction: (args: {
    action: "click" | "double_click" | "triple_click" | "right_click" | "move" | "drag" | "scroll";
    x: number;
    y: number;
    x2?: number;
    y2?: number;
    imageWidth?: number;
    imageHeight?: number;
    dx?: number;
    dy?: number;
    label?: string;
  }) => callBridge<MouseActionResult>("mouse_action", args),
  virtualCursor: (args: {
    cmd: "move" | "click" | "status" | "hide";
    x?: number;
    y?: number;
    label?: string;
  }) => callBridge<{ ok: boolean }>("virtual_cursor", args),
  voiceStatus: () => callBridge<VoiceStatusResult>("voice_status"),
  voiceDownload: (model: "asr" | "tts") =>
    callBridge<VoiceStatusResult>("voice_download", { model }),
  voiceCancelDownload: (model: "asr" | "tts") =>
    callBridge<VoiceStatusResult>("voice_cancel_download", { model }),
  voiceDeleteModel: (model: "asr" | "tts") =>
    callBridge<VoiceStatusResult>("voice_delete_model", { model }),
  voiceRecordStart: () => callBridge<{ ok: boolean }>("voice_record_start"),
  voiceRecordCancel: () => callBridge<{ ok: boolean }>("voice_record_cancel"),
  voiceRecordStop: () => callBridge<TranscribeResult>("voice_record_stop"),
  voiceSpeak: (text: string, voice?: string, instruct?: string) =>
    callBridge<{ ok: boolean }>("voice_speak", { text, voice, instruct }),
  voicePlayPcm: (base64Pcm: string, sampleRate = 24000) =>
    callBridge<{ ok: boolean }>("voice_play_pcm", { base64Pcm, sampleRate }),
  voiceStopSpeak: () => callBridge<{ ok: boolean }>("voice_stop_speak"),
  checkHumanTakeover: (thresholdPx = 65) =>
    callBridge<HumanTakeoverResult>("check_human_takeover", { thresholdPx }),
  resetCursorTracking: () => callBridge<{ ok: boolean }>("reset_cursor_tracking"),
  keyboardType: (text: string, pressEnter = false) =>
    callBridge<{ ok: boolean }>("keyboard_type", { text, pressEnter }),
  keyboardHotkey: (keys: string[]) => callBridge<{ ok: boolean }>("keyboard_hotkey", { keys }),
  runAppleScript: (script: string, language: "applescript" | "javascript" = "applescript", timeoutMs = 15000) =>
    callBridge<ExecResult>("run_applescript", { script, language, timeoutMs }),
  runShell: (command: string, cwd?: string, timeoutMs = 30000) =>
    callBridge<ExecResult>("run_shell", { command, cwd, timeoutMs }),
  openTarget: (args: { app?: string; url?: string; path?: string }) =>
    callBridge<{ ok: boolean }>("open_target", args),
  clipboardRead: () => callBridge<{ text: string }>("clipboard_read"),
  clipboardWrite: (text: string) => callBridge<{ ok: boolean }>("clipboard_write", { text }),
};
