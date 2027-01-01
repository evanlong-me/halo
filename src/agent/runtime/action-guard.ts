import { L } from "../../i18n";
import { clearCursorActivity, CURSOR_PRIORITY, setCursorActivity } from "../cursor/status";
import { isMcpToolName } from "../tools/mcp";
import { playSfx } from "../voice/sfx";
import { agentStatusText, HUMAN_TAKEOVER_CONFIRM_POLLS, HUMAN_TAKEOVER_INSTANT_SWEEP_PX, nextId, pendingActionGuard, runtimeState } from "./state";

const HIGH_RISK_SHELL_RE =
  /(^|[;&|]\s*)(sudo\b|rm\s+-[^\s]*r|rm\s+-[^\s]*f|chmod\s+-R|chown\s+-R|mkfs\b|dd\s+if=|diskutil\s+erase|killall\b|shutdown\b|reboot\b|launchctl\s+(unload|remove|bootout)|defaults\s+delete|git\s+push\s+[^\n]*(--force|-f)\b|git\s+reset\s+--hard)/i;

const HIGH_RISK_MCP_TOOL_RE =
  /(^|_)(delete|remove|destroy|drop|purge|send|publish|post|pay|transfer|charge|purchase|order|submit)(_|$)/i;

/**
 * Classifies whether a tool call touches destructive system operations or external send/write
 * actions that require explicit one-click user confirmation before execution.
 */
export function assessToolRisk(
  toolName: string,
  args: Record<string, unknown>,
): { requiresConfirmation: boolean; title: string; detail: string } {
  if (toolName === "run_shell") {
    const command = String(args.command ?? "").trim();
    if (command && HIGH_RISK_SHELL_RE.test(command)) {
      return {
        requiresConfirmation: true,
        title: L("高风险终端命令，确认执行？", "Confirm high-risk shell command?"),
        detail: command.slice(0, 120),
      };
    }
  }
  if (isMcpToolName(toolName)) {
    const parts = toolName.split("__");
    const rawTool = parts[parts.length - 1] ?? toolName;
    if (HIGH_RISK_MCP_TOOL_RE.test(rawTool)) {
      return {
        requiresConfirmation: true,
        title: L(
          `外部扩展敏感操作 (${rawTool})，确认执行？`,
          `Confirm sensitive MCP action (${rawTool})?`,
        ),
        detail: JSON.stringify(args).slice(0, 120),
      };
    }
  }
  return { requiresConfirmation: false, title: "", detail: "" };
}

export function resolveActionGuard(approved: boolean): void {
  const resolver = runtimeState.actionGuardResolver;
  runtimeState.actionGuardResolver = null;
  pendingActionGuard.set(null);
  clearCursorActivity("action_guard");
  resolver?.(approved);
}

export async function requestActionConfirmation(
  toolName: string,
  title: string,
  detail: string,
  signalRef?: AbortSignal,
): Promise<boolean> {
  if (signalRef?.aborted) return false;
  const id = nextId("guard");
  pendingActionGuard.set({ id, toolName, title, detail });
  agentStatusText.set(L("等待确认关键操作…", "Waiting for action confirmation…"));
  setCursorActivity({
    id: "action_guard",
    label: L("等待确认…", "Awaiting confirmation…"),
    mode: "spinner",
    priority: CURSOR_PRIORITY.ACTION_GUARD,
    isWork: true,
  });
  playSfx("confirm");

  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      if (runtimeState.actionGuardResolver) {
        runtimeState.actionGuardResolver = null;
        pendingActionGuard.set(null);
      }
      clearCursorActivity("action_guard");
      resolve(false);
    };
    signalRef?.addEventListener("abort", onAbort, { once: true });
    runtimeState.actionGuardResolver = (approved) => {
      signalRef?.removeEventListener("abort", onAbort);
      clearCursorActivity("action_guard");
      resolve(approved);
    };
  });
}


export function shouldConfirmHumanTakeover(
  sample: {
    moved?: boolean;
    distance?: number;
    physicalEventVerified?: boolean;
    physicalMoveEvents?: number;
    physicalDragOrClick?: boolean;
  } | null,
  prevStreak: number,
): { confirm: boolean; nextStreak: number; reason?: "drag_or_click" | "large_sweep" | "sustained_move" } {
  if (!sample?.moved) {
    return { confirm: false, nextStreak: 0 };
  }
  const dist = typeof sample.distance === "number" ? sample.distance : 0;
  const moveEvents = typeof sample.physicalMoveEvents === "number" ? sample.physicalMoveEvents : 0;
  if (sample.physicalDragOrClick) {
    return { confirm: true, nextStreak: HUMAN_TAKEOVER_CONFIRM_POLLS, reason: "drag_or_click" };
  }
  if (
    dist >= HUMAN_TAKEOVER_INSTANT_SWEEP_PX &&
    (sample.physicalEventVerified !== true || moveEvents >= 6)
  ) {
    return { confirm: true, nextStreak: HUMAN_TAKEOVER_CONFIRM_POLLS, reason: "large_sweep" };
  }
  const nextStreak = prevStreak + 1;
  if (nextStreak >= HUMAN_TAKEOVER_CONFIRM_POLLS) {
    return { confirm: true, nextStreak, reason: "sustained_move" };
  }
  return { confirm: false, nextStreak };
}

const FORBIDDEN_GUI_SHELL_RE =
  /\b(osascript|cliclick|xdotool|ydotool|automator|CGEventCreateMouseEvent|CGWarpMouseCursorPosition)\b|System Events/i;

/**
 * Blocks shell commands that attempt to script GUI mouse/window/box/drag/resize/zoom actions
 * instead of using Halo's genuine simulated mouse & keyboard tools.
 */
export function isForbiddenGuiShellCommand(command: string): boolean {
  return FORBIDDEN_GUI_SHELL_RE.test(command);
}

/**
 * Returns the executable desktop & mouse trajectory steps from a recorded Agent run
 * (open/mouse/keyboard/circle-guide actions), excluding observation probes (`capture_screen`,
 * `get_ui_tree`) and shell commands (`run_shell`) that have no standalone desktop replay effect.
 */
