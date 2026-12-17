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

export interface CapturedScreen {
  screenIndex: number;
  label: string;
  isCursorScreen: boolean;
  base64: string;
  mimeType: string;
  imageWidth: number;
  imageHeight: number;
  logicalOriginX: number;
  logicalOriginY: number;
  logicalWidth: number;
  logicalHeight: number;
}

export interface SystemOverlayInfo {
  appName: string;
  bundleId: string;
  pid: number;
  hiddenFromScreenshot: boolean;
  windowCount: number;
  nodes: AxNode[];
}

export interface ScreenCaptureResult {
  base64: string;
  mimeType: string;
  imageWidth: number;
  imageHeight: number;
  logicalOriginX: number;
  logicalOriginY: number;
  logicalWidth: number;
  logicalHeight: number;
  cursorX: number;
  cursorY: number;
  frontmostApp: string;
  frontmostWindow: string;
  screens: CapturedScreen[];
  unchanged?: boolean;
  frameHash?: string;
  recordingActive?: boolean;
  excludedWindowCount?: number;
  captureMs?: number;
  activeSystemOverlays?: SystemOverlayInfo[];
}

export interface ScreenContentProbeResult {
  ok: boolean;
  width: number;
  height: number;
  error: string;
  errorCode?: string;
  recordingActive?: boolean;
  excludedWindowCount?: number;
}

export interface AxNode {
  role: string;
  title?: string;
  value?: string;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  cx?: number;
  cy?: number;
}

export interface FrontmostInfo {
  appName: string;
  bundleId: string;
  pid: number;
  windowTitle: string;
  displayOriginX?: number;
  displayOriginY?: number;
  displayWidth?: number;
  displayHeight?: number;
  resolvedViaZOrder?: boolean;
}

