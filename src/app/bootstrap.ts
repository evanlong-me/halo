import { effect } from "nsh";
import { Application, isAvailable as desktopAvailable } from "nsh/desktop";
import { L } from "../i18n";
import {
  clearCursorActivity,
  CURSOR_PRIORITY,
  setCursorActivity,
} from "../agent/cursor/status";
import {
  loadEvolutionState,
  startAutoDreamMonitor,
  stopAutoDreamMonitor,
} from "../agent/memory/evolution";
import { loadKnowledgeStore } from "../agent/memory/knowledge";
import { startWorkspaceLiveSync, stopWorkspaceLiveSync } from "../agent/memory/live-sync";
import { loadMemoryStore } from "../agent/memory";
import {
  loadProactiveBudget,
  startProactiveMonitor,
  stopProactiveMonitor,
} from "../agent/memory/proactive";
import {
  agentStatus,
  isRealtimeActivelyBusy,
  loadContinuousConversation,
  stopRealtimeLiveCall,
  stopTask,
} from "../agent/runtime";
import { loadAgents } from "../agent/memory/sessions";
import { logEvent, scheduleLogRetentionPrune } from "../agent/system/logger";
import {
  flushDeferredUpdatePrompt,
  startBackgroundUpdateChecks,
  stopBackgroundUpdateChecks,
  updateState,
} from "../agent/system/updater";
import {
  initWebDavAutoSync,
  loadWebDavPassword,
  runWebDavAutoSyncOnStartup,
  stopWebDavAutoSync,
} from "../agent/system/webdav";
import { loadMcpServers, syncAllEnabledMcpServers } from "../agent/tools/mcp";
import { loadSkillUsageCounts, refreshSkills } from "../agent/tools/skills";
import {
  outcomeSpeaking,
  refreshVoiceStatus,
  voiceNotice,
  voiceStatus,
} from "../agent/voice";
import { syncPttConfig } from "../agent/voice/ptt";
import { syncSfxEnabled } from "../agent/voice/sfx";
import { warmUpProviderTls } from "../llm/protocol";
import {
  getControlProvider,
  hasCredentialsAuth,
  loadSettings,
  settings,
} from "../llm/providers";
import { Native, type PermissionItem } from "../native";

export function isAppBusy(): boolean {
  return (
    agentStatus() === "running" ||
    agentStatus() === "paused" ||
    isRealtimeActivelyBusy() ||
    outcomeSpeaking() ||
    voiceStatus().speaking
  );
}

export function hasControlKey(): boolean {
  const ctrl = getControlProvider();
  return hasCredentialsAuth(ctrl.preset, ctrl.creds);
}

export async function refreshPermissions(
  permissions: { (): PermissionItem[]; set: (v: PermissionItem[]) => void },
): Promise<void> {
  try {
    const list = await Native.checkPermissions();
    if (JSON.stringify(list) !== JSON.stringify(permissions())) {
      permissions.set(list);
    }
    if (list.some((p) => p.id === "accessibility" && p.status === "granted")) {
      void syncPttConfig();
    }
  } catch (err) {
    logEvent({
      level: "warn",
      module: "system",
      event: "permissions.probe_failed",
      ok: false,
      msg: "Permission probe failed",
      error: err,
    });
    console.warn("Permission probe failed:", err);
  }
}

export function bootstrapApp(params: {
  permissions: { (): PermissionItem[]; set: (v: PermissionItem[]) => void };
  showMainWindow: () => void;
}): void {
  effect(() => {
    if (!hasControlKey()) return;
    const notice = voiceNotice();
    if (
      notice &&
      !notice.ok &&
      (notice.text.includes("主力模型") ||
        notice.text.includes("API Key") ||
        notice.text.includes("订阅账号") ||
        notice.text.toLowerCase().includes("primary model"))
    ) {
      voiceNotice.set(null);
    }
  });

  if (desktopAvailable) {
    scheduleLogRetentionPrune();
    void Native.ensureWindowsShareable().catch(() => undefined);
    effect(() => {
      if (!isAppBusy()) {
        flushDeferredUpdatePrompt();
      }
    });
    Application.setQuitMode("explicit");
    Application.on("reopen", () => params.showMainWindow());
    Application.on("quit", () => {
      stopBackgroundUpdateChecks();
      stopProactiveMonitor();
      stopAutoDreamMonitor();
      stopWorkspaceLiveSync();
      stopWebDavAutoSync();
    });
    effect(() => {
      const upd = updateState();
      if (upd.status === "downloading") {
        const pct = Math.round(Math.max(0, Math.min(1, upd.progress)) * 100);
        setCursorActivity({
          id: "bg_updater",
          label:
            pct > 0
              ? L(`后台下载更新 ${pct}%`, `Downloading update ${pct}%`)
              : L("后台下载更新…", "Downloading update…"),
          mode: "spinner",
          priority: CURSOR_PRIORITY.BACKGROUND_SILENT,
          isWork: true,
        });
      } else if (upd.status === "installing") {
        setCursorActivity({
          id: "bg_updater",
          label: L("准备重启更新…", "Preparing update restart…"),
          mode: "spinner",
          priority: CURSOR_PRIORITY.BACKGROUND_SILENT,
          isWork: true,
        });
      } else {
        clearCursorActivity("bg_updater");
      }
    });
  }

  void loadSettings().then(() => {
    void Native.setNetworkConfig(settings().network).catch(() => undefined);
    const ctrl = getControlProvider();
    warmUpProviderTls(ctrl.preset, ctrl.creds);
    syncSfxEnabled(settings().soundEffectsEnabled);
    void refreshVoiceStatus().then((st) => {
      if (
        st.asrFast?.status === "ready" ||
        st.asr.status === "ready" ||
        st.tts.status === "ready"
      ) {
        void Native.voicePrewarm().catch(() => undefined);
      }
    });
    void syncPttConfig();
    void loadSkillUsageCounts();
    void refreshSkills();
    void loadKnowledgeStore();
    void loadProactiveBudget();
    void loadEvolutionState();
    void loadMcpServers().then(() => syncAllEnabledMcpServers());
    void loadWebDavPassword().then(() => {
      initWebDavAutoSync();
      if (desktopAvailable) {
        void runWebDavAutoSyncOnStartup();
      }
    });
    if (desktopAvailable) {
      startBackgroundUpdateChecks({
        isBusy: isAppBusy,
        beforeRestart: async () => {
          if (agentStatus() === "running") {
            stopTask();
          }
          await stopRealtimeLiveCall();
        },
      });
      startProactiveMonitor(() => isAppBusy());
      startAutoDreamMonitor(() => isAppBusy());
      startWorkspaceLiveSync();
    }
  });
  void loadAgents();
  void loadMemoryStore();
  void loadContinuousConversation();
  void refreshPermissions(params.permissions);
}
