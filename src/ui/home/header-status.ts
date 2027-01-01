import type { AgentStatus } from "../../agent/runtime";
import type { VoiceReadinessSummary } from "../../agent/voice";
import { L } from "../../i18n";
import { formatHotkeySymbol, type InteractionMode } from "../../llm/providers";
import { THEME } from "../theme";

export interface HeaderStatusInput {
  realtimeLiveConnecting: boolean;
  realtimeLiveActive: boolean;
  realtimeLiveStatus: string;
  realtimeLiveMuted: boolean;
  realtimeSessionMode?: "idle" | "live" | "ptt";
  realtimePttHolding?: boolean;
  realtimePttStandby?: boolean;
  pttPressed: boolean;
  pttHotkeyLabel: string;
  agentStatus: "idle" | "running" | "paused" | "error";
  agentStatusText: string;
  voiceNotice: { ok: boolean; text: string } | null;
  recentMemoryHint: string | null;
  lastSkillLoadedHint: string | null;
}

export interface ResolvedHeaderStatus {
  primary: string;
  detail: string;
  dotTone: "none" | "emerald" | "amber" | "rose" | "primary";
  pulse: boolean;
  detailTone: "default" | "amber" | "rose";
  showShortcuts: boolean;
}

export function resolveMainHeaderStatus(input: HeaderStatusInput): ResolvedHeaderStatus {
  const modeTitle =
    input.realtimeSessionMode === "ptt"
      ? L("按住对话", "Push to Talk")
      : L("实时对话", "Live Voice");
  if (input.realtimePttHolding) {
    return {
      primary: L("聆听中…", "Listening…"),
      detail: input.pttPressed
        ? L(
            `松开 ${formatHotkeySymbol(input.pttHotkeyLabel)} 发送`,
            `Release ${formatHotkeySymbol(input.pttHotkeyLabel)} to send`,
          )
        : "",
      dotTone: "emerald",
      pulse: true,
      detailTone: "default",
      showShortcuts: false,
    };
  }
  if (input.realtimeLiveConnecting) {
    return {
      primary: modeTitle,
      detail: L("连接中…", "Connecting…"),
      dotTone: "amber",
      pulse: true,
      detailTone: "default",
      showShortcuts: false,
    };
  }
  if (input.realtimeLiveActive && !(input.realtimeSessionMode === "ptt" && input.realtimePttStandby)) {
    const rawLive = input.realtimeLiveStatus.trim();
    const liveText =
      rawLive || (input.realtimeLiveMuted ? L("已静音", "Muted") : L("对话中", "In Call"));
    const muted = input.realtimeLiveMuted || liveText === "已静音" || liveText === "Muted";
    const paused = !muted && (liveText.startsWith("已暂停") || liveText.startsWith("Paused"));
    if (paused) {
      return {
        primary: L("已暂停", "Paused"),
        detail: liveText,
        dotTone: "amber",
        pulse: false,
        detailTone: "amber",
        showShortcuts: false,
      };
    }
    const busyThinking =
      !muted &&
      liveText !== "对话中" &&
      liveText !== "聆听中…" &&
      liveText !== "说话中…" &&
      liveText !== "In Call" &&
      liveText !== "Listening…" &&
      liveText !== "Speaking…";
    return {
      primary: modeTitle,
      detail: liveText,
      dotTone: muted || busyThinking ? "amber" : "emerald",
      pulse: !muted,
      detailTone: muted ? "amber" : "default",
      showShortcuts: false,
    };
  }
  if (input.agentStatus === "running") {
    const txt = input.agentStatusText.trim();
    return {
      primary: L("执行中", "Running"),
      detail:
        txt && txt !== "执行中" && txt !== "执行中…" && txt !== "Running" && txt !== "Running…"
          ? txt
          : "",
      dotTone: "primary",
      pulse: true,
      detailTone: "default",
      showShortcuts: false,
    };
  }
  if (input.agentStatus === "paused") {
    const txt = input.agentStatusText.trim();
    return {
      primary: L("已暂停", "Paused"),
      detail: txt && txt !== "已暂停" && txt !== "Paused" ? txt : "",
      dotTone: "amber",
      pulse: false,
      detailTone: "amber",
      showShortcuts: false,
    };
  }
  if (input.agentStatus === "error") {
    return {
      primary: L("未能完成", "Failed"),
      detail: input.voiceNotice?.text?.trim() ?? "",
      dotTone: "rose",
      pulse: false,
      detailTone: "rose",
      showShortcuts: false,
    };
  }
  const idleDetail =
    input.voiceNotice?.text?.trim() ||
    input.recentMemoryHint?.trim() ||
    "";
  return {
    primary: "Halo",
    detail: idleDetail,
    dotTone: "none",
    pulse: false,
    detailTone: input.voiceNotice && !input.voiceNotice.ok ? "amber" : "default",
    showShortcuts: idleDetail.length === 0,
  };
}
