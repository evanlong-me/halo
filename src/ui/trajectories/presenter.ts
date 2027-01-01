import { activityIcon, clockIcon, copyIcon, cpuIcon, eyeIcon, keyboardIcon, layersIcon, linkIcon, mousePointerIcon, refreshIcon, scrollIcon, sparkIcon, trashIcon, typeTextIcon, volumeIcon, zapIcon } from "../icons";
import type { ImageAsset } from "nsh";
import { L } from "../../i18n";
import { formatDurationMs, formatTokenCount, getCloudSessionTokenUsage, type AgentSession, type RecordedStep, type SessionTokenUsage } from "../../agent/memory/sessions";
import { formatHotkeySymbol } from "../../llm/providers";
import { THEME, theme } from "../theme";
import { parsePointTag, parseVoiceToneTag } from "../../agent/voice";

export function stepKindLabel(kind: RecordedStep["kind"]): string {
  switch (kind) {
    case "click":
      return L("点击", "Click");
    case "move":
      return L("移动", "Move");
    case "drag":
      return L("拖拽", "Drag");
    case "scroll":
      return L("滚动", "Scroll");
    case "type":
      return L("输入", "Type");
    case "hotkey":
      return L("快捷键", "Hotkey");
    case "open":
      return L("打开", "Open");
    case "annotate":
      return L("标注", "Annotate");
    case "clipboard":
      return L("剪贴板", "Clipboard");
    case "wait":
    default:
      return L("等待", "Wait");
  }
}

export const HOME_TRAJECTORY_LIMIT = 3;

export function sessionModeLabel(session: AgentSession): string {
  if (session.mode === "realtime") return L("实时协作", "Live Session");
  if (session.stepCount > 0) return L("桌面流程", "Workflow");
  return L("深度执行", "Deep Task");
}

export function formatTokenBadge(usage: SessionTokenUsage): string {
  return `${usage.estimated ? "~" : ""}${formatTokenCount(usage.totalTokens)} tok`;
}

export interface TokenBreakdown {
  totalTokens: number;
  inputTokens: number;
  uncachedInputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  cacheHitPercent: number;
  uncachedRatio: number;
  cachedRatio: number;
  outputRatio: number;
}

export function computeTokenBreakdown(usage: SessionTokenUsage): TokenBreakdown {
  const inputTokens = Math.max(0, Math.round(usage.inputTokens || 0));
  const outputTokens = Math.max(0, Math.round(usage.outputTokens || 0));
  const cachedTokens = Math.min(inputTokens, Math.max(0, Math.round(usage.cachedTokens || 0)));
  const uncachedInputTokens = Math.max(0, inputTokens - cachedTokens);
  const totalTokens = Math.max(Math.round(usage.totalTokens || 0), inputTokens + outputTokens);
  const denom = Math.max(1, uncachedInputTokens + cachedTokens + outputTokens);
  const cacheHitPercent =
    inputTokens > 0 && cachedTokens > 0
      ? Math.max(1, Math.min(100, Math.round((cachedTokens / inputTokens) * 100)))
      : 0;
  return {
    totalTokens,
    inputTokens,
    uncachedInputTokens,
    cachedTokens,
    outputTokens,
    cacheHitPercent,
    uncachedRatio: uncachedInputTokens / denom,
    cachedRatio: cachedTokens / denom,
    outputRatio: outputTokens / denom,
  };
}

export interface PresentedStep {
  kind: RecordedStep["kind"];
  primaryText: string;
  keycaps: string;
  isValueText: boolean;
  qualifier: string;
  appBadge: string;
}

