import { mount, signal, View } from "nsh";
import { isAvailable as desktopAvailable, Window } from "nsh/desktop";
import { L } from "./src/i18n";
import { markUserInteraction, refreshPullSuggestions } from "./src/agent/memory/proactive";
import { activeAgent } from "./src/agent/memory/sessions";
import {
  agentStatus,
  closeTrajectoryPreview,
  openAgent,
  realtimeLiveActive,
  realtimeLiveConnecting,
  replayAgentSteps,
  stopRealtimeActionOnly,
  stopRealtimeLiveCall,
  stopTask,
} from "./src/agent/runtime";
import { nudgeUpdatePushConnection } from "./src/agent/system/updater";
import { isAsrReady, isLocalVoiceReady, voiceNotice } from "./src/agent/voice";
import { cancelPttKeyCapture, pttCapturing } from "./src/agent/voice/ptt";
import { playSfx } from "./src/agent/voice/sfx";
import { bootstrapApp, hasControlKey, refreshPermissions } from "./src/app/bootstrap";
import { setupGlobalShortcuts } from "./src/app/shortcuts";
import { setupAppTray } from "./src/app/tray";
import {
  getControlProvider,
  isProviderUsingOAuth,
  isVoiceInteractionMode,
} from "./src/llm/providers";
import { Native, type PermissionItem } from "./src/native";
import { HomeView } from "./src/ui/home";
import { PermissionsView } from "./src/ui/permissions";
import { SmoothTabTransition } from "./src/ui/primitives";
import { AgentSettingsView, type AgentSettingsTab } from "./src/ui/settings/agent";
import { AppSettingsView, type AppSettingsTab } from "./src/ui/settings/app";
import { THEME, theme, TRANSITION_APPEARANCE } from "./src/ui/theme";
import { TrajectoriesView } from "./src/ui/trajectories";
import { ActionGuardWindow, UpdatePromptWindow } from "./src/ui/windows";

type ActiveTab = "main" | "trajectories" | "permissions" | "agent-settings" | "app-settings";

