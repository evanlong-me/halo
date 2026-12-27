import { chevronLeftIcon, clockIcon, shieldIcon, slidersIcon, sparkIcon, trayIcon as pointerIcon, volumeIcon, zapIcon } from "../icons";
import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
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
  backToAgentsHome,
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
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "../theme";
import {
  HOME_TRAJECTORY_LIMIT,
  TrajectoryDetailView,
  TrajectoryListSection,
} from "../trajectories";

import { resolveMainHeaderStatus, type HeaderStatusInput, type ResolvedHeaderStatus } from "./header-status";

import { HomeEmptySection } from "./HomeEmptySection";
import { HomeFooterStrip } from "./HomeFooterStrip";

export { resolveMainHeaderStatus, type HeaderStatusInput, type ResolvedHeaderStatus };

export interface MainViewProps {
  permissions: () => PermissionItem[];
  shortcutLabel: () => string;
  onOpenTrajectories: () => void;
  onOpenPermissions: () => void;
  onOpenAgentSettings: (tab?: AgentSettingsTab) => void;
  onOpenAppSettings: (tab?: AppSettingsTab) => void;
}


export function MainView(props: MainViewProps) {
  const controlSlot = () => getControlProvider();
  const hasControlKey = () => hasCredentialsAuth(controlSlot().preset, controlSlot().creds);
  const hasKey = () => hasControlKey();
  const footerModelSummary = () => {
    const modelName = controlSlot().model || controlSlot().preset.shortName;
    if (!isVoiceInteractionMode()) {
      return `${modelName} · 执行模式`;
    }
    const voicePart = isLocalVoiceReady()
      ? getVoiceDialectProfile(settings().localTtsVoice).label
      : "未下载语音包";
    return `${modelName} · 语音 · ${voicePart}`;
  };
  const switchInteractionMode = (nextMode: InteractionMode) => {
    if (settings().interactionMode === nextMode) return;
    setInteractionMode(nextMode);
    if (nextMode === "execution") {
      stopVoiceAll();
      voiceNotice.set(null);
    } else if (!isLocalVoiceReady()) {
      voiceNotice.set({
        ok: false,
        text: "语音模式需先下载离线语音包",
      });
    } else {
      voiceNotice.set(null);
    }
    playSfx("confirm");
  };
  const currentSession = () => activeAgent();

  const corePerms = () => props.permissions().filter((p) => p.category === "core");
  const coreTotal = () => corePerms().length || 4;
  const coreGranted = () => corePerms().filter((p) => p.status === "granted").length;
  const permsLoaded = () => corePerms().length > 0;
  const allCoreOk = () => !permsLoaded() || coreGranted() === corePerms().length;
  const voiceReadiness = () => getVoiceReadinessSummary();
  const bothVoiceHotkeysDisabled = () => !settings().liveToggleEnabled && !settings().pttEnabled;
  const setupStepPermsDone = () => allCoreOk();
  const setupStepKeyDone = () => hasKey();
  const setupStepVoiceDone = () => voiceReadiness().ready;
  const setupCompletedCount = () =>
    (setupStepPermsDone() ? 1 : 0) +
    (setupStepKeyDone() ? 1 : 0) +
    (setupStepVoiceDone() ? 1 : 0);
  const needsOnboarding = () => setupCompletedCount() < 3;
  const nextOnboardingStep = (): "perms" | "key" | "voice" | null => {
    if (!setupStepPermsDone()) return "perms";
    if (!setupStepKeyDone()) return "key";
    if (!setupStepVoiceDone()) return "voice";
    return null;
  };

  const executionFeatureTags = (): string[] => {
    const items = liveTimeline();
    const tags: string[] = [];
    const add = (label: string) => {
      if (!tags.includes(label)) tags.push(label);
    };
    for (const item of items) {
      const t = item.title;
      if (item.kind === "assistant" && t.trim()) add("文字");
      if (item.kind === "tool") {
        if (/(?:circle|圈|标注)/.test(t)) add("画圈");
        if (/(?:line|underline|arrow|highlight|box|划线|画线|下划线|箭头|高亮)/.test(t)) add("画线");
        if (/(?:勾勒|笔触|轻笔|重笔)/.test(t)) add("4D 笔触");
        if (/(?:写字)/.test(t)) add("屏幕文字");
      }
    }
    return tags.slice(0, 4);
  };

  const submitVoicePrompt = (text: string) => {
    const val = text.trim();
    if (!val) return;
    voiceNotice.set(null);
    if (realtimeLiveActive() && injectRealtimeTextTurn(val)) {
      return;
    }
    if (agentStatus() === "running" || agentStatus() === "paused") {
      steerTask(val);
      return;
    }
    void startTask(val, { forceNewTask: true });
  };

  const headerStatus = () => {
    const resolved = resolveMainHeaderStatus({
      realtimeLiveConnecting: realtimeLiveConnecting(),
      realtimeLiveActive: realtimeLiveActive(),
      realtimeLiveStatus: realtimeLiveStatus(),
      realtimeLiveMuted: realtimeLiveMuted(),
      realtimeSessionMode: realtimeSessionMode(),
      realtimePttHolding: realtimePttHolding(),
      realtimePttStandby: realtimePttStandby(),
      pttPressed: pttPressed(),
      pttHotkeyLabel: settings().pttHotkey.label,
      agentStatus: agentStatus(),
      agentStatusText: agentStatusText(),
      voiceNotice: voiceNotice(),
      recentMemoryHint: recentMemoryHint(),
      lastSkillLoadedHint: lastSkillLoadedHint(),
      hasCurrentSession: currentSession() !== null,
    });
    const dotColor =
      resolved.dotTone === "none"
        ? null
        : resolved.dotTone === "emerald"
          ? theme().emerald
          : resolved.dotTone === "amber"
            ? theme().amber
            : resolved.dotTone === "rose"
              ? theme().rose
              : theme().textPrimary;
    return { ...resolved, dotColor };
  };

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      {/* Top Stage */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          height: THEME.headerHeight + 4,
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 16,
          gap: 8,
          borderBottomWidth: 1,
          borderColor: theme().divider,
        }}
      >
        <If when={currentSession() !== null}>
          <Button
            onPress={() => {
              playSfx("back");
              backToAgentsHome();
            }}
            style={{
              height: THEME.controlHeight,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "center",
              gap: 3,
              paddingHorizontal: 8,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: "transparent",
              flexShrink: 0,
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: theme().bgRowHover }}
          >
            <SvgIcon src={chevronLeftIcon} size={13} color={theme().textSecondary} />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>返回</Text>
          </Button>
        </If>

        <If when={currentSession() === null}>
          <SvgIcon src={pointerIcon} size={17} color={theme().textPrimary} />
        </If>

        <View
          style={{
            flex: 1,
            minWidth: 0,
            flexDirection: "row",
            alignItems: "center",
            gap: 6,
          }}
        >
          <If when={Boolean(headerStatus().dotColor)}>
            <StatusDot
              color={headerStatus().dotColor ?? theme().emerald}
              size={3.5}
              pulse={headerStatus().pulse}
            />
          </If>
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: headerStatus().primary === "Halo" ? 14 : 13,
              fontWeight: "600",
              numberOfLines: 1,
              flexShrink: 0,
              color: theme().textPrimary,
            }}
          >
            {headerStatus().primary}
          </Text>
          <If when={Boolean(headerStatus().detail)}>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11.5,
                color: theme().textFaint,
                flexShrink: 0,
              }}
            >
              ·
            </Text>
            <Text
              style={{
                ...TEXT_BASE,
                flex: 1,
                minWidth: 0,
                fontSize: 11.5,
                numberOfLines: 1,
                color:
                  headerStatus().detailTone === "rose"
                    ? theme().rose
                    : headerStatus().detailTone === "amber"
                      ? theme().amber
                      : theme().textMuted,
              }}
            >
              {headerStatus().detail}
            </Text>
          </If>
        </View>

        <SegmentedControl<InteractionMode>
          size="md"
          pill
          width={96}
          silent
          value={() => (isVoiceInteractionMode() ? "voice" : "execution")}
          onChange={(nextMode) => switchInteractionMode(nextMode)}
          options={[
            { value: "execution", label: "执行" },
            { value: "voice", label: "语音" },
          ]}
        />

        <If when={agentStatus() === "running"}>
          <UIButton label="停止" variant="danger" size="md" onPress={stopTask} />
        </If>

        <If
          when={
            agentStatus() !== "running" &&
            (realtimeLiveConnecting() ||
              (realtimeLiveActive() && !(realtimeSessionMode() === "ptt" && realtimePttStandby())))
          }
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <If when={realtimeLiveActive() && realtimeActionRunning()}>
              <UIButton
                label="停操作"
                variant="danger"
                size="md"
                onPress={() => stopRealtimeActionOnly()}
              />
            </If>
            <If when={realtimeLiveActive() && realtimeSessionMode() === "live"}>
              <UIButton
                label={realtimeLiveMuted() ? "取消静音" : "静音"}
                variant={realtimeLiveMuted() ? "danger" : "secondary"}
                size="md"
                onPress={() => {
                  toggleRealtimeMute();
                  playSfx("confirm");
                }}
              />
            </If>
            <UIButton
              label={realtimeLiveConnecting() ? "取消" : "结束"}
              variant={realtimeLiveActive() ? "danger" : "secondary"}
              size="md"
              onPress={() => void stopRealtimeLiveCall()}
            />
          </View>
        </If>

        <If when={headerStatus().showShortcuts}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flexShrink: 0 }}>
            <If when={settings().pttEnabled}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                  按住说话
                </Text>
                <Keycap label={settings().pttHotkey.label} />
              </View>
            </If>

            <If when={settings().pttEnabled && settings().liveToggleEnabled}>
              <VerticalDivider height={11} />
            </If>

            <If when={settings().liveToggleEnabled}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
                <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                  实时对话
                </Text>
                <Keycap label={settings().liveToggleHotkey.label} />
              </View>
            </If>
          </View>
        </If>
      </View>

      {/* Main Content */}
      <Scroll style={{ flex: 1 }}>
        <If when={currentSession() === null}>
          <HomeEmptySection
            props={props}
            controlSlot={controlSlot}
            coreGranted={coreGranted}
            coreTotal={coreTotal}
            voiceReadiness={voiceReadiness}
            bothVoiceHotkeysDisabled={bothVoiceHotkeysDisabled}
            setupStepPermsDone={setupStepPermsDone}
            setupStepKeyDone={setupStepKeyDone}
            setupStepVoiceDone={setupStepVoiceDone}
            setupCompletedCount={setupCompletedCount}
            needsOnboarding={needsOnboarding}
            nextOnboardingStep={nextOnboardingStep}
            executionFeatureTags={executionFeatureTags}
            submitVoicePrompt={submitVoicePrompt}
          />
        </If>

        <If when={currentSession() !== null}>
          <TrajectoryDetailView />
        </If>
      </Scroll>

      <HomeFooterStrip
        props={props}
        hasKey={hasKey}
        footerModelSummary={footerModelSummary}
        switchInteractionMode={switchInteractionMode}
      />
    </View>
  );
}
