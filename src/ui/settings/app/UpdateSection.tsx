import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { L } from "../../../i18n";
import { layersIcon, linkIcon, refreshIcon, sparkIcon, terminalIcon, trashIcon } from "../../icons";
import { getActiveMcpToolRoutes, importExternalMcpSource, importMcpJsonText, mcpExternalSources, mcpRuntimeStates, mcpServers, removeMcpServer, scanExternalMcpConfigs, setMcpMasterEnabled, syncAllEnabledMcpServers, syncMcpServer, toggleMcpServerEnabled, upsertMcpServer, type McpTransport } from "../../../agent/tools/mcp";
import { evolutionLog, rollbackEvolutionEntry, type EvolutionLogEntry } from "../../../agent/memory/evolution";
import { externalKnowledgeNotes, knowledgeNotes, knowledgeScanningExternal, openKnowledgeFolder, scanExternalKnowledgeDirs } from "../../../agent/memory/knowledge";
import { MEMORY_CATEGORIES, clearAllMemories, forgetMemory, isProtectedMemory, memories, memoryProfile, openArchiveFolder, openMemoryFolder, openSoulFile, saveMemory, setMemoryAutoExtract, setMemoryEnabled, toggleMemoryPin, updateMemoryProfile, type MemoryCategory } from "../../../agent/memory";
import { playSfx } from "../../../agent/voice/sfx";
import { getEnabledSkills, getSkillsList, openHaloSkillsFolder, refreshSkills, setSkillsMasterEnabled, skillsLoading, toggleSkillEnabled } from "../../../agent/tools/skills";
import { liveSyncStatus } from "../../../agent/memory/live-sync";
import { applyPreparedUpdateNow, cancelActiveDownload, checkForHaloUpdates, downloadAndPrepareUpdate, getCurrentVersionSummary, openManualDownloadPage, openUpdatePrompt, setAutoUpdateEnabled, updateState } from "../../../agent/system/updater";
import { WEB_SEARCH_PRESETS } from "../../../agent/tools/web";
import { inspectSystemProxy, testNetworkConnectivity, validateProxyUrl } from "../../../llm/auth/network";
import { DEFAULT_NETWORK_CONFIG, saveSettings, setAutoEvolutionEnabled, setKnowledgeEnabled, setKnowledgeExternalDirs, setNetworkConfig, settings, type NetworkProxyMode, type WebSearchPresetId } from "../../../llm/providers";
import type { SystemProxyInfo } from "../../../native";
import { ChoiceChip, DownloadProgressBar, IconButton, inputBoxStyle, PillToggle, SegmentedControl, settingsCardStyle, SettingsGroupHeader, StatusDot, UIButton } from "../../primitives";
import { TEXT_BASE, THEME, theme } from "../../theme";

export function UpdateSettingsSection() {
  const ver = () => getCurrentVersionSummary();
  const st = () => updateState();
  const pushHint = () => {
    if (!settings().autoUpdateEnabled) {
      return L("已关闭自动检查与下载", "Automatic checks and downloads disabled");
    }
    if (st().pushStatus === "connected") {
      return L("已连接 · 新版本后台静默下载", "Connected · downloads updates silently in background");
    }
    if (st().pushStatus === "connecting") {
      return L("连接更新服务中…", "Connecting to update service…");
    }
    return L(
      "自动检测新版本 · 后台下载就绪后提示",
      "Checks automatically · notifies when ready to restart",
    );
  };

  return (
    <View>
      <SettingsGroupHeader
        title={L("版本更新", "Updates")}
        icon={refreshIcon}
        right={ver().displayVersion}
        dotColor={
          st().status === "ready" || st().status === "available"
            ? theme().emerald
            : st().status === "error"
              ? theme().rose
              : settings().autoUpdateEnabled && st().pushStatus === "connected"
                ? theme().emerald
                : undefined
        }
      />
      <View style={settingsCardStyle()}>
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 11,
            gap: 8,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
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
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                {st().status === "idle" && st().message === "已是最新版本"
                  ? L("已是最新版本", "Up to date")
                  : st().message}
              </Text>
              <If when={Boolean(st().detail)}>
                <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                  {st().detail ?? ""}
                </Text>
              </If>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <If when={st().status === "available"}>
                <UIButton
                  label={st().canInstall ? L("立即更新", "Update Now") : L("前往下载", "Download")}
                  variant="primary"
                  size="md"
                  onPress={() => {
                    playSfx("confirm");
                    if (st().canInstall) {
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
              <If when={st().status === "downloading"}>
                <UIButton
                  label={L("取消", "Cancel")}
                  variant="danger"
                  size="md"
                  onPress={() => {
                    playSfx("stop");
                    cancelActiveDownload();
                  }}
                />
              </If>
              <If when={st().status === "ready"}>
                <UIButton
                  label={L("更新详情", "Details")}
                  variant="secondary"
                  size="md"
                  onPress={() => {
                    playSfx("confirm");
                    openUpdatePrompt();
                  }}
                />
                <UIButton
                  label={L("重启生效", "Restart")}
                  variant="primary"
                  size="md"
                  onPress={() => {
                    playSfx("confirm");
                    void applyPreparedUpdateNow();
                  }}
                />
              </If>
              <UIButton
                label={st().status === "checking" ? L("检查中…", "Checking…") : L("检查更新", "Check Now")}
                variant="secondary"
                size="md"
                disabled={() =>
                  st().status === "checking" ||
                  st().status === "downloading" ||
                  st().status === "installing"
                }
                onPress={() => {
                  playSfx("confirm");
                  void checkForHaloUpdates({ quiet: false, reason: "manual" });
                }}
              />
            </View>
          </View>

          <If when={st().status === "downloading"}>
            <DownloadProgressBar
              progress={st().progress}
              indeterminate={st().progress <= 0}
            />
          </If>

          <If when={Boolean(st().notes) && (st().status === "available" || st().status === "ready")}>
            <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
              {st().notes ?? ""}
            </Text>
          </If>
        </View>

        <View
          style={{
            minHeight: 50,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 8,
            gap: 10,
          }}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
              {L("自动检查并下载更新", "Automatically check & download updates")}
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
              {pushHint()}
            </Text>
          </View>
          <PillToggle
            enabled={() => settings().autoUpdateEnabled}
            onPress={() => {
              setAutoUpdateEnabled(!settings().autoUpdateEnabled);
              playSfx("confirm");
            }}
          />
        </View>
      </View>
    </View>
  );
}

const NETWORK_MODE_OPTIONS: Array<{ id: NetworkProxyMode; label: string }> = [
  { id: "system", label: "跟随系统" },
  { id: "direct", label: "直连" },
  { id: "custom", label: "自定义代理" },
];
