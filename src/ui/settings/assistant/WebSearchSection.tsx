import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { L, localizeLabel } from "../../../i18n";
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

export function WebSearchSettingsSection() {
  const activePreset = () =>
    WEB_SEARCH_PRESETS.find((p) => p.id === settings().webSearchPreset) ?? WEB_SEARCH_PRESETS[0];

  const selectPreset = (id: WebSearchPresetId) => {
    void saveSettings({ ...settings(), webSearchPreset: id });
    playSfx("confirm");
  };

  return (
    <View>
      <SettingsGroupHeader
        title={L("联网搜索", "Web Search")}
        icon={linkIcon}
        right={localizeLabel(activePreset().name)}
      />
      <View style={settingsCardStyle()}>
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 11,
            gap: 8,
            borderBottomWidth:
              activePreset().needsKey || activePreset().keyHint || activePreset().needsEndpoint
                ? 1
                : 0,
            borderColor: theme().dividerSoft,
          }}
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Each of={WEB_SEARCH_PRESETS} key={(p) => p.id}>
              {(preset) => (
                <ChoiceChip
                  label={localizeLabel(preset().name)}
                  selected={() => settings().webSearchPreset === preset().id}
                  onPress={() => selectPreset(preset().id)}
                />
              )}
            </Each>
          </View>
        </View>

        <If when={Boolean(activePreset().needsKey || activePreset().keyHint)}>
          <View style={{ paddingHorizontal: 14, paddingVertical: 10, gap: 5 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
              {activePreset().needsKey
                ? L("搜索密钥", "Search API Key")
                : L("搜索密钥（可选）", "Search API Key (Optional)")}
            </Text>
            <Input
              masked
              value={settings().webSearchApiKey}
              placeholder={
                activePreset().keyHint
                  ? localizeLabel(activePreset().keyHint!)
                  : L("输入密钥", "Enter API key")
              }
              onChange={({ value }) =>
                void saveSettings({ ...settings(), webSearchApiKey: value })
              }
              style={inputBoxStyle()}
            />
          </View>
        </If>

        <If when={Boolean(activePreset().needsEndpoint)}>
          <View style={{ paddingHorizontal: 14, paddingVertical: 10, gap: 5 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
              {L("服务地址", "Endpoint URL")}
            </Text>
            <Input
              value={settings().webSearchEndpoint}
              placeholder={
                activePreset().endpointHint
                  ? localizeLabel(activePreset().endpointHint!)
                  : L("输入地址", "Enter endpoint URL")
              }
              onChange={({ value }) =>
                void saveSettings({ ...settings(), webSearchEndpoint: value })
              }
              style={inputBoxStyle()}
            />
          </View>
        </If>
      </View>
    </View>
  );
}
