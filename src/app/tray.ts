import { effect } from "nsh";
import { Application, isAvailable as desktopAvailable, Tray } from "nsh/desktop";
import { stopRealtimeLiveCall, stopTask, toggleRealtimeLiveCall } from "../agent/runtime";
import {
  checkForHaloUpdates,
  formatUpdateVersionLabel,
  openUpdatePrompt,
  stopBackgroundUpdateChecks,
  updateState,
} from "../agent/system/updater";
import { trayIcon } from "../ui/icons";

export function setupAppTray(params: {
  toggleMainWindow: (fromTray?: boolean) => void;
  showMainWindow: () => void;
  ensureVoiceEntryReady: () => boolean;
  openTrajectories: () => void;
  openPermissions: () => void;
  openAgentSettings: () => void;
  openAppSettings: (tab?: "controls" | "audio" | "system") => void;
}): void {
  if (!desktopAvailable) return;

  let lastTraySignature = "";
  effect(() => {
    const upd = updateState();
    const versionLabel = formatUpdateVersionLabel(upd.version, upd.build);
    const traySignature = `${upd.status}:${versionLabel}`;
    if (traySignature === lastTraySignature) return;
    lastTraySignature = traySignature;

    const updateMenuLabel =
      upd.status === "ready"
        ? `安装更新 ${versionLabel || ""}（已就绪）`.trim()
        : upd.status === "downloading"
          ? "正在后台下载更新…"
          : upd.status === "available"
            ? `发现新版本 ${versionLabel || ""}`.trim()
            : "检查更新";

    Tray.set({
      icon: trayIcon,
      tooltip: upd.status === "ready" ? `Halo · ${versionLabel || "新版本"} 已就绪` : "Halo",
      onClick: () => params.toggleMainWindow(true),
      menu: [
        {
          label: "显示 / 隐藏 Halo",
          onSelect: () => params.toggleMainWindow(false),
        },
        {
          label: "开始 / 结束实时语音通话",
          onSelect: () => {
            if (!params.ensureVoiceEntryReady()) return;
            void toggleRealtimeLiveCall();
          },
        },
        {
          label: "停止当前任务",
          onSelect: () => stopTask(),
        },
        { type: "separator" },
        {
          label: "任务轨迹",
          onSelect: () => {
            params.openTrajectories();
            params.showMainWindow();
          },
        },
        {
          label: "系统权限",
          onSelect: () => {
            params.openPermissions();
            params.showMainWindow();
          },
        },
        {
          label: updateMenuLabel,
          onSelect: () => {
            const cur = updateState();
            if (
              cur.status === "ready" ||
              cur.status === "downloading" ||
              cur.status === "available"
            ) {
              openUpdatePrompt();
              return;
            }
            params.openAppSettings("system");
            params.showMainWindow();
            void checkForHaloUpdates({ quiet: false, reason: "manual" });
          },
        },
        {
          label: "Agent 设置",
          onSelect: () => {
            params.openAgentSettings();
            params.showMainWindow();
          },
        },
        {
          label: "软件设置",
          onSelect: () => {
            params.openAppSettings("controls");
            params.showMainWindow();
          },
        },
        { type: "separator" },
        {
          label: "退出 Halo",
          onSelect: () => {
            stopBackgroundUpdateChecks();
            void stopRealtimeLiveCall().finally(() => Application.quit());
          },
        },
      ],
    });
  });
}