function HaloApp() {
  const activeTab = signal<ActiveTab>("main");
  const trajectoryDetailOpen = signal(false);
  const trajectoryDetailReturnToHome = signal(false);
  const agentSettingsTab = signal<AgentSettingsTab>("model");
  const appSettingsTab = signal<AppSettingsTab>("controls");
  const permissions = signal<PermissionItem[]>([]);
  const shortcutLabel = signal("⌃ Space");

  const closeTrajectoryDetail = (forceList = false) => {
    closeTrajectoryPreview();
    trajectoryDetailOpen.set(false);
    const goHome = !forceList && trajectoryDetailReturnToHome();
    trajectoryDetailReturnToHome.set(false);
    if (goHome) {
      activeTab.set("main");
    }
  };

  const openTrajectoryDetailFromHome = (id: string) => {
    if (agentStatus() === "running") return;
    openAgent(id);
    trajectoryDetailReturnToHome.set(true);
    trajectoryDetailOpen.set(true);
    activeTab.set("trajectories");
  };

  const openTrajectories = () => {
    trajectoryDetailReturnToHome.set(false);
    trajectoryDetailOpen.set(false);
    if (agentStatus() !== "running" && activeAgent() !== null) {
      closeTrajectoryPreview();
    }
    activeTab.set("trajectories");
  };

  const openAgentSettings = (tab: AgentSettingsTab = "model") => {
    trajectoryDetailReturnToHome.set(false);
    trajectoryDetailOpen.set(false);
    agentSettingsTab.set(tab);
    activeTab.set("agent-settings");
  };

  const openAppSettings = (tab: AppSettingsTab = "controls") => {
    trajectoryDetailReturnToHome.set(false);
    trajectoryDetailOpen.set(false);
    appSettingsTab.set(tab);
    activeTab.set("app-settings");
  };

  const refreshPerms = () => refreshPermissions(permissions);

  let lastShownAt = Date.now();
  let lastHiddenByBlurAt = 0;
  let lastToggleAt = 0;

  const showMainWindow = () => {
    const win = Window.get("main");
    if (!win) return;
    lastShownAt = Date.now();
    markUserInteraction(lastShownAt);
    nudgeUpdatePushConnection();
    void Native.ensureWindowsShareable().catch(() => undefined);
    void refreshPullSuggestions();
    win.focus();
  };

  const toggleMainWindow = (fromTray = false) => {
    const win = Window.get("main");
    if (!win) return;
    const now = Date.now();
    if (fromTray && now - lastHiddenByBlurAt < 260) return;
    if (!fromTray && now - lastToggleAt < 180) return;
    lastToggleAt = now;
    const st = win.state();
    if (st?.visible && st?.focused) {
      win.hide();
    } else {
      showMainWindow();
    }
  };

  const ensureVoiceEntryReady = (): boolean => {
    if (realtimeLiveActive() || realtimeLiveConnecting()) return true;
    if (!isLocalVoiceReady()) {
      openAppSettings("audio");
      showMainWindow();
      voiceNotice.set({
        ok: false,
        text: isVoiceInteractionMode()
          ? isAsrReady()
            ? L(
                "语音模式需下载「语音播报」离线包，或切回执行模式直接使用",
                "Voice mode needs the TTS voice pack, or switch back to Run mode",
              )
            : L(
                "语音模式需下载离线语音识别与播报包",
                "Voice mode needs offline ASR and TTS voice packs",
              )
          : L(
              "请先下载「极速流式识别」离线包（仅约 228 MB）以开启语音下令",
              "Download the Fast Streaming ASR pack (~228 MB) to enable voice commands",
            ),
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
          ? L("请先登录主力模型订阅账号", "Please sign in to your primary model account")
          : L("请先配置主力模型 API 密钥", "Please configure an API key for your primary model"),
      });
      playSfx("error");
      return false;
    }
    const micPerm = permissions().find((p) => p.id === "microphone");
    if (micPerm && micPerm.status !== "granted") {
      trajectoryDetailReturnToHome.set(false);
      trajectoryDetailOpen.set(false);
      void refreshPerms();
      activeTab.set("permissions");
      showMainWindow();
      voiceNotice.set({
        ok: false,
        text: L("请先开启「麦克风」权限", "Please enable Microphone permission"),
      });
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
    } else if (agentStatus() === "running" || agentStatus() === "paused") {
      stopTask();
    } else if (activeTab() === "trajectories" && trajectoryDetailOpen() && activeAgent() !== null) {
      playSfx("back");
      closeTrajectoryDetail(false);
    } else if (activeTab() !== "main") {
      playSfx("back");
      trajectoryDetailReturnToHome.set(false);
      trajectoryDetailOpen.set(false);
      activeTab.set("main");
    } else {
      Window.get("main")?.hide();
    }
  };

  bootstrapApp({ permissions, showMainWindow });
  setupGlobalShortcuts({
    shortcutLabel,
    ensureVoiceEntryReady,
    toggleMainWindow,
    handleStopOrBack,
  });
  setupAppTray({
    toggleMainWindow,
    showMainWindow,
    ensureVoiceEntryReady,
    openTrajectories,
    openPermissions: () => {
      trajectoryDetailReturnToHome.set(false);
      trajectoryDetailOpen.set(false);
      activeTab.set("permissions");
    },
    openAgentSettings: () => openAgentSettings("model"),
    openAppSettings,
  });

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
        defaultSize={{ width: 640, height: 500 }}
        minSize={{ width: 520, height: 400 }}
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
            void refreshPullSuggestions();
            return;
          }
          if (activeTab() === "main" && Date.now() - lastShownAt > 450) {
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
          <SmoothTabTransition<ActiveTab>
            activeKey={activeTab}
            order={["main", "trajectories", "permissions", "agent-settings", "app-settings"]}
            distance={8}
            flex={1}
          >
            <If when={activeTab() === "main"}>
              <HomeView
                permissions={permissions}
                shortcutLabel={shortcutLabel}
                onOpenTrajectories={openTrajectories}
                onOpenTrajectoryDetail={openTrajectoryDetailFromHome}
                onOpenPermissions={() => {
                  trajectoryDetailReturnToHome.set(false);
                  trajectoryDetailOpen.set(false);
                  void refreshPerms();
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
                  if (agentStatus() === "running") return;
                  openAgent(id);
                  trajectoryDetailReturnToHome.set(false);
                  trajectoryDetailOpen.set(true);
                }}
                onCloseDetail={() => closeTrajectoryDetail(false)}
                onBackToList={() => closeTrajectoryDetail(true)}
                onReplay={(id) => {
                  trajectoryDetailReturnToHome.set(false);
                  trajectoryDetailOpen.set(false);
                  activeTab.set("main");
                  void replayAgentSteps(id);
                }}
                onBack={() => {
                  trajectoryDetailReturnToHome.set(false);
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
                onRefresh={refreshPerms}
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
                  void refreshPerms();
                  activeTab.set("permissions");
                }}
                onSwitchToAgentSettings={() => openAgentSettings("model")}
                onBack={() => activeTab.set("main")}
              />
            </If>
          </SmoothTabTransition>
        </View>
      </Window>
      <If when={desktopAvailable}>
        <ActionGuardWindow />
        <UpdatePromptWindow />
      </If>
    </>
  );
}

mount(HaloApp);
