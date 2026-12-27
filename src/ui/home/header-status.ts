import type { AgentStatus } from "../../agent/runtime";
import type { VoiceReadinessSummary } from "../../agent/voice";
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
  hasCurrentSession: boolean;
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
  const modeTitle = input.realtimeSessionMode === "ptt" ? "按住对话" : "实时对话";
  if (input.realtimePttHolding) {
    return {
      primary: "聆听中…",
      detail: input.pttPressed ? `松开 ${formatHotkeySymbol(input.pttHotkeyLabel)} 发送` : "",
      dotTone: "emerald",
      pulse: true,
      detailTone: "default",
      showShortcuts: false,
    };
  }
  if (input.realtimeLiveConnecting) {
    return {
      primary: modeTitle,
      detail: "连接中…",
      dotTone: "amber",
      pulse: true,
      detailTone: "default",
      showShortcuts: false,
    };
  }
  if (input.realtimeLiveActive && !(input.realtimeSessionMode === "ptt" && input.realtimePttStandby)) {
    const liveText =
      input.realtimeLiveStatus.trim() || (input.realtimeLiveMuted ? "已静音" : "对话中");
    const muted = input.realtimeLiveMuted || liveText === "已静音";
    const paused = !muted && liveText.startsWith("已暂停");
    if (paused) {
      return {
        primary: "已暂停",
        detail: liveText,
        dotTone: "amber",
        pulse: false,
        detailTone: "amber",
        showShortcuts: false,
      };
    }
    const busyThinking =
      !muted && liveText !== "对话中" && liveText !== "聆听中…" && liveText !== "说话中…";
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
      primary: "执行中",
      detail: txt && txt !== "执行中" && txt !== "执行中…" ? txt : "",
      dotTone: "primary",
      pulse: true,
      detailTone: "default",
      showShortcuts: false,
    };
  }
  if (input.agentStatus === "paused") {
    const txt = input.agentStatusText.trim();
    return {
      primary: "已暂停",
      detail: txt && txt !== "已暂停" ? txt : "",
      dotTone: "amber",
      pulse: false,
      detailTone: "amber",
      showShortcuts: false,
    };
  }
  if (input.agentStatus === "error") {
    return {
      primary: "未能完成",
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
    (input.hasCurrentSession ? input.lastSkillLoadedHint?.trim() || "" : "");
  return {
    primary: input.hasCurrentSession ? "任务详情" : "Halo",
    detail: idleDetail,
    dotTone: "none",
    pulse: false,
    detailTone: input.voiceNotice && !input.voiceNotice.ok ? "amber" : "default",
    showShortcuts: idleDetail.length === 0,
  };
}
