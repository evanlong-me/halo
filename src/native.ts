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

export interface DeviceHardwareIdentity {
  deviceFingerprint: string;
  deviceName: string;
  model: string;
  cpuBrand: string;
  osVersion: string;
  arch: string;
}

export interface RuntimeIntegrityReport {
  ok: boolean;
  isBundled: boolean;
  debuggerAttached: boolean;
  injectionEnvDetected: boolean;
  suspiciousDylibs: string[];
  codeSignatureValid: boolean;
  bundleSha256: string | null;
  reasons: string[];
}

export interface VerifiedLicenseResult {
  valid: boolean;
  reason: string;
  memberId: number | null;
  position: number | null;
  maskedEmail: string | null;
  issuedAt: number | null;
  expiresAt: number | null;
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

export interface CompositeDisplayRect {
  screenIndex: number;
  normX: number;
  normY: number;
  normW: number;
  normH: number;
  logicalOriginX: number;
  logicalOriginY: number;
  logicalWidth: number;
  logicalHeight: number;
}

export interface CompositeDisplayLayout {
  compositeWidth: number;
  compositeHeight: number;
  activeRect: CompositeDisplayRect;
  thumbnails: CompositeDisplayRect[];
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
  screenChanged?: boolean;
  roiChanged?: boolean;
  frameSource?: string;
  frameAgeMs?: number;
  frameHash?: string;
  recordingActive?: boolean;
  excludedWindowCount?: number;
  captureMs?: number;
  activeSystemOverlays?: SystemOverlayInfo[];
  compositeLayout?: CompositeDisplayLayout;
}

export interface AxNode {
  role: string;
  title?: string;
  value?: string;
  enabled?: boolean;
  selected?: boolean;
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
  windowApp?: string;
  windowWasInactive?: boolean;
  activatedBeforeClick?: boolean;
  haloOccluded?: boolean;
  hitRole?: string;
  hitTitle?: string;
  hitValue?: string;
  hitEnabled?: boolean;
  hitSelected?: boolean;
  actionMs?: number;
}

export interface AnnotateScreenResult {
  ok: boolean;
  logicalX: number;
  logicalY: number;
  endX: number;
  endY: number;
  style: string;
  drawnMs: number;
  cancelled: boolean;
}

export interface ScreenSweepSampleEntry {
  index: number;
  tag: string;
  logicalX: number;
  logicalY: number;
  normX: number;
  normY: number;
  cumulativeDx?: number;
  cumulativeDy?: number;
  changed: boolean;
}

export interface ScreenSweepSampleResult {
  ok: boolean;
  mode: string;
  base64: string;
  mimeType: string;
  imageWidth: number;
  imageHeight: number;
  cols: number;
  rows: number;
  samples: ScreenSweepSampleEntry[];
  stoppedEarlyReason?: string;
  elapsedMs: number;
}

export interface KeyboardTypeResult {
  ok: boolean;
  focusedRole?: string;
  focusedEditable?: boolean;
}

export interface HumanTakeoverResult {
  moved: boolean;
  distance: number;
  cursorX: number;
  cursorY: number;
}

export interface StreamMicPollResult {
  active: boolean;
  level: number;
  gateOpen?: boolean;
  bargeIn?: boolean;
  speaking?: boolean;
  ttsInFlight?: boolean;
  bufferedMs?: number;
  chunks: string[];
}

export interface VoicePresetOption {
  id: string;
  label: string;
  note: string;
}

export interface VoiceModelState {
  id: string;
  name: string;
  status: "not_downloaded" | "downloading" | "ready" | "error";
  downloadedBytes: number;
  totalBytes: number;
  progress: number;
  speedBytesPerSec: number;
  sourceLabel: string;
  currentFile: string;
  error: string | null;
}

export type LocalModelId = "asr" | "tts" | "system_one";

export interface VoiceStatusResult {
  asr: VoiceModelState;
  tts: VoiceModelState;
  systemOne?: VoiceModelState;
  recording: boolean;
  speaking: boolean;
  voices: VoicePresetOption[];
}

export interface SystemOneQuestionSpec {
  type: "choice" | "noul";
  prompt: string;
  options: Record<string, string>;
}

export interface SystemOneQuestionAnswer {
  value: string;
  confidence: number;
  probs?: Record<string, number>;
}

export interface SystemOneDecideResult {
  ok: boolean;
  device?: "gpu" | "cpu";
  latencyMs?: number;
  answers?: Record<string, SystemOneQuestionAnswer>;
  error?: string;
}

export interface TranscribeResult {
  ok: boolean;
  text: string;
}

export type VoiceHotkeyTarget = "ptt" | "live_toggle" | "window_toggle" | "stop_back";

export interface PttHotkeyConfig {
  mode: "single_modifier" | "modifier_combo" | "key_combo";
  keyCode: number;
  modifiers: number;
  label: string;
}

export interface PttEvent {
  event:
    | "pressed"
    | "released"
    | "live_toggle"
    | "window_toggle"
    | "stop_back"
    | "captured"
    | "capture_cancelled"
    | "ready";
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

export type WorkspaceWatchDomain = "skills" | "mcp" | "agent";

export type WorkspaceWatchSource =
  | "skills"
  | "mcp_halo"
  | "mcp_external"
  | "agent_memory"
  | "agent_knowledge"
  | "agent_knowledge_external";

export interface WorkspaceWatchStartResult {
  ok: boolean;
  seq: number;
  watchedRoots: string[];
}

export interface WorkspaceWatchEvent {
  stopped: boolean;
  seq: number;
  domains: WorkspaceWatchDomain[];
  sources: WorkspaceWatchSource[];
  paths: string[];
}

export interface BoardServerInfo {
  ok: boolean;
  origin: string;
  baseUrl: string;
}

export interface BoardRegisteredFile {
  ok: boolean;
  id: string;
  origin: string;
  path: string;
  fileName: string;
  ext: string;
  mimeType: string;
  mediaKind: "image" | "video" | "audio" | "pdf" | "markdown" | "code" | "csv" | "html" | "quicklook";
  sizeBytes: number;
  assetUrl: string;
  thumbUrl: string;
  textPreview?: string | null;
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
  cancelActiveExecution: () => callBridge<{ ok: boolean }>("cancel_active_execution"),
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
      requireFreshAfterAction?: boolean;
      freshWaitBudgetMs?: number;
      maxFrameAgeMs?: number;
      composeMultiDisplay?: boolean;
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
      requireFreshAfterAction: opts?.requireFreshAfterAction ?? false,
      freshWaitBudgetMs: opts?.freshWaitBudgetMs,
      maxFrameAgeMs: opts?.maxFrameAgeMs,
      composeMultiDisplay: opts?.composeMultiDisplay ?? false,
    }),
  ensureWindowsShareable: () =>
    callBridge<{ ok: boolean }>("ensure_windows_shareable"),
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
    skipAxProbe?: boolean;
  }) => callBridge<MouseActionResult>("mouse_action", args),
  annotateScreen: (args: {
    x: number;
    y: number;
    width?: number;
    height?: number;
    style?: "auto" | "circle" | "underline" | "box" | "arrow" | "bracket";
    label?: string;
    holdSeconds?: number;
    speed?: "fast" | "balanced" | "cinematic";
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
    style?: "auto" | "circle" | "underline" | "box" | "arrow" | "bracket";
    ime?: string;
    badge?: string;
    mirrorSystemCursor?: boolean;
  }) => callBridge<{ ok: boolean }>("virtual_cursor", args),
  voiceStatus: () => callBridge<VoiceStatusResult>("voice_status"),
  voiceDownload: (model: LocalModelId) =>
    callBridge<VoiceStatusResult>("voice_download", { model }),
  voiceCancelDownload: (model: LocalModelId) =>
    callBridge<VoiceStatusResult>("voice_cancel_download", { model }),
  voiceDeleteModel: (model: LocalModelId) =>
    callBridge<VoiceStatusResult>("voice_delete_model", { model }),
  voicePrewarm: () => callBridge<{ ok: boolean }>("voice_prewarm"),
  systemOneDecide: (
    state: string,
    questions: Record<string, SystemOneQuestionSpec>,
    timeoutMs = 220,
  ) =>
    callBridge<SystemOneDecideResult>("system_one_decide", {
      state,
      questions,
      timeoutMs,
    }),
  voiceTranscribePcm: (base64Pcm: string, sampleRate = 16000) =>
    callBridge<TranscribeResult>("voice_transcribe_pcm", { base64Pcm, sampleRate }),
  voiceTtsEnqueue: (turnGen: number, text: string, voice?: string, instruct?: string) =>
    callBridge<{ ok: boolean; accepted?: boolean }>("voice_tts_enqueue", {
      turnGen,
      text,
      voice,
      instruct,
    }),
  voiceSpeak: (text: string, voice?: string, instruct?: string, allowSystemFallback = false) =>
    callBridge<{ ok: boolean }>("voice_speak", { text, voice, instruct, allowSystemFallback }),
  voiceStopSpeak: () => callBridge<{ ok: boolean }>("voice_stop_speak"),
  voiceStreamStart: (sampleRate = 16000) =>
    callBridge<{ ok: boolean }>("voice_stream_start", { sampleRate }),
  voiceStreamPoll: () => callBridge<StreamMicPollResult>("voice_stream_poll"),
  voiceStreamSetMuted: (muted: boolean) =>
    callBridge<{ ok: boolean }>("voice_stream_set_muted", { muted }),
  voiceStreamSetBargeInEnabled: (enabled: boolean) =>
    callBridge<{ ok: boolean }>("voice_stream_set_barge_in_enabled", { enabled }),
  voiceStreamStop: () => callBridge<{ ok: boolean }>("voice_stream_stop"),
  pttStart: (args?: {
    config?: PttHotkeyConfig;
    pttEnabled?: boolean;
    liveToggleConfig?: PttHotkeyConfig;
    liveToggleEnabled?: boolean;
    windowToggleConfig?: PttHotkeyConfig;
    windowToggleEnabled?: boolean;
    stopBackConfig?: PttHotkeyConfig;
    stopBackEnabled?: boolean;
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
  boardServerInfo: () => callBridge<BoardServerInfo>("board_server_info"),
  boardRegisterFile: (path: string) =>
    callBridge<BoardRegisteredFile>("board_register_file", { path }),
  quicklookPreview: (path: string) =>
    callBridge<{ ok: boolean }>("quicklook_preview", { path }),
  revealPathInFinder: (path: string) =>
    callBridge<{ ok: boolean }>("reveal_path_in_finder", { path }),
  fsHomeDir: () => callBridge<{ homeDir: string; haloDir: string }>("fs_home_dir"),
  fsReadText: (path: string, maxBytes = 512 * 1024) =>
    callBridge<FsReadTextResult>("fs_read_text", { path, maxBytes }),
  fsWriteText: (path: string, content: string) =>
    callBridge<{ ok: boolean; path: string }>("fs_write_text", { path, content }),
  fsAppendJsonl: (path: string, line: string, maxBytes?: number) =>
    callBridge<{ ok: boolean; path: string }>("fs_append_jsonl", { path, line, maxBytes }),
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
  workspaceWatchStart: (opts?: {
    extraSkillDirs?: string[];
    knowledgeExternalDirs?: string[];
  }) =>
    callBridge<WorkspaceWatchStartResult>("workspace_watch_start", {
      extraSkillDirs: opts?.extraSkillDirs ?? [],
      knowledgeExternalDirs: opts?.knowledgeExternalDirs ?? [],
    }),
  workspaceWatchNext: (afterSeq: number) =>
    callBridge<WorkspaceWatchEvent>("workspace_watch_next", { afterSeq }),
  workspaceWatchStop: () => callBridge<{ ok: boolean }>("workspace_watch_stop"),
  securityDeviceIdentity: () =>
    callBridge<DeviceHardwareIdentity>("security_device_identity"),
  securityRuntimeIntegrity: () =>
    callBridge<RuntimeIntegrityReport>("security_runtime_integrity"),
  securityVerifyLicense: (canonical: string, signature: string) =>
    callBridge<VerifiedLicenseResult>("security_verify_license", { canonical, signature }),
  securityKeychainGet: (account: string) =>
    callBridge<{ value: string | null }>("security_keychain_get", { account }),
  securityKeychainSet: (account: string, value: string) =>
    callBridge<{ ok: boolean }>("security_keychain_set", { account, value }),
  securityKeychainDelete: (account: string) =>
    callBridge<{ ok: boolean }>("security_keychain_delete", { account }),
};