export function summarizeStepKindChips(steps: RecordedStep[]): Array<{ label: string; count: number }> {
  if (steps.length === 0) return [];
  const counts = new Map<string, number>();
  for (const s of steps) {
    const lbl = stepKindLabel(s.kind);
    counts.set(lbl, (counts.get(lbl) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([label, count]) => ({ label, count }));
}

export function extractSessionApps(steps: RecordedStep[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of steps) {
    const app = (s.app ?? "").trim();
    if (!app) continue;
    const key = app.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(app);
  }
  return out;
}

export function stepActionIcon(step: RecordedStep): ImageAsset {
  if (step.tool === "open_app") return zapIcon;
  switch (step.kind) {
    case "hotkey":
      return keyboardIcon;
    case "type":
      return typeTextIcon;
    case "open":
      return linkIcon;
    case "scroll":
      return scrollIcon;
    case "annotate":
      return eyeIcon;
    case "clipboard":
      return copyIcon;
    case "wait":
      return clockIcon;
    case "click":
    case "move":
    case "drag":
    default:
      return mousePointerIcon;
  }
}

export function stepAccentColor(kind: RecordedStep["kind"]): string {
  const t = theme();
  switch (kind) {
    case "hotkey":
      return t.iconViolet;
    case "open":
      return t.amber;
    case "annotate":
      return t.emerald;
    case "click":
    case "drag":
    case "move":
      return t.textPrimary;
    default:
      return t.textSecondary;
  }
}

export function presentTrajectoryStep(step: RecordedStep): PresentedStep {
  const args = step.args ?? {};
  const rawApp = (step.app ?? "").trim();
  const rawLabel = (step.label ?? "").trim();

  if (step.tool === "keyboard_hotkey" || step.kind === "hotkey") {
    const rawKeys =
      Array.isArray(args.keys) && args.keys.length > 0
        ? args.keys.map((k) => String(k).toUpperCase()).join(" + ")
        : rawLabel.replace(/^快捷键\s*/i, "").trim();
    const formatted = formatHotkeySymbol(rawKeys);
    if (formatted) {
      return {
        kind: "hotkey",
        primaryText: "",
        keycaps: formatted,
        isValueText: false,
        qualifier: "",
        appBadge: rawApp,
      };
    }
    return {
      kind: "hotkey",
      primaryText: rawLabel || L("快捷键", "Shortcut"),
      keycaps: "",
      isValueText: false,
      qualifier: "",
      appBadge: rawApp,
    };
  }

  if (step.tool === "keyboard_type" || step.kind === "type") {
    const typed = typeof args.text === "string" ? args.text : "";
    const cleanTyped =
      typed.length > 0
        ? typed.length > 72
          ? `${typed.slice(0, 72)}…`
          : typed
        : rawLabel.replace(/^输入\s*/i, "").replace(/^["“]|["”]$/g, "").trim() || rawLabel;
    return {
      kind: "type",
      primaryText: cleanTyped,
      keycaps: args.press_enter ? "↵" : "",
      isValueText: true,
      qualifier: "",
      appBadge: rawApp,
    };
  }

  if (step.tool === "open_url") {
    const url = typeof args.url === "string" ? args.url.trim() : "";
    return {
      kind: "open",
      primaryText: url || rawLabel.replace(/^打开链接\s*/i, "").trim() || rawLabel,
      keycaps: "",
      isValueText: true,
      qualifier: "",
      appBadge: rawApp,
    };
  }

  if (step.tool === "open_app") {
    const name =
      typeof args.name === "string" && args.name.trim()
        ? args.name.trim()
        : rawLabel.replace(/^打开应用\s*/i, "").trim();
    const redundantApp =
      rawApp.toLowerCase() === name.toLowerCase() ||
      (name.length > 0 && rawLabel.toLowerCase().includes(rawApp.toLowerCase()));
    return {
      kind: "open",
      primaryText: name
        ? L(`打开 ${name}`, `Open ${name}`)
        : rawLabel || L("打开应用", "Open app"),
      keycaps: "",
      isValueText: false,
      qualifier: "",
      appBadge: redundantApp ? "" : rawApp,
    };
  }

  if (step.tool === "mouse_click" || step.kind === "click") {
    const mods = Array.isArray(args.modifiers)
      ? args.modifiers.map((m) => String(m).trim()).filter(Boolean)
      : [];
    const button = typeof args.button === "string" ? args.button : "left";
    const clicks = typeof args.clicks === "number" ? args.clicks : 1;
    let qualifier = "";
    if (button === "right" && !rawLabel.includes("右键") && !/right[- ]?click/i.test(rawLabel)) {
      qualifier = L("右键", "Right-click");
    } else if (button === "middle" && !rawLabel.includes("中键") && !/middle[- ]?click/i.test(rawLabel)) {
      qualifier = L("中键", "Middle-click");
    } else if (clicks === 2 && !rawLabel.includes("双击") && !/double[- ]?click/i.test(rawLabel)) {
      qualifier = L("双击", "Double-click");
    } else if (clicks >= 3 && !rawLabel.includes("三击") && !/triple[- ]?click/i.test(rawLabel)) {
      qualifier = L("三击", "Triple-click");
    }
    return {
      kind: "click",
      primaryText: rawLabel || L("点击", "Click"),
      keycaps: mods.length > 0 ? formatHotkeySymbol(mods.join(" + ")) : "",
      isValueText: false,
      qualifier,
      appBadge: rawApp,
    };
  }

  if (step.tool === "clipboard_write" || step.kind === "clipboard") {
    const text = typeof args.text === "string" ? args.text.trim() : "";
    return {
      kind: "clipboard",
      primaryText: text
        ? text.length > 64
          ? `${text.slice(0, 64)}…`
          : text
        : rawLabel || L("写入剪贴板", "Copy to clipboard"),
      keycaps: "",
      isValueText: Boolean(text),
      qualifier: "",
      appBadge: rawApp,
    };
  }

  if (step.tool === "annotate_screen" || step.kind === "annotate") {
    const target = typeof args.label === "string" ? args.label.trim() : "";
    return {
      kind: "annotate",
      primaryText: target
        ? L(`标注「${target}」`, `Annotate "${target}"`)
        : rawLabel || L("屏幕标注", "Screen annotation"),
      keycaps: "",
      isValueText: false,
      qualifier: "",
      appBadge: rawApp,
    };
  }

  if (step.tool === "wait" || step.kind === "wait") {
    const rawMs =
      typeof args.ms === "number"
        ? args.ms
        : typeof args.seconds === "number"
          ? args.seconds * 1000
          : 0;
    return {
      kind: "wait",
      primaryText:
        rawMs > 0
          ? L(`等待 ${formatDurationMs(rawMs)}`, `Wait ${formatDurationMs(rawMs)}`)
          : rawLabel || L("等待", "Wait"),
      keycaps: "",
      isValueText: false,
      qualifier: "",
      appBadge: "",
    };
  }

  return {
    kind: step.kind,
    primaryText: rawLabel || stepKindLabel(step.kind),
    keycaps: "",
    isValueText: false,
    qualifier: "",
    appBadge: rawApp,
  };
}
