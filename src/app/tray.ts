import { effect } from "nsh";
import { Application, isAvailable as desktopAvailable, Tray } from "nsh/desktop";
import { L, resolvedLanguage } from "../i18n";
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
    const lang = resolvedLanguage();
    const upd = updateState();
    const versionLabel = formatUpdateVersionLabel(upd.version, upd.build);
    const traySignature = `${lang}:${upd.status}:${versionLabel}`;
    if (traySignature === lastTraySignature) return;
    lastTraySignature = traySignature;

    const updateMenuLabel =
      upd.status === "ready"
        ? L(
            `安装更新 ${versionLabel || ""}（已就绪）`.trim(),
            `Install Update ${versionLabel || ""} (Ready)`.trim(),
          )
        : upd.status === "downloading"
          ? L("正在后台下载更新…", "Downloading update…")
          : upd.status === "available"
            ? L(
                `发现新版本 ${versionLabel || ""}`.trim(),
                `Update Available ${versionLabel || ""}`.trim(),
              )
            : L("检查更新", "Check for Updates");

    Tray.set({
      icon: trayIcon,
      tooltip:
        upd.status === "ready"
          ? L(
              `Halo · ${versionLabel || "新版本"} 已就绪`,
              `Halo · ${versionLabel || "Update"} ready`,
            )
          : "Halo",
      onClick: () => params.toggleMainWindow(true),
      menu: [
        {
          label: L("显示 / 隐藏 Halo", "Show / Hide Halo"),
          onSelect: () => params.toggleMainWindow(false),
        },
        {
          label: L("开始 / 结束实时语音通话", "Start / End Live Voice"),
          onSelect: () => {
            if (!params.ensureVoiceEntryReady()) return;
            void toggleRealtimeLiveCall();
          },
        },
        {
          label: L("停止当前任务", "Stop Current Task"),
          onSelect: () => stopTask(),
        },
        { type: "separator" },
        {
          label: L("任务轨迹", "Trajectories"),
          onSelect: () => {
            params.openTrajectories();
            params.showMainWindow();
          },
        },
        {
          label: L("系统权限", "Permissions"),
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
          label: L("Agent 设置", "Agent Settings"),
          onSelect: () => {
            params.openAgentSettings();
            params.showMainWindow();
          },
        },
        {
          label: L("软件设置", "Settings"),
          onSelect: () => {
            params.openAppSettings("controls");
            params.showMainWindow();
          },
        },
        { type: "separator" },
        {
          label: L("退出 Halo", "Quit Halo"),
          onSelect: () => {
            stopBackgroundUpdateChecks();
            void stopRealtimeLiveCall().finally(() => Application.quit());
          },
        },
      ],
    });
  });
}
