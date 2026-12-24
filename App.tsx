import { effect, keymap, mount, signal, View } from "nsh";
import {
  Application,
  GlobalShortcut,
  isAvailable as desktopAvailable,
  Tray,
  Window,
} from "nsh/desktop";
import trayIcon from "./assets/tray.svg";
import {
  accountState,
  initAccountSession,
  isAccountAuthorized,
} from "./src/agent/account";
import {
  cancelPttKeyCapture,
  initGlobalPtt,
  pttCapturing,
  setWindowToggleHandledByGlobalShortcut,
  syncPttConfig,
} from "./src/agent/ptt";
import { loadMcpServers, syncAllEnabledMcpServers } from "./src/agent/mcp";
import {
  clearCursorActivity,
  CURSOR_PRIORITY,
  setCursorActivity,
} from "./src/agent/cursor-status";
import {
  loadEvolutionState,
  startAutoDreamMonitor,
  stopAutoDreamMonitor,
} from "./src/agent/evolution";
import { loadKnowledgeStore } from "./src/agent/knowledge";
import { startWorkspaceLiveSync, stopWorkspaceLiveSync } from "./src/agent/live-sync";
import { logEvent, scheduleLogRetentionPrune } from "./src/agent/logger";
import { loadMemoryStore } from "./src/agent/memory";
import {
  loadProactiveBudget,
  markUserInteraction,
  refreshPullSuggestions,
  startProactiveMonitor,
  stopProactiveMonitor,
} from "./src/agent/proactive";
import {
  agentStatus,
  backToAgentsHome,
  closeTrajectoryPreview,
  handleRealtimePttPress,
  handleRealtimePttRelease,
  isRealtimeActivelyBusy,
  loadContinuousConversation,
  openAgent,
  realtimeLiveActive,
  realtimeLiveConnecting,
  replayAgentSteps,
  shouldWakeToHome,
  stopRealtimeActionOnly,
  stopRealtimeLiveCall,
  stopTask,
  toggleRealtimeLiveCall,
} from "./src/agent/runner";
import { activeAgent, loadAgents } from "./src/agent/sessions";
import { playSfx, syncSfxEnabled } from "./src/agent/sfx";
import { loadSkillUsageCounts, refreshSkills } from "./src/agent/skills";
import {
  checkForHaloUpdates,
  flushDeferredUpdatePrompt,
  formatUpdateVersionLabel,
  nudgeUpdatePushConnection,
  openUpdatePrompt,
  startBackgroundUpdateChecks,
  stopBackgroundUpdateChecks,
  updateState,
} from "./src/agent/updater";
import {
  isAsrReady,
  isLocalVoiceReady,
  outcomeSpeaking,
  refreshVoiceStatus,
  voiceNotice,
  voiceStatus,
} from "./src/agent/voice";
import { warmUpProviderTls } from "./src/llm/client";
import {
  DEFAULT_STOP_BACK_HOTKEY,
  DEFAULT_WINDOW_TOGGLE_HOTKEY,
  getControlProvider,
  hasCredentialsAuth,
  hotkeyConfigToGlobalShortcutString,
  isProviderUsingOAuth,
  isSameHotkey,
  isVoiceInteractionMode,
  loadSettings,
  settings,
} from "./src/llm/providers";
import { Native, type PermissionItem } from "./src/native";
import { AccountGateView } from "./src/ui/AccountGateView";
import { AgentSettingsView, type AgentSettingsTab } from "./src/ui/AgentSettingsView";
import { AppSettingsView, type AppSettingsTab } from "./src/ui/AppSettingsView";
import { prepareFeedbackDraft } from "./src/agent/feedback";
import { FeedbackPromptWindow } from "./src/ui/FeedbackPromptWindow";
import { MainView } from "./src/ui/MainView";
import { ActionGuardWindow } from "./src/ui/ActionGuardWindow";
import { UpdatePromptWindow } from "./src/ui/UpdatePromptWindow";
import { PermissionsView } from "./src/ui/PermissionsView";
import { SmoothTabTransition } from "./src/ui/primitives";
import { TrajectoriesView } from "./src/ui/TrajectoriesView";
import { THEME, theme, TRANSITION_APPEARANCE } from "./src/ui/theme";

