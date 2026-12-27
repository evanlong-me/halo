"use client";

import type {
  HaloCursorClickAssistDetail,
  HaloCursorCueDetail,
  HaloCursorFrameDetail,
} from "./types";

export function dispatchHaloCursorCue(detail: HaloCursorCueDetail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("halo-cursor-cue", { detail }));
}

export function dispatchHaloClickAssist(detail: HaloCursorClickAssistDetail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("halo-cursor-click-assist", { detail }));
}

export function dispatchHaloCancelAssist(token: string) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("halo-cursor-cancel-assist", { detail: { token } }));
}

export function dispatchHaloFocusFrame(detail: HaloCursorFrameDetail) {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("halo-cursor-focus-frame", { detail }));
}
