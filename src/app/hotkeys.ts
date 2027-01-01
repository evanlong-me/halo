import { L } from "../i18n";
import type { PttHotkeyConfig } from "../native";

const CG_FLAG_SHIFT = 0x0002_0000;
const CG_FLAG_CTRL = 0x0004_0000;
const CG_FLAG_ALT = 0x0008_0000;
const CG_FLAG_CMD = 0x0010_0000;
const CG_FLAG_FN = 0x0080_0000;

export function formatHotkeySymbol(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const sideMap: Array<[RegExp, string]> = [
    [/^(右侧|右|right)\s*(option|alt|⌥)$/i, L("右 ⌥", "Right ⌥")],
    [/^(左侧|左|left)\s*(option|alt|⌥)$/i, L("左 ⌥", "Left ⌥")],
    [/^(右侧|右|right)\s*(command|cmd|meta|super|⌘)$/i, L("右 ⌘", "Right ⌘")],
    [/^(左侧|左|left)\s*(command|cmd|meta|super|⌘)$/i, L("左 ⌘", "Left ⌘")],
    [/^(右侧|右|right)\s*(shift|⇧)$/i, L("右 ⇧", "Right ⇧")],
    [/^(左侧|左|left)\s*(shift|⇧)$/i, L("左 ⇧", "Left ⇧")],
    [/^(右侧|右|right)\s*(control|ctrl|⌃)$/i, L("右 ⌃", "Right ⌃")],
    [/^(左侧|左|left)\s*(control|ctrl|⌃)$/i, L("左 ⌃", "Left ⌃")],
  ];
  for (const [re, sym] of sideMap) {
    if (re.test(trimmed)) return sym;
  }

  const mapToken = (tok: string): string => {
    const clean = tok.trim();
    const low = clean.toLowerCase();
    if (low === "ctrl" || low === "control" || low === "⌃") return "⌃";
    if (low === "opt" || low === "option" || low === "alt" || low === "⌥") return "⌥";
    if (low === "shift" || low === "⇧") return "⇧";
    if (low === "cmd" || low === "command" || low === "meta" || low === "super" || low === "⌘") {
      return "⌘";
    }
    if (low === "fn" || low === "globe") return "fn";
    if (low === "space" || low === "spacebar") return "Space";
    if (low === "esc" || low === "escape") return "⎋";
    if (low === "return" || low === "enter") return "↵";
    if (low === "tab") return "⇥";
    if (low === "backspace" || low === "delete") return "⌫";
    if (low === "up" || low === "arrowup") return "↑";
    if (low === "down" || low === "arrowdown") return "↓";
    if (low === "left" || low === "arrowleft") return "←";
    if (low === "right" || low === "arrowright") return "→";
    return clean;
  };

  return trimmed
    .split(/\s*\+\s*/)
    .filter(Boolean)
    .map(mapToken)
    .join(" ");
}

export function splitHotkeyTokens(raw: string): string[] {
  const formatted = formatHotkeySymbol(raw);
  if (!formatted) return [];

  const parts = formatted.split(/\s+/).filter(Boolean);
  const tokens: string[] = [];
  for (let i = 0; i < parts.length; i += 1) {
    const cur = parts[i] ?? "";
    const next = parts[i + 1] ?? "";
    if (
      (cur === "右" || cur === "左" || cur === "Right" || cur === "Left") &&
      (next === "⌥" || next === "⌘" || next === "⇧" || next === "⌃")
    ) {
      tokens.push(`${cur} ${next}`);
      i += 1;
    } else {
      tokens.push(cur);
    }
  }
  return tokens;
}

export const DEFAULT_PTT_HOTKEY: PttHotkeyConfig = {
  mode: "single_modifier",
  keyCode: 61, // Right Option
  modifiers: 0,
  label: "右 ⌥",
};

export const DEFAULT_LIVE_TOGGLE_HOTKEY: PttHotkeyConfig = {
  mode: "key_combo",
  keyCode: 49, // Space
  modifiers: CG_FLAG_ALT,
  label: "⌥ Space",
};

export const DEFAULT_WINDOW_TOGGLE_HOTKEY: PttHotkeyConfig = {
  mode: "key_combo",
  keyCode: 49, // Space
  modifiers: CG_FLAG_CTRL,
  label: "⌃ Space",
};

export const DEFAULT_STOP_BACK_HOTKEY: PttHotkeyConfig = {
  mode: "key_combo",
  keyCode: 53, // Esc
  modifiers: 0,
  label: "Esc",
};

const MAC_KEYCODE_TO_SHORTCUT_KEY: Record<number, string> = {
  0: "a",
  1: "s",
  2: "d",
  3: "f",
  4: "h",
  5: "g",
  6: "z",
  7: "x",
  8: "c",
  9: "v",
  11: "b",
  12: "q",
  13: "w",
  14: "e",
  15: "r",
  16: "y",
  17: "t",
  18: "1",
  19: "2",
  20: "3",
  21: "4",
  22: "6",
  23: "5",
  24: "=",
  25: "9",
  26: "7",
  27: "-",
  28: "8",
  29: "0",
  30: "]",
  31: "o",
  32: "u",
  33: "[",
  34: "i",
  35: "p",
  36: "enter",
  37: "l",
  38: "j",
  39: "'",
  40: "k",
  41: ";",
  42: "\\",
  43: ",",
  44: "/",
  45: "n",
  46: "m",
  47: ".",
  48: "tab",
  49: "space",
  50: "`",
  51: "backspace",
  53: "escape",
  96: "f5",
  97: "f6",
  98: "f7",
  99: "f3",
  100: "f8",
  101: "f9",
  103: "f11",
  109: "f10",
  111: "f12",
  118: "f4",
  120: "f2",
  122: "f1",
};

/**
 * Converts a `key_combo` hotkey config into an NSH `GlobalShortcut` / `keymap` string
 * (e.g. `"ctrl+space"`, `"cmd+shift+h"`), or returns `null` if it requires `CGEventTap`
 * (single modifiers, modifier combos, Fn combos, or unmapped key codes).
 */
export function hotkeyConfigToGlobalShortcutString(cfg: PttHotkeyConfig): string | null {
  if (cfg.mode !== "key_combo") return null;
  if ((cfg.modifiers & CG_FLAG_FN) !== 0) return null;
  const key = MAC_KEYCODE_TO_SHORTCUT_KEY[cfg.keyCode];
  if (!key) return null;
  const parts: string[] = [];
  if ((cfg.modifiers & CG_FLAG_CTRL) !== 0) parts.push("ctrl");
  if ((cfg.modifiers & CG_FLAG_ALT) !== 0) parts.push("alt");
  if ((cfg.modifiers & CG_FLAG_SHIFT) !== 0) parts.push("shift");
  if ((cfg.modifiers & CG_FLAG_CMD) !== 0) parts.push("cmd");
  // GlobalShortcut requires at least one modifier (except function keys)
  if (parts.length === 0 && !/^f\d+$/i.test(key)) return null;
  parts.push(key);
  return parts.join("+");
}

export function isSameHotkey(a: PttHotkeyConfig, b: PttHotkeyConfig): boolean {
  return a.mode === b.mode && a.keyCode === b.keyCode && a.modifiers === b.modifiers;
}
