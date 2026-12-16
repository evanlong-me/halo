import { keymap, mount, signal, View } from "nsh";
import {
  Application,
  GlobalShortcut,
  isAvailable as desktopAvailable,
  Tray,
  Window,
} from "nsh/desktop";
import trayIcon from "./assets/tray.svg";
import { initGlobalPtt, syncPttConfig } from "./src/agent/ptt";
import {
  agentStatus,
  backToAgentsHome,
  realtimeLiveActive,
  startTask,
  stopRealtimeLiveCall,
  stopTask,
  toggleRealtimeLiveCall,
} from "./src/agent/runner";
import { activeAgent, loadAgents } from "./src/agent/sessions";
import { playSfx, syncSfxEnabled } from "./src/agent/sfx";
import { refreshVoiceStatus, stopVoiceAll, voiceRecording } from "./src/agent/voice";
import { warmUpProviderTls } from "./src/llm/client";
import { getActiveProvider, loadSettings, settings } from "./src/llm/providers";
import { Native, type PermissionItem } from "./src/native";
import { MainView } from "./src/ui/MainView";
import { PermissionsView } from "./src/ui/PermissionsView";
import { SettingsView } from "./src/ui/SettingsView";
import { THEME, theme, TRANSITION_APPEARANCE } from "./src/ui/theme";

type ActiveTab = "main" | "permissions" | "settings";

function HaloApp() {
  const activeTab = signal<ActiveTab>("main");
  const settingsFocus = signal<"model" | "voice">("model");
  const permissions = signal<PermissionItem[]>([]);
  const shortcutLabel = signal("Ctrl+Space");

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
      console.warn("Permission probe failed:", err);
    }
  };

  void loadSettings().then(() => {
    const { preset, creds } = getActiveProvider();
    warmUpProviderTls(preset, creds);
    syncSfxEnabled(settings().soundEffectsEnabled);
    void syncPttConfig(settings().pttHotkey);
  });
  void loadAgents();
  void refreshPermissions();
  void refreshVoiceStatus();

  if (desktopAvailable) {
    initGlobalPtt({
      onTranscript: (transcript) => {
        void startTask(transcript, { allowBargeIn: true });
      },
      onBargeIn: () => {
        if (agentStatus() === "running") {
          stopTask();
        } else {
          stopVoiceAll();
        }
      },
      onNeedVoiceSetup: () => {
        settingsFocus.set("voice");
        activeTab.set("settings");
        Window.get("main")?.show();
        Window.get("main")?.focus();
      },
    });
  }

  const toggleMainWindow = () => {
    const win = Window.get("main");
    if (!win) return;
    const st = win.state();
    if (st?.visible && st?.focused) {
      win.hide();
    } else {
      win.show();
      win.focus();
    }
  };

  if (desktopAvailable) {
    Application.setQuitMode("explicit");

    Tray.set({
      icon: trayIcon,
      tooltip: "Halo",
      onClick: () => toggleMainWindow(),
      menu: [
        {
          label: "显示 / 隐藏 Halo",
          onSelect: () => toggleMainWindow(),
        },
        {
          label: "开始 / 结束实时语音通话",
          onSelect: () => {
            void toggleRealtimeLiveCall();
          },
        },
        {
          label: "停止当前任务",
          onSelect: () => stopTask(),
        },
        { type: "separator" },
        {
          label: "macOS 权限中心",
          onSelect: () => {
            activeTab.set("permissions");
            Window.get("main")?.show();
            Window.get("main")?.focus();
          },
        },
        {
          label: "模型与 BYOK 设置",
          onSelect: () => {
            activeTab.set("settings");
            Window.get("main")?.show();
            Window.get("main")?.focus();
          },
        },
        { type: "separator" },
        {
          label: "退出 Halo",
          onSelect: () => Application.quit(),
        },
      ],
    });

    void (async () => {
      const okCtrl = await GlobalShortcut.register("ctrl+space", toggleMainWindow);
      if (okCtrl) {
        shortcutLabel.set("Ctrl+Space");
      } else {
        const okAlt = await GlobalShortcut.register("alt+space", toggleMainWindow);
        if (okAlt) {
          shortcutLabel.set("Option+Space");
        }
      }
    })();
  }

  keymap.bind(
    "escape",
    () => {
      if (voiceRecording()) {
        playSfx("stop");
        stopVoiceAll();
      } else if (realtimeLiveActive()) {
        void stopRealtimeLiveCall();
      } else if (agentStatus() === "running") {
        stopTask();
      } else if (activeTab() !== "main") {
        playSfx("back");
        activeTab.set("main");
      } else if (activeAgent() !== null) {
        playSfx("back");
        backToAgentsHome();
      } else {
        stopVoiceAll();
        Window.get("main")?.hide();
      }
    },
    { when: "always" },
  );

  return (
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
      defaultSize={{ width: 540, height: 444 }}
      minSize={{ width: 440, height: 360 }}
      defaultPosition="center"
      resizable
      movable
      activate
      closeOnBlur={false}
      closeOnEscape={false}
      onFocusChange={({ focused }) => {
        if (!focused && activeTab() === "main") {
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
        <If when={activeTab() === "main"}>
          <MainView
            permissions={permissions}
            shortcutLabel={shortcutLabel}
            onOpenPermissions={() => {
              void refreshPermissions();
              activeTab.set("permissions");
            }}
            onOpenSettings={(section?: "model" | "voice") => {
              settingsFocus.set(section ?? "model");
              activeTab.set("settings");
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
        <If when={activeTab() === "settings"}>
          <SettingsView
            focusSection={settingsFocus}
            onBack={() => activeTab.set("main")}
          />
        </If>
      </View>
    </Window>
  );
}

mount(HaloApp);