export interface UiTreeResult {
  frontmostApp: string;
  windowTitle: string;
  pid: number;
  logicalOriginX?: number;
  logicalOriginY?: number;
  logicalWidth: number;
  logicalHeight: number;
  accessibilityTrusted: boolean;
  resolvedViaZOrder?: boolean;
  axMs?: number;
  nodes: AxNode[];
  systemOverlays?: SystemOverlayInfo[];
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

export interface StreamMicPollResult {
  active: boolean;
  level: number;
  gateOpen?: boolean;
  bargeIn?: boolean;
  speaking?: boolean;
  chunks: string[];
}

export interface VoiceprintEnrollPollResult {
  active: boolean;
  recordingMs: number;
  voicedMs: number;
  speaking: boolean;
  readyToFinish: boolean;
  level: number;
}

export interface VoiceprintStatus {
  enrolled: boolean;
  enrolledAtMs: number;
  voicedFrames: number;
  sampleDurationSec: number;
  f0MeanHz: number;
  lockEnabled: boolean;
  noiseSuppression: boolean;
  speakingMuteMic: boolean;
  strictness: string;
  lastSimilarity: number;
  gateOpen: boolean;
  noiseFloor: number;
  rejectedEvents: number;
  engine?: string;
  modelReady?: boolean;
  modelDownloading?: boolean;
  modelProgress?: number;
}

export type VoiceHotkeyTarget = "ptt" | "live_toggle";

export interface PttHotkeyConfig {
  mode: "single_modifier" | "modifier_combo" | "key_combo";
  keyCode: number;
  modifiers: number;
  label: string;
}

export interface PttEvent {
  event: "pressed" | "released" | "live_toggle" | "captured" | "capture_cancelled" | "ready";
  target?: VoiceHotkeyTarget;
  timestampMs?: number;
  durationMs?: number;
  active?: boolean;
  spec?: PttHotkeyConfig;
}

export interface PttPollResult {
  active: boolean;
  events: PttEvent[];
}

export type SfxName =
  | "send"
  | "back"
  | "confirm"
  | "click"
  | "key"
  | "point"
  | "ptt_start"
  | "ptt_stop"
  | "call_start"
  | "call_end"
  | "done"
  | "stop"
  | "error";

export interface FsReadTextResult {
  ok: boolean;
  exists: boolean;
  path: string;
  content: string;
  error?: string | null;
}

export interface DiscoveredSkillFile {
  id: string;
  name: string;
  description: string;
  source: string;
  rootDir: string;
  skillDir: string;
  skillMdPath: string;
  hasScripts: boolean;
  hasReferences: boolean;
}

export interface ReadSkillContentResult {
  ok: boolean;
  path: string;
  content: string;
  relatedFiles: string[];
  error?: string | null;
}

export interface ImportedMcpSource {
  source: string;
  path: string;
  servers: Record<string, Record<string, unknown>>;
}

export interface McpStdioConfig {
  id: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  timeoutMs?: number;
}

export interface NativeMcpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpListToolsResult {
  ok: boolean;
  serverName?: string | null;
  serverVersion?: string | null;
  tools: NativeMcpToolInfo[];
  error?: string | null;
}

export interface McpCallToolResult {
  ok: boolean;
  isError: boolean;
  content: string;
  error?: string | null;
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
  revealAppInFinder: () => callBridge<{ ok: boolean }>("reveal_app_in_finder"),
  probeScreenContent: () => callBridge<ScreenContentProbeResult>("probe_screen_content"),
  stopCaptureStream: () => callBridge<{ ok: boolean }>("stop_capture_stream"),
  captureScreen: (
    maxWidth = 1280,
    showCursor = true,
    opts?: {
      cursorOnly?: boolean;
      aspectAlign?: boolean;
      quality?: number;
      useStreamCache?: boolean;
      prevFrameHash?: string;
      skipIfUnchanged?: boolean;
    },
  ) =>
    callBridge<ScreenCaptureResult>("capture_screen", {
      maxWidth,
      showCursor,
      cursorOnly: opts?.cursorOnly ?? false,
      aspectAlign: opts?.aspectAlign ?? false,
      quality: opts?.quality,
      useStreamCache: opts?.useStreamCache ?? false,
      prevFrameHash: opts?.prevFrameHash,
      skipIfUnchanged: opts?.skipIfUnchanged ?? false,
    }),
  getFrontmostInfo: () => callBridge<FrontmostInfo>("get_frontmost_info"),
  getUiTree: (
    maxNodes = 100,
    opts?: { includeSystemOverlays?: boolean; targetApp?: string },
  ) =>
    callBridge<UiTreeResult>("get_ui_tree", {
      maxNodes,
      includeSystemOverlays: opts?.includeSystemOverlays ?? true,
      targetApp: opts?.targetApp,
    }),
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
      | "scroll";
    x: number;
    y: number;
    x2?: number;
    y2?: number;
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
    speed?: "fast" | "balanced" | "cinematic";
  }) => callBridge<MouseActionResult>("mouse_action", args),
  virtualCursor: (args: {
    cmd:
      | "move"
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
    shape?: "arrow" | "ibeam" | "hand" | "grab";
    ime?: string;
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
  voiceSpeak: (
    text: string,
    voice?: string,
    instruct?: string,
    allowSystemFallback = false,
  ) =>
    callBridge<{ ok: boolean }>("voice_speak", {
      text,
      voice,
      instruct,
      allowSystemFallback,
    }),
  voicePlayPcm: (base64Pcm: string, sampleRate = 24000) =>
    callBridge<{ ok: boolean }>("voice_play_pcm", { base64Pcm, sampleRate }),
  voiceStopSpeak: () => callBridge<{ ok: boolean }>("voice_stop_speak"),
  voiceStreamStart: (sampleRate = 16000) =>
    callBridge<{ ok: boolean }>("voice_stream_start", { sampleRate }),
  voiceStreamPoll: () => callBridge<StreamMicPollResult>("voice_stream_poll"),
  voiceStreamSetMuted: (muted: boolean) =>
    callBridge<{ ok: boolean }>("voice_stream_set_muted", { muted }),
  voiceStreamStop: () => callBridge<{ ok: boolean }>("voice_stream_stop"),
  voiceStreamPlayPcm: (base64Pcm: string, sampleRate = 24000, turnGen = 0) =>
    callBridge<{ ok: boolean }>("voice_stream_play_pcm", { base64Pcm, sampleRate, turnGen }),
  voiceStreamStopAudio: () => callBridge<{ ok: boolean }>("voice_stream_stop_audio"),
  voiceFrontEndConfig: (args: {
    noiseSuppression: boolean;
    voiceprintLock: boolean;
    strictness: "standard" | "strict";
    speakingMuteMic: boolean;
  }) => callBridge<VoiceprintStatus>("voice_front_end_config", args),
  voiceprintStatus: () => callBridge<VoiceprintStatus>("voiceprint_status"),
  voiceprintEnrollStart: () => callBridge<{ ok: boolean }>("voiceprint_enroll_start"),
  voiceprintEnrollPoll: () => callBridge<VoiceprintEnrollPollResult>("voiceprint_enroll_poll"),
  voiceprintEnrollFinish: () => callBridge<VoiceprintStatus>("voiceprint_enroll_finish"),
  voiceprintDelete: () => callBridge<VoiceprintStatus>("voiceprint_delete"),
  pttStart: (args?: {
    config?: PttHotkeyConfig;
    pttEnabled?: boolean;
    liveToggleConfig?: PttHotkeyConfig;
    liveToggleEnabled?: boolean;
  }) => callBridge<PttPollResult>("ptt_start", args ?? {}),
  pttPoll: () => callBridge<PttPollResult>("ptt_poll"),
  pttCaptureStart: (target: VoiceHotkeyTarget = "ptt") =>
    callBridge<{ ok: boolean }>("ptt_capture_start", { target }),
  pttCaptureCancel: () => callBridge<{ ok: boolean }>("ptt_capture_cancel"),
  sfxPlay: (sound: SfxName) => callBridge<{ ok: boolean }>("sfx_play", { sound }),
  sfxSetEnabled: (enabled: boolean) => callBridge<{ ok: boolean }>("sfx_set_enabled", { enabled }),
  checkHumanTakeover: (thresholdPx = 65) =>
    callBridge<HumanTakeoverResult>("check_human_takeover", { thresholdPx }),
  resetCursorTracking: () => callBridge<{ ok: boolean }>("reset_cursor_tracking"),
  keyboardType: (
    text: string,
    pressEnter = false,
    opts?: { useActiveIme?: boolean; speed?: "fast" | "balanced" | "cinematic" },
  ) =>
    callBridge<{ ok: boolean }>("keyboard_type", {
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
  clipboardWrite: (text: string) => callBridge<{ ok: boolean }>("clipboard_write", { text }),
  fsHomeDir: () => callBridge<{ homeDir: string; haloDir: string }>("fs_home_dir"),
  fsReadText: (path: string, maxBytes = 512 * 1024) =>
    callBridge<FsReadTextResult>("fs_read_text", { path, maxBytes }),
  fsWriteText: (path: string, content: string) =>
    callBridge<{ ok: boolean; path: string }>("fs_write_text", { path, content }),
  skillsDiscover: (extraDirs?: string[]) =>
    callBridge<DiscoveredSkillFile[]>("skills_discover", { extraDirs: extraDirs ?? [] }),
  skillsRead: (skillMdPath: string, relativeFile?: string) =>
    callBridge<ReadSkillContentResult>("skills_read", { skillMdPath, relativeFile }),
  mcpDiscoverExternal: () => callBridge<ImportedMcpSource[]>("mcp_discover_external"),
  mcpStdioListTools: (config: McpStdioConfig) =>
    callBridge<McpListToolsResult>("mcp_stdio_list_tools", config as unknown as Record<string, unknown>),
  mcpStdioCallTool: (
    config: McpStdioConfig,
    toolName: string,
    argumentsObj: Record<string, unknown>,
  ) =>
    callBridge<McpCallToolResult>("mcp_stdio_call_tool", {
      config,
      toolName,
      arguments: argumentsObj,
    }),
  mcpStdioStop: (id: string) => callBridge<{ ok: boolean }>("mcp_stdio_stop", { id }),
  mcpStdioStopAll: () => callBridge<{ ok: boolean }>("mcp_stdio_stop_all"),
};
