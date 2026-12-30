import type { ChatMessage, ImageAttachment } from "../../llm/protocol";
import { getControlProvider, isVisionModel, settings } from "../../llm/providers";
import { Native, type CompositeDisplayLayout, type ProtectedWindowInfo, type ScreenCaptureResult } from "../../native";
import { formatLiveVideoStreamTelemetry } from "../live/visual-sync-rules";
import { logEvent } from "../system/logger";
import { getAppAwareMemoryHintForApp } from "./conversation-store";
import { resolveTargetCoords } from "../cursor/coords";
import { controlInputGuard, runtimeState, type CaptureMeta } from "./state";

export function formatCompositeLayoutSummary(layout: CompositeDisplayLayout | null | undefined): string {
  if (!layout || !layout.activeRect) return "";
  const a = layout.activeRect;
  const thumbs = (layout.thumbnails ?? [])
    .map(
      (t) =>
        `Screen ${t.screenIndex} thumbnail [x:${Math.round(t.normX)}..${Math.round(t.normX + t.normW)}, y:${Math.round(t.normY)}..${Math.round(t.normY + t.normH)}]`,
    )
    .join(", ");
  return `Multi-display single frame: active Screen ${a.screenIndex} at top-left [x:0..${Math.round(a.normW)}, y:0..${Math.round(a.normH)}] (red border)${thumbs ? `; ${thumbs}` : ""}. Use coordinate_space='normalized' (0..1000) directly on this image; clicking/moving into a thumbnail switches to that display.`;
}


export async function captureObservationMessage(promptPrefix: string): Promise<ChatMessage> {
  const { preset, creds } = getControlProvider();
  let turnContext = promptPrefix;
  const images: ImageAttachment[] = [];

  if (creds.visionEnabled) {
    const capStartedAt = Date.now();
    try {
      const cap = await Native.captureScreen(1920, true, {
        useStreamCache: true,
        quality: 0.84,
        maxFrameAgeMs: 600,
        aspectAlign: preset.protocol === "anthropic",
      });
      logEvent({
        level: "debug",
        module: "screen",
        event: "screen.capture",
        ok: true,
        durationMs: cap.captureMs ?? Date.now() - capStartedAt,
        msg: `Captured ${cap.frontmostApp || "Desktop"} (${cap.imageWidth}x${cap.imageHeight})`,
        data: {
          frameSource: cap.frameSource || "scstream_live",
          imageSize: `${cap.imageWidth}x${cap.imageHeight}`,
          frontmostApp: cap.frontmostApp || "Desktop",
          screenCount: Math.max(1, Array.isArray(cap.screens) ? cap.screens.length : 1),
          ...(cap.frameHash ? { frameHash: cap.frameHash } : {}),
        },
      });
      runtimeState.lastCaptureMeta = {
        imageWidth: cap.imageWidth,
        imageHeight: cap.imageHeight,
        logicalOriginX: cap.logicalOriginX ?? 0,
        logicalOriginY: cap.logicalOriginY ?? 0,
        logicalWidth: cap.logicalWidth,
        logicalHeight: cap.logicalHeight,
      };
      runtimeState.lastCaptureScreens = Array.isArray(cap.screens) ? cap.screens : [];
      runtimeState.lastCompositeLayout = null;
      if (cap.frontmostApp) runtimeState.lastFrontmostApp = cap.frontmostApp;
      if (Number.isFinite(cap.cursorX) && Number.isFinite(cap.cursorY)) {
        runtimeState.lastCursorPos = { x: cap.cursorX, y: cap.cursorY };
      }
      if (runtimeState.lastCaptureScreens.length > 0) {
        for (const sc of runtimeState.lastCaptureScreens) {
          images.push({ base64: sc.base64, mimeType: sc.mimeType, label: sc.label });
        }
      } else {
        images.push({ base64: cap.base64, mimeType: cap.mimeType });
      }
      const totalDisplays = Math.max(1, runtimeState.lastCaptureScreens.length);
      const multiNote =
        totalDisplays > 1
          ? `, ${totalDisplays} displays captured in full (screen 1 has cursor)`
          : "";
      turnContext += `\nFrontmost app: ${cap.frontmostApp || "Desktop"} (${cap.frontmostWindow || "no title"}), screen ${cap.imageWidth}x${cap.imageHeight} (logical ${Math.round(cap.logicalWidth)}x${Math.round(cap.logicalHeight)})${multiNote}. Pass coordinate_space='normalized' (0..1000).`;
      const runtimeBlock = controlInputGuard.formatTemporalContext({
        frontmostApp: cap.frontmostApp || runtimeState.lastFrontmostApp,
        frontmostWindow: cap.frontmostWindow,
        cursorX: cap.cursorX,
        cursorY: cap.cursorY,
        frameAgeMs: cap.frameAgeMs,
        frameSource: cap.frameSource,
        appMemoryHint: getAppAwareMemoryHintForApp(cap.frontmostApp || runtimeState.lastFrontmostApp),
      });
      if (runtimeBlock) {
        turnContext += `\n${runtimeBlock}`;
      }
      const protectedNotice = formatProtectedWindowsNotice(cap.protectedWindows);
      if (protectedNotice) {
        turnContext += `\n${protectedNotice}`;
      }
    } catch (capErr) {
      logEvent({
        level: "warn",
        module: "screen",
        event: "screen.capture_fallback",
        ok: false,
        durationMs: Date.now() - capStartedAt,
        msg: "Screen capture failed",
        error: capErr,
      });
    }
  }

  return {
    role: "user",
    text: turnContext,
    images: images.length > 0 ? images : undefined,
  };
}


