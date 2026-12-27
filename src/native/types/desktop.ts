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

export interface ProtectedWindowInfo {
  appName: string;
  bundleId: string;
  windowTitle: string;
  pid: number;
  screenIndex: number;
  logicalX: number;
  logicalY: number;
  logicalWidth: number;
  logicalHeight: number;
  normX1: number;
  normY1: number;
  normX2: number;
  normY2: number;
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
  streamSeq?: number;
  motionActive?: boolean;
  quietMs?: number;
  lastChangeRatio?: number;
  recordingActive?: boolean;
  excludedWindowCount?: number;
  captureMs?: number;
  protectedWindows?: ProtectedWindowInfo[];
  compositeLayout?: CompositeDisplayLayout;
}

export interface ScreenStreamPulse {
  running: boolean;
  seq: number;
  baselineSeq: number;
  frameAgeMs: number;
  quietMs: number;
  motionActive: boolean;
  lastChangeRatio: number;
  driftRatio: number;
  frontmostApp: string;
  frontmostPid: number;
  frontmostChangedSinceBaseline: boolean;
  sceneShifted: boolean;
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
  physicalEventVerified?: boolean;
  physicalMoveEvents?: number;
  physicalDragOrClick?: boolean;
}
