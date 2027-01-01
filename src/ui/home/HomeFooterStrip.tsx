import { chevronLeftIcon, clockIcon, shieldIcon, slidersIcon, sparkIcon, trayIcon as pointerIcon, volumeIcon, zapIcon } from "../icons";
import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import { L } from "../../i18n";
import { recentMemoryHint } from "../../agent/memory";
import {
  acceptAmbientCard,
  ambientCard,
  dismissAmbientCard,
  pullSuggestions,
} from "../../agent/memory/proactive";
import { pttPressed } from "../../agent/voice/ptt";
import {
  agentStatus,
  agentStatusText,
  extractSpokenSummary,
  injectRealtimeTextTurn,
  liveTimeline,
  realtimeActionRunning,
  realtimeLiveActive,
  realtimeLiveConnecting,
  realtimeLiveMuted,
  realtimeLiveStatus,
  realtimePttHolding,
  realtimePttStandby,
  realtimeSessionMode,
  resumeTask,
  retryLastTask,
  startTask,
  steerTask,
  stopRealtimeActionOnly,
  stopRealtimeLiveCall,
  stopTask,
  toggleRealtimeMute,
} from "../../agent/runtime";
import { activeAgent, agents } from "../../agent/memory/sessions";
import { playSfx } from "../../agent/voice/sfx";
import { lastSkillLoadedHint } from "../../agent/tools/skills";
import {
  applyPreparedUpdateNow,
  downloadAndPrepareUpdate,
  openManualDownloadPage,
  openUpdatePrompt,
  updateState,
} from "../../agent/system/updater";
import {
  getVoiceDialectProfile,
  getVoiceReadinessSummary,
  isLocalVoiceReady,
  outcomeSpeaking,
  stopVoiceAll,
  toggleSpeakOutcome,
  voiceNotice,
  voiceStatus,
} from "../../agent/voice";
import {
  formatHotkeySymbol,
  getControlProvider,
  hasCredentialsAuth,
  isVoiceInteractionMode,
  setInteractionMode,
  settings,
  type InteractionMode,
} from "../../llm/providers";
import type { PermissionItem } from "../../native";
import type { AgentSettingsTab } from "../settings/agent";
import type { AppSettingsTab } from "../settings/app";
import {
  DownloadProgressBar,
  footerBarStyle,
  HairlineProgress,
  Keycap,
  SectionTitle,
  SegmentedControl,
  settingsCardStyle,
  StatusDot,
  SvgIcon,
  UIButton,
  VerticalDivider,
} from "../primitives";
import { OnboardingGuideCard } from "./OnboardingGuideCard";
import type { HomeViewProps } from "./HomeView";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "../theme";
import {
  HOME_TRAJECTORY_LIMIT,
  TrajectoryListSection,
} from "../trajectories";

import { resolveMainHeaderStatus, type HeaderStatusInput, type ResolvedHeaderStatus } from "./header-status";


export interface HomeFooterStripProps {
  props: HomeViewProps;
  hasKey: () => boolean;
  footerModelSummary: () => string;
  switchInteractionMode: (mode: InteractionMode) => void;
}