const EXPLICIT_SCREEN_QUERY_RE =
  /(?:屏幕|画面|界面|页面|窗口|按钮|图标|光标|上面|下面|左边|右边|右上角|左上角|右下角|左下角|这里|那里|这个|那个|帮我看|看一眼|看看现在|当前|报错|日志|代码|表格|图里|点哪|怎么点|在哪|screen|window|page|button|icon|look at|what'?s on|click|where is)/i;

/** Returns true when the user utterance explicitly references or inspects the current screen. */
export function isExplicitScreenQuery(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  return EXPLICIT_SCREEN_QUERY_RE.test(clean);
}

/**
 * Decides whether a live screen frame can safely be deduplicated (skipping duplicate visual tokens)
 * during back-to-back casual speech on a completely static screen, while guaranteeing fresh images
 * whenever pixels changed, the frontmost app changed, or the user explicitly inspects the screen.
 */
export function shouldDedupeLiveScreenFrame(opts: {
  prevFrameHash: string | null;
  prevFrontmostApp: string;
  nextFrameHash?: string;
  nextFrontmostApp: string;
  forceIncludeImage: boolean;
  historyHasImage: boolean;
}): boolean {
  if (opts.forceIncludeImage || !opts.historyHasImage) return false;
  if (!opts.prevFrameHash || !opts.nextFrameHash) return false;
  if (opts.prevFrameHash !== opts.nextFrameHash) return false;
  if (
    opts.prevFrontmostApp &&
    opts.nextFrontmostApp &&
    opts.prevFrontmostApp !== opts.nextFrontmostApp
  ) {
    return false;
  }
  return true;
}

/**
 * Marks or appends the interrupted assistant reply in conversation history so the LLM knows
 * exactly where the user cut in and NEVER continues reciting the unspoken remainder of an old reply.
 */

export function formatProtectedWindowsNotice(
  protectedWindows?: ProtectedWindowInfo[] | null,
): string {
  if (!Array.isArray(protectedWindows) || protectedWindows.length === 0) {
    return "";
  }
  const items = protectedWindows.map((w) => {
    const app = (w.appName || w.bundleId || "App").trim();
    const titlePart = w.windowTitle && w.windowTitle !== app ? ` ("${w.windowTitle}")` : "";
    const screenPart = w.screenIndex > 1 ? ` on screen ${w.screenIndex}` : "";
    return `${app}${titlePart} at normalized box (${w.normX1},${w.normY1})-(${w.normX2},${w.normY2})${screenPart}`;
  });
  const hasWeChat = protectedWindows.some(
    (w) =>
      w.bundleId.toLowerCase().includes("wechat") ||
      w.appName.includes("微信") ||
      w.appName.toLowerCase().includes("wechat"),
  );
  const wechatTip = hasWeChat
    ? " For WeChat Mac 4.x, tell the user that WeChat's main window enables macOS NSWindowSharingNone privacy hiding, and suggest double-clicking the specific chat to pop it out into a standalone window (which macOS can share cleanly)."
    : " Tell the user that the app enabled macOS NSWindowSharingNone privacy hiding so macOS blocks screen sharing from seeing its window.";
  return `[SCREEN-CAPTURE PROTECTED WINDOW: ${items.join("; ")} — physically ON SCREEN, but hidden from macOS ScreenCaptureKit via NSWindowSharingNone. Pixels visible inside that rectangle belong to windows BEHIND it; DO NOT click them thinking they belong to the protected app!${wechatTip}]`;
}


export interface LiveSharedScreenFrame {
  images: ImageAttachment[];
  metaLine: string;
  unchanged: boolean;
  screenChanged: boolean;
  roiChanged: boolean;
  frameSource: string;
  frameAgeMs?: number;
  captureMs?: number;
  frameHash?: string;
  streamSeq?: number;
  motionActive?: boolean;
  quietMs?: number;
  lastChangeRatio?: number;
  frontmostApp: string;
  frontmostWindow: string;
}

export async function grabLiveSharedScreenFrame(opts?: {
  requireFreshAfterAction?: boolean;
  freshWaitBudgetMs?: number;
  maxFrameAgeMs?: number;
  /** Retained for call-site compatibility; full crisp 1920px / 0.84 clarity is ALWAYS preserved. */
  liveVoiceFast?: boolean;
}): Promise<LiveSharedScreenFrame | null> {
  const { preset, creds } = getControlProvider();
  if (!creds.visionEnabled) return null;
  // Always keep full sharpest visible resolution across Execution Mode and Voice Mode.
  const maxWidth = 1920;
  const quality = 0.84;
  const maxFrameAgeMs = opts?.requireFreshAfterAction
    ? undefined
    : (opts?.maxFrameAgeMs ?? 400);
  const capStartedAt = Date.now();
  try {
    const cap = await Native.captureScreen(maxWidth, true, {
      useStreamCache: true,
      quality,
      aspectAlign: preset.protocol === "anthropic",
      requireFreshAfterAction: opts?.requireFreshAfterAction ?? false,
      freshWaitBudgetMs: opts?.freshWaitBudgetMs,
      maxFrameAgeMs,
    });
    if (!cap.base64 && (!Array.isArray(cap.screens) || cap.screens.length === 0)) {
      logEvent({
        level: "warn",
        module: "screen",
        event: "screen.frame_empty",
        ok: false,
        durationMs: Date.now() - capStartedAt,
        msg: "Live shared screen frame returned empty",
      });
      return null;
    }
    runtimeState.lastCaptureMeta = {
      imageWidth: cap.imageWidth,
      imageHeight: cap.imageHeight,
      logicalOriginX: cap.logicalOriginX ?? 0,
      logicalOriginY: cap.logicalOriginY ?? 0,
      logicalWidth: cap.logicalWidth,
      logicalHeight: cap.logicalHeight,
    };
    runtimeState.lastCaptureScreens = Array.isArray(cap.screens) ? cap.screens : [];
    runtimeState.lastCompositeLayout = null;
    if (cap.frontmostApp) runtimeState.lastFrontmostApp = cap.frontmostApp;
    if (Number.isFinite(cap.cursorX) && Number.isFinite(cap.cursorY)) {
      runtimeState.lastCursorPos = { x: cap.cursorX, y: cap.cursorY };
    }
    const images: ImageAttachment[] =
      runtimeState.lastCaptureScreens.length > 0
        ? runtimeState.lastCaptureScreens.map((sc) => ({
            base64: sc.base64,
            mimeType: sc.mimeType,
            label: sc.label,
          }))
        : [{ base64: cap.base64, mimeType: cap.mimeType }];
    const screenChanged = cap.screenChanged !== undefined ? Boolean(cap.screenChanged) : true;
    const roiChanged = Boolean(cap.roiChanged);
    const frameSource = cap.frameSource || "scstream_live";
    const statusTag = typeof cap.frameAgeMs === "number"
      ? ` [source=${frameSource}, age=${cap.frameAgeMs}ms]`
      : ` [source=${frameSource}]`;
    const streamTelemetryTag = formatLiveVideoStreamTelemetry({
      motionActive: cap.motionActive,
      quietMs: cap.quietMs,
      lastChangeRatio: cap.lastChangeRatio,
    });
    let metaLine = `Live real-time screen (${cap.frontmostApp || "Desktop"}${cap.frontmostWindow ? ` · ${cap.frontmostWindow}` : ""}), frame ${cap.imageWidth}x${cap.imageHeight}${statusTag}${streamTelemetryTag ? ` ${streamTelemetryTag}` : ""}. Pass coordinate_space='normalized' (0..1000).`;
    const appHint = getAppAwareMemoryHintForApp(cap.frontmostApp || runtimeState.lastFrontmostApp);
    if (appHint) {
      metaLine += `\n${appHint}`;
    }
    const protectedNotice = formatProtectedWindowsNotice(cap.protectedWindows);
    if (protectedNotice) {
      metaLine += `\n${protectedNotice}`;
    }
    logEvent({
      level: "debug",
      module: "screen",
      event: opts?.requireFreshAfterAction ? "screen.post_action_frame" : "screen.live_frame",
      ok: true,
      durationMs: cap.captureMs ?? Date.now() - capStartedAt,
      msg: `${frameSource} ${cap.frontmostApp || "Desktop"} (${cap.imageWidth}x${cap.imageHeight})`,
      data: {
        frameSource,
        ...(typeof cap.frameAgeMs === "number" ? { frameAgeMs: cap.frameAgeMs } : {}),
        ...(typeof cap.captureMs === "number" ? { captureMs: cap.captureMs } : {}),
        imageSize: `${cap.imageWidth}x${cap.imageHeight}`,
        frontmostApp: cap.frontmostApp || "Desktop",
        ...(cap.frameHash ? { frameHash: cap.frameHash } : {}),
        screenChanged,
        roiChanged,
      },
    });
    return {
      images,
      metaLine,
      unchanged: false,
      screenChanged,
      roiChanged,
      frameSource,
      frameAgeMs: cap.frameAgeMs,
      captureMs: cap.captureMs,
      frameHash: cap.frameHash,
      streamSeq: cap.streamSeq,
      motionActive: cap.motionActive,
      quietMs: cap.quietMs,
      lastChangeRatio: cap.lastChangeRatio,
      frontmostApp: cap.frontmostApp || "",
      frontmostWindow: cap.frontmostWindow || "",
    };
  } catch (err) {
    logEvent({
      level: "warn",
      module: "screen",
      event: "screen.live_frame_error",
      ok: false,
      durationMs: Date.now() - capStartedAt,
      msg: "Failed to grab live shared screen frame",
      error: err,
    });
    return null;
  }
}

export async function captureLiveSharedScreenMessage(
  promptPrefix: string,
  opts?: {
    maxFrameAgeMs?: number;
    liveVoiceFast?: boolean;
    prevFrameHash?: string | null;
    prevFrontmostApp?: string;
    forceIncludeImage?: boolean;
    historyHasImage?: boolean;
  },
): Promise<{
  msg: ChatMessage;
  frameHash?: string;
  streamSeq?: number;
  frontmostApp?: string;
  includedImage: boolean;
}> {
  const frame = await grabLiveSharedScreenFrame({
    maxFrameAgeMs: opts?.maxFrameAgeMs ?? 300,
    liveVoiceFast: opts?.liveVoiceFast ?? true,
  });
  if (frame) {
    const canDedupe = shouldDedupeLiveScreenFrame({
      prevFrameHash: opts?.prevFrameHash ?? null,
      prevFrontmostApp: opts?.prevFrontmostApp ?? "",
      nextFrameHash: frame.frameHash,
      nextFrontmostApp: frame.frontmostApp,
      forceIncludeImage: opts?.forceIncludeImage ?? true,
      historyHasImage: opts?.historyHasImage ?? false,
    });
    const text = canDedupe
      ? `${promptPrefix}\n${frame.metaLine} [screen unchanged; reusing prior live frame]`
      : `${promptPrefix}\n${frame.metaLine}`;
    return {
      msg: {
        role: "user",
        text,
        ...(canDedupe ? {} : { images: frame.images }),
      },
      frameHash: frame.frameHash,
      streamSeq: frame.streamSeq,
      frontmostApp: frame.frontmostApp,
      includedImage: !canDedupe && frame.images.length > 0,
    };
  }
  const fallback = await captureObservationMessage(promptPrefix);
  return {
    msg: fallback,
    includedImage: Boolean(
      fallback.role !== "assistant" && Array.isArray(fallback.images) && fallback.images.length > 0,
    ),
  };
}

/**
 * Starts a Unified Local Full-Duplex Realtime Voice & Desktop Control Session:
 *   - Local Qwen3-ASR 0.6B + Rust AEC3/Earshot VAD -> unified main brain (`getControlProvider()`)
 *   - Persistent SCStream live screen sharing (zero manual screenshots!)
 *   - Streaming SSE text -> Action-Synced LocalSpeechPipeline -> warm MLX Qwen3-TTS 1.7B
 *   - Direct high-speed desktop/MCP/Skill execution synchronized with 120Hz virtual cursor copy
 */