type ActiveTab = "main" | "trajectories" | "permissions" | "agent-settings" | "app-settings";

function HaloApp() {
  const activeTab = signal<ActiveTab>("main");
  const trajectoryDetailOpen = signal(false);
  const agentSettingsTab = signal<AgentSettingsTab>("model");
  const appSettingsTab = signal<AppSettingsTab>("controls");
  const permissions = signal<PermissionItem[]>([]);
  const shortcutLabel = signal("⌃ Space");

  const openTrajectories = () => {
    trajectoryDetailOpen.set(false);
    if (agentStatus() !== "running" && activeAgent() !== null) {
      closeTrajectoryPreview();
    }
    activeTab.set("trajectories");
  };

  const openAgentSettings = (tab: AgentSettingsTab = "model") => {
    trajectoryDetailOpen.set(false);
    agentSettingsTab.set(tab);
    activeTab.set("agent-settings");
  };

  const openAppSettings = (tab: AppSettingsTab = "controls") => {
    trajectoryDetailOpen.set(false);
    appSettingsTab.set(tab);
    activeTab.set("app-settings");
  };

  const refreshPermissions = async () => {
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
  };

  const isBusy = () =>
    agentStatus() === "running" ||
    agentStatus() === "paused" ||
    isRealtimeActivelyBusy() ||
    outcomeSpeaking() ||
    voiceStatus().speaking;

  const authGateActive = () => desktopAvailable && !isAccountAuthorized();
  const hasControlKey = () => {
    const ctrl = getControlProvider();
    return hasCredentialsAuth(ctrl.preset, ctrl.creds);
  };

  effect(() => {
    if (!hasControlKey()) return;
    const notice = voiceNotice();
    if (
      notice &&
      !notice.ok &&
      (notice.text.includes("主力模型") || notice.text.includes("API Key") || notice.text.includes("订阅账号"))
    ) {
      voiceNotice.set(null);
    }
  });

  let prevAuthGateActive = authGateActive();
  if (desktopAvailable) {
    scheduleLogRetentionPrune();
    void initAccountSession();
    void Native.ensureWindowsShareable().catch(() => undefined);
    effect(() => {
      if (!isBusy()) {
        flushDeferredUpdatePrompt();
      }
    });
    effect(() => {
      const gated = authGateActive();
      if (prevAuthGateActive && !gated) {
        void refreshVoiceStatus();
        void refreshPermissions();
      }
      prevAuthGateActive = gated;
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
    if (desktopAvailable) {
      startBackgroundUpdateChecks({
        isBusy,
        beforeRestart: async () => {
          if (agentStatus() === "running") {
            stopTask();
          }
          await stopRealtimeLiveCall();
        },
      });
      startProactiveMonitor(() => isBusy() || authGateActive());
      startAutoDreamMonitor(() => isBusy() || authGateActive());
      startWorkspaceLiveSync();
    }
  });
  void loadAgents();
  void loadMemoryStore();
  void loadContinuousConversation();
  void refreshPermissions();

  const ensureVoiceEntryReady = (): boolean => {
    if (authGateActive()) {
      showMainWindow();
      return false;
    }
    if (realtimeLiveActive() || realtimeLiveConnecting()) {
      return true;
    }
    if (!isLocalVoiceReady()) {
      openAppSettings("audio");
      showMainWindow();
      voiceNotice.set({
        ok: false,
        text: isVoiceInteractionMode()
          ? isAsrReady()
            ? "语音模式需下载「语音播报」离线包，或切回执行模式直接使用"
            : "语音模式需下载离线语音识别与播报包"
          : "请先下载「极速流式识别」离线包（仅约 228 MB）以开启语音下令",
      });
      playSfx("error");
      return false;
    }
    if (!hasControlKey()) {
      const ctrl = getControlProvider();
      openAgentSettings("model");
      showMainWindow();
      voiceNotice.set({
        ok: false,
        text: isProviderUsingOAuth(ctrl.preset, ctrl.creds)
          ? "请先登录主力模型订阅账号"
          : "请先配置主力模型 API 密钥",
      });
      playSfx("error");
      return false;
    }
    const micPerm = permissions().find((p) => p.id === "microphone");
    if (micPerm && micPerm.status !== "granted") {
      trajectoryDetailOpen.set(false);
      void refreshPermissions();
      activeTab.set("permissions");
      showMainWindow();
      voiceNotice.set({ ok: false, text: "请先开启「麦克风」权限" });
      playSfx("error");
      return false;
    }
    return true;
  };

  const handleStopOrBack = () => {
    if (pttCapturing()) {
      void cancelPttKeyCapture();
    } else if (realtimeLiveActive() && stopRealtimeActionOnly()) {
      // First press interrupts active realtime speech/task without hanging up the live call
    } else if (realtimeLiveActive() || realtimeLiveConnecting()) {
      void stopRealtimeLiveCall();
    } else if (agentStatus() === "running") {
      stopTask();
    } else if (activeTab() === "trajectories" && trajectoryDetailOpen() && activeAgent() !== null) {
      playSfx("back");
      closeTrajectoryPreview();
      trajectoryDetailOpen.set(false);
    } else if (activeTab() !== "main") {
      playSfx("back");
      trajectoryDetailOpen.set(false);
      activeTab.set("main");
    } else if (activeAgent() !== null) {
      playSfx("back");
      backToAgentsHome();
    } else {
      Window.get("main")?.hide();
    }
  };

  if (desktopAvailable) {
    initGlobalPtt({
      onPttPress: () => {
        if (!ensureVoiceEntryReady()) return;
        handleRealtimePttPress();
      },
      onPttRelease: (heldMs, cancelledShortTap) => {
        if (authGateActive()) return;
        handleRealtimePttRelease(heldMs, cancelledShortTap);
      },
      onToggleLiveCall: () => {
        if (!ensureVoiceEntryReady()) return;
        void toggleRealtimeLiveCall();
      },
      onWindowToggle: () => {
        toggleMainWindow(false);
      },
      onStopBack: () => {
        const winFocused = Boolean(Window.get("main")?.state()?.focused);
        if (
          winFocused ||
          pttCapturing() ||
          realtimeLiveActive() ||
          realtimeLiveConnecting() ||
          agentStatus() === "running"
        ) {
          handleStopOrBack();
        }
      },
    });
  }

  let lastShownAt = Date.now();
  let lastHiddenByBlurAt = 0;

  const showMainWindow = () => {
    const win = Window.get("main");
    if (!win) return;
    lastShownAt = Date.now();
    markUserInteraction(lastShownAt);
    nudgeUpdatePushConnection();
    void Native.ensureWindowsShareable().catch(() => undefined);
    if (!authGateActive()) {
      void refreshPullSuggestions();
    }
    const st = win.state();
    if (!st?.visible) {
      if (shouldWakeToHome(activeTab(), lastShownAt)) {
        closeTrajectoryPreview();
      }
      win.show();
    }
    win.focus();
  };

  const toggleMainWindow = (fromTray = false) => {
    const win = Window.get("main");
    if (!win) return;
    if (fromTray && Date.now() - lastHiddenByBlurAt < 260) {
      return;
    }
    const st = win.state();
    if (st?.visible && st?.focused) {
      win.hide();
    } else {
      showMainWindow();
    }
  };

  if (desktopAvailable) {
    Application.setQuitMode("explicit");
    Application.on("reopen", () => showMainWindow());
    Application.on("quit", () => {
      stopBackgroundUpdateChecks();
      stopProactiveMonitor();
      stopAutoDreamMonitor();
      stopWorkspaceLiveSync();
    });

    effect(() => {
      const upd = updateState();
      if (upd.status === "downloading") {
        const pct = Math.round(Math.max(0, Math.min(1, upd.progress)) * 100);
        setCursorActivity({
          id: "bg_updater",
          label: pct > 0 ? `后台下载更新 ${pct}%` : "后台下载更新…",
          mode: "spinner",
          priority: CURSOR_PRIORITY.BACKGROUND_SILENT,
          isWork: true,
        });
      } else if (upd.status === "installing") {
        setCursorActivity({
          id: "bg_updater",
          label: "准备重启更新…",
          mode: "spinner",
          priority: CURSOR_PRIORITY.BACKGROUND_SILENT,
          isWork: true,
        });
      } else {
        clearCursorActivity("bg_updater");
      }
    });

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
        onClick: () => toggleMainWindow(true),
        menu: [
          {
            label: "显示 / 隐藏 Halo",
            onSelect: () => toggleMainWindow(false),
          },
          {
            label: "开始 / 结束实时语音通话",
            onSelect: () => {
              if (!ensureVoiceEntryReady()) return;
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
              openTrajectories();
              showMainWindow();
            },
          },
          {
            label: "系统权限",
            onSelect: () => {
              trajectoryDetailOpen.set(false);
              activeTab.set("permissions");
              showMainWindow();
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
              openAppSettings("system");
              showMainWindow();
              void checkForHaloUpdates({ quiet: false, reason: "manual" });
            },
          },
          {
            label: "Agent 设置",
            onSelect: () => {
              openAgentSettings("model");
              showMainWindow();
            },
          },
          {
            label: "软件设置",
            onSelect: () => {
              openAppSettings("controls");
              showMainWindow();
            },
          },
          {
            label: "问题反馈",
            onSelect: () => {
              void prepareFeedbackDraft({ source: "user_manual" });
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

    let registeredGlobalShortcut: string | null = null;
    let windowShortcutSyncSeq = 0;
    effect(() => {
      const cfg = settings().windowToggleHotkey;
      const mySeq = ++windowShortcutSyncSeq;
      void (async () => {
        if (registeredGlobalShortcut) {
          GlobalShortcut.unregister(registeredGlobalShortcut);
          registeredGlobalShortcut = null;
        }
        const shortcutStr = hotkeyConfigToGlobalShortcutString(cfg);
        if (shortcutStr) {
          const ok = await GlobalShortcut.register(shortcutStr, () => toggleMainWindow(false));
          if (mySeq !== windowShortcutSyncSeq) {
            if (ok) GlobalShortcut.unregister(shortcutStr);
            return;
          }
          if (ok) {
            registeredGlobalShortcut = shortcutStr;
            shortcutLabel.set(cfg.label);
            setWindowToggleHandledByGlobalShortcut(true);
            void syncPttConfig({ windowToggleHotkey: cfg, windowToggleEnabled: false });
            return;
          }
          if (isSameHotkey(cfg, DEFAULT_WINDOW_TOGGLE_HOTKEY)) {
            const okShift = await GlobalShortcut.register("ctrl+shift+space", () =>
              toggleMainWindow(false),
            );
            if (mySeq !== windowShortcutSyncSeq) {
              if (okShift) GlobalShortcut.unregister("ctrl+shift+space");
              return;
            }
            if (okShift) {
              registeredGlobalShortcut = "ctrl+shift+space";
              shortcutLabel.set("⌃ ⇧ Space");
              setWindowToggleHandledByGlobalShortcut(true);
              void syncPttConfig({ windowToggleHotkey: cfg, windowToggleEnabled: false });
              return;
            }
          }
        }
        // Single modifier, modifier combo, Fn combo, or occupied GlobalShortcut -> handled by CGEventTap
        shortcutLabel.set(cfg.label);
        setWindowToggleHandledByGlobalShortcut(false);
        void syncPttConfig({ windowToggleHotkey: cfg, windowToggleEnabled: true });
      })();
    });
  }

  keymap.bind(
    "escape",
    () => {
      if (pttCapturing()) {
        void cancelPttKeyCapture();
        return;
      }
      if (!isSameHotkey(settings().stopBackHotkey, DEFAULT_STOP_BACK_HOTKEY)) {
        return;
      }
      handleStopOrBack();
    },
    { when: "always" },
  );

  return (
    <>
    <Window
      id="main"
      title="Halo"
      kind="panel"
      frame="none"
      transparent
      shadow
      level="floating"
      workspaces="all"
      backdrop="none"
      defaultSize={{ width: 580, height: 500 }}
      minSize={{ width: 500, height: 400 }}
      defaultPosition="center"
      resizable
      movable
      activate
      closeOnBlur={false}
      closeOnEscape={false}
      onFocusChange={({ focused }) => {
        if (focused) {
          lastShownAt = Date.now();
          markUserInteraction(lastShownAt);
          if (!authGateActive()) {
            void refreshPullSuggestions();
          }
          return;
        }
        if (!authGateActive() && activeTab() === "main" && Date.now() - lastShownAt > 350) {
          lastHiddenByBlurAt = Date.now();
          Window.get("main")?.hide();
        }
      }}
    >
      <View
        macos={{
          backdrop: {
            material: "hudWindow",
            blending: "behindWindow",
            state: "active",
          },
        }}
        style={{
          flex: 1,
          borderRadius: THEME.radiusWindow,
          borderCurve: "continuous",
          overflow: "hidden",
          backgroundColor: theme().bgWindow,
          borderWidth: 0.5,
          borderColor: theme().borderWindow,
          ...TRANSITION_APPEARANCE,
        }}
      >
        <If when={authGateActive()}>
          <AccountGateView />
        </If>
        <If when={!authGateActive()}>
          <SmoothTabTransition<ActiveTab>
            activeKey={activeTab}
            order={["main", "trajectories", "permissions", "agent-settings", "app-settings"]}
            distance={8}
            flex={1}
          >
          <If when={activeTab() === "main"}>
            <MainView
              permissions={permissions}
              shortcutLabel={shortcutLabel}
              onOpenTrajectories={openTrajectories}
              onOpenPermissions={() => {
                trajectoryDetailOpen.set(false);
                void refreshPermissions();
                activeTab.set("permissions");
              }}
              onOpenAgentSettings={(tab) => openAgentSettings(tab ?? "model")}
              onOpenAppSettings={(tab) => openAppSettings(tab ?? "controls")}
            />
          </If>
          <If when={activeTab() === "trajectories"}>
            <TrajectoriesView
              detailOpen={trajectoryDetailOpen}
              onOpenDetail={(id) => {
                if (agentStatus() === "running") {
                  if (activeAgent()?.id === id) {
                    trajectoryDetailOpen.set(false);
                    activeTab.set("main");
                  }
                  return;
                }
                openAgent(id);
                trajectoryDetailOpen.set(true);
              }}
              onCloseDetail={() => {
                closeTrajectoryPreview();
                trajectoryDetailOpen.set(false);
              }}
              onReplay={(id) => {
                trajectoryDetailOpen.set(false);
                activeTab.set("main");
                void replayAgentSteps(id);
              }}
              onBack={() => {
                if (agentStatus() !== "running" && activeAgent() !== null) {
                  closeTrajectoryPreview();
                }
                trajectoryDetailOpen.set(false);
                activeTab.set("main");
              }}
            />
          </If>
          <If when={activeTab() === "permissions"}>
            <PermissionsView
              permissions={permissions}
              onRefresh={refreshPermissions}
              onBack={() => activeTab.set("main")}
            />
          </If>
          <If when={activeTab() === "agent-settings"}>
            <AgentSettingsView
              activeTab={agentSettingsTab}
              onChangeTab={(tab) => agentSettingsTab.set(tab)}
              onSwitchToAppSettings={() => openAppSettings("controls")}
              onBack={() => activeTab.set("main")}
            />
          </If>
          <If when={activeTab() === "app-settings"}>
            <AppSettingsView
              activeTab={appSettingsTab}
              onChangeTab={(tab) => appSettingsTab.set(tab)}
              permissions={permissions}
              shortcutLabel={shortcutLabel}
              onOpenPermissions={() => {
                void refreshPermissions();
                activeTab.set("permissions");
              }}
              onSwitchToAgentSettings={() => openAgentSettings("model")}
              onBack={() => activeTab.set("main")}
            />
          </If>
          </SmoothTabTransition>
        </If>
      </View>
    </Window>
    <If when={desktopAvailable}>
      <ActionGuardWindow />
      <UpdatePromptWindow />
      <FeedbackPromptWindow />
    </If>
    </>
  );
}

mount(HaloApp);
