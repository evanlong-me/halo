import { settings } from "../../llm/providers";
import { Native, type SfxName } from "../../native";

/**
 * Plays a built-in low-latency UI / tactile sound effect when `soundEffectsEnabled` is on.
 * Completely fire-and-forget so UI interactions stay 100% instant.
 */
export function playSfx(sound: SfxName): void {
  if (!settings().soundEffectsEnabled) return;
  void Native.sfxPlay(sound).catch(() => undefined);
}

/** Synchronizes the unified SFX switch with the native Rust layer (used by simulated mouse clicks). */
export function syncSfxEnabled(enabled?: boolean): void {
  const on = typeof enabled === "boolean" ? enabled : settings().soundEffectsEnabled;
  void Native.sfxSetEnabled(on).catch(() => undefined);
}