export function HomeFooterStrip(p: HomeFooterStripProps) {
  const { props, hasKey, footerModelSummary, switchInteractionMode } = p;
  const corePerms = () => props.permissions().filter((item) => item.category === "core");
  const coreTotal = () => corePerms().length || 4;
  const coreGranted = () => corePerms().filter((item) => item.status === "granted").length;
  const allCoreOk = () => corePerms().length === 0 || coreGranted() === corePerms().length;
  const voiceReadiness = () => getVoiceReadinessSummary();
  return (
    <View>
      {/* Auto-Update Strip */}
      <If
        when={
          updateState().status === "available" ||
          updateState().status === "downloading" ||
          updateState().status === "ready" ||
          updateState().status === "installing"
        }
      >
        <View
          style={{
            minHeight: 38,
            paddingHorizontal: 16,
            paddingVertical: updateState().status === "downloading" ? 7 : 0,
            backgroundColor: theme().bgSubtleSurface,
            borderTopWidth: 1,
            borderColor: theme().divider,
            justifyContent: "center",
            gap: 6,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}>
              <StatusDot
                color={
                  updateState().status === "ready"
                    ? theme().emerald
                    : updateState().status === "downloading" || updateState().status === "installing"
                      ? theme().amber
                      : theme().emerald
                }
                size={3.5}
                pulse={
                  updateState().status === "downloading" || updateState().status === "installing"
                }
              />
              <Text
                style={{
                  ...TEXT_BASE,
                  flex: 1,
                  fontSize: 11,
                  numberOfLines: 1,
                  color: theme().textSecondary,
                }}
              >
                {updateState().message}
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <If when={updateState().status === "available"}>
                <UIButton
                  label={L("查看详情", "Details")}
                  variant="ghost"
                  size="sm"
                  onPress={() => {
                    playSfx("confirm");
                    openUpdatePrompt();
                  }}
                />
                <UIButton
                  label={
                    updateState().canInstall
                      ? L("立即更新", "Update Now")
                      : L("前往下载", "Download")
                  }
                  variant="primary"
                  size="sm"
                  onPress={() => {
                    playSfx("confirm");
                    if (updateState().canInstall) {
                      void downloadAndPrepareUpdate({
                        restartImmediately: false,
                        openPromptWhenReady: true,
                        silent: false,
                      });
                    } else {
                      void openManualDownloadPage();
                    }
                  }}
                />
              </If>
              <If when={updateState().status === "downloading"}>
                <UIButton
                  label={L("查看进度", "Progress")}
                  variant="secondary"
                  size="sm"
                  onPress={() => {
                    playSfx("confirm");
                    openUpdatePrompt();
                  }}
                />
              </If>
              <If when={updateState().status === "ready"}>
                <UIButton
                  label={L("更新详情", "Details")}
                  variant="secondary"
                  size="sm"
                  onPress={() => {
                    playSfx("confirm");
                    openUpdatePrompt();
                  }}
                />
                <UIButton
                  label={L("重启生效", "Restart")}
                  variant="primary"
                  size="sm"
                  onPress={() => {
                    playSfx("confirm");
                    void applyPreparedUpdateNow();
                  }}
                />
              </If>
            </View>
          </View>
          <If when={updateState().status === "downloading"}>
            <DownloadProgressBar
              progress={updateState().progress}
              indeterminate={updateState().progress <= 0}
              compact
            />
          </If>
        </View>
      </If>

      {/* Active run / pause / error strip */}
      <If when={agentStatus() === "running" || agentStatus() === "paused" || agentStatus() === "error"}>
        <View
          style={{
            height: 40,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 16,
            borderTopWidth: 1,
            borderColor: theme().divider,
            gap: 10,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1 }}>
            <StatusDot
              color={
                agentStatus() === "error"
                  ? theme().rose
                  : agentStatus() === "paused"
                    ? theme().amber
                    : theme().textPrimary
              }
              size={3.5}
              pulse={agentStatus() !== "error"}
            />
            <Text
              style={{
                ...TEXT_BASE,
                flex: 1,
                fontSize: 11.5,
                numberOfLines: 1,
                color: agentStatus() === "error" ? theme().rose : theme().textSecondary,
              }}
            >
              {agentStatusText()}
            </Text>
          </View>

          <View style={{ flexDirection: "row", gap: 6 }}>
            <If when={agentStatus() === "paused"}>
              <UIButton
                label={L("继续", "Resume")}
                variant="primary"
                size="sm"
                onPress={() => void resumeTask()}
              />
            </If>
            <If when={agentStatus() === "error"}>
              <UIButton
                label={L("重试", "Retry")}
                variant="primary"
                size="sm"
                onPress={() => void retryLastTask()}
              />
            </If>
            <If when={agentStatus() !== "error"}>
              <UIButton label={L("停止", "Stop")} variant="danger" size="sm" onPress={stopTask} />
            </If>
          </View>
        </View>
      </If>

      {/* Bottom Footer */}
      <View style={footerBarStyle()}>
        <Button
          onPress={() => {
            playSfx("confirm");
            if (!hasKey()) {
              props.onOpenAgentSettings("model");
            } else if (!isLocalVoiceReady()) {
              props.onOpenAppSettings("audio");
            } else {
              props.onOpenAgentSettings("model");
            }
          }}
          style={{
            height: THEME.controlHeight,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
            paddingHorizontal: 6,
            marginLeft: -4,
            borderRadius: THEME.radiusControl,
            borderCurve: "continuous",
            backgroundColor: "transparent",
            flex: 1,
            minWidth: 0,
            ...TRANSITION_FAST,
          }}
          hoverStyle={{ backgroundColor: theme().bgRowHover }}
        >
          <StatusDot
            color={
              hasKey() && (!isVoiceInteractionMode() || isLocalVoiceReady())
                ? theme().emerald
                : theme().amber
            }
            size={3.5}
            pulse={agentStatus() === "running" || voiceReadiness().downloading}
          />
          <Text
            style={{
              ...TEXT_BASE,
              flex: 1,
              fontSize: 11,
              numberOfLines: 1,
              color: theme().textMuted,
            }}
          >
            {footerModelSummary()}
          </Text>
        </Button>

        <View desktop={{ windowDrag: true }} style={{ width: 6, height: 22 }} />

        <View style={{ flexDirection: "row", alignItems: "center", gap: 2, flexShrink: 0 }}>
          <UIButton
            label={L("轨迹", "History")}
            icon={clockIcon}
            variant="ghost"
            size="md"
            onPress={props.onOpenTrajectories}
          />
          <VerticalDivider />
          <UIButton
            label="Agent"
            icon={sparkIcon}
            iconColor={() => (hasKey() ? theme().iconViolet : theme().amber)}
            variant="ghost"
            size="md"
            tone={() => (hasKey() ? "default" : "amber")}
            onPress={() => props.onOpenAgentSettings("model")}
          />
          <VerticalDivider />
          <UIButton
            label={L(
              `权限 ${coreGranted()}/${coreTotal()}`,
              `Perms ${coreGranted()}/${coreTotal()}`,
            )}
            icon={shieldIcon}
            iconColor={() =>
              allCoreOk() || corePerms().length === 0 ? theme().emerald : theme().amber
            }
            variant="ghost"
            size="md"
            tone={() => (allCoreOk() || corePerms().length === 0 ? "default" : "amber")}
            onPress={props.onOpenPermissions}
          />
          <VerticalDivider />
          <UIButton
            label={L("软件设置", "Settings")}
            icon={slidersIcon}
            iconColor={() => (isLocalVoiceReady() ? theme().textSecondary : theme().amber)}
            variant="ghost"
            size="md"
            tone={() => (isLocalVoiceReady() ? "default" : "amber")}
            onPress={() => props.onOpenAppSettings(isLocalVoiceReady() ? "controls" : "audio")}
          />
        </View>
      </View>
    </View>
  );
}
