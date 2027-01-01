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

export function KnowledgeAndProactiveSettingsSection() {
  const newDirDraft = signal("");
  const totalNotes = () => knowledgeNotes().length + externalKnowledgeNotes().length;

  const handleAddExternalDir = () => {
    const dir = newDirDraft().trim();
    if (!dir) return;
    const next = [...settings().knowledgeExternalDirs, dir];
    setKnowledgeExternalDirs(next);
    newDirDraft.set("");
    void scanExternalKnowledgeDirs(next);
    playSfx("confirm");
  };

  const handleRemoveExternalDir = (dir: string) => {
    const next = settings().knowledgeExternalDirs.filter((d) => d !== dir);
    setKnowledgeExternalDirs(next);
    void scanExternalKnowledgeDirs(next);
    playSfx("confirm");
  };

  return (
    <View style={{ gap: 16 }}>
      {/* Personal Knowledge Base */}
      <View>
        <SettingsGroupHeader
          title={L("个人知识库", "Local Knowledge Base")}
          icon={layersIcon}
          right={L(`${totalNotes()} 篇`, `${totalNotes()} notes`)}
          dotColor={settings().knowledgeEnabled ? theme().emerald : undefined}
        />
        <View style={settingsCardStyle()}>
          <View
            style={{
              minHeight: 48,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 14,
              paddingVertical: 8,
              gap: 10,
              borderBottomWidth: 1,
              borderColor: theme().dividerSoft,
            }}
          >
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                {L("启用个人知识库", "Enable Local Knowledge Base")}
              </Text>
              <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                {L(
                  "沉淀笔记 · 支持只读关联本地 Markdown 目录",
                  "Plain-text notes · read-only mounting for Obsidian or Markdown folders",
                )}
              </Text>
            </View>
            <PillToggle
              enabled={() => settings().knowledgeEnabled}
              onPress={() => {
                setKnowledgeEnabled(!settings().knowledgeEnabled);
                playSfx("confirm");
              }}
            />
          </View>

          <View style={{ paddingHorizontal: 14, paddingVertical: 11, gap: 10 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <UIButton
                label={L("打开目录", "Open Folder")}
                variant="secondary"
                size="md"
                onPress={() => void openKnowledgeFolder()}
              />
              <If when={settings().knowledgeExternalDirs.length > 0}>
                <UIButton
                  label={knowledgeScanningExternal() ? L("扫描中…", "Scanning…") : L("重新扫描", "Rescan")}
                  variant="secondary"
                  size="md"
                  onPress={() => {
                    playSfx("confirm");
                    void scanExternalKnowledgeDirs(settings().knowledgeExternalDirs);
                  }}
                />
              </If>
            </View>

            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <Input
                value={newDirDraft()}
                placeholder={L("添加本地笔记目录（只读）", "Add a local notes folder (read-only)")}
                onChange={({ value }) => newDirDraft.set(value)}
                onSubmit={handleAddExternalDir}
                style={{ ...inputBoxStyle(), flex: 1 }}
              />
              <UIButton
                label={L("添加", "Add")}
                variant="secondary"
                size="input"
                onPress={handleAddExternalDir}
              />
            </View>

            <If when={settings().knowledgeExternalDirs.length > 0}>
              <View style={{ borderTopWidth: 0.5, borderColor: theme().dividerSoft }}>
                <Each of={settings().knowledgeExternalDirs} key={(d) => d}>
                  {(dir) => (
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        paddingVertical: 7,
                        borderBottomWidth: 0.5,
                        borderColor: theme().dividerSoft,
                      }}
                    >
                      <Text
                        style={{
                          ...TEXT_BASE,
                          flex: 1,
                          fontSize: 11,
                          color: theme().textSecondary,
                          numberOfLines: 1,
                        }}
                      >
                        {L(`${dir()} · 仅读取`, `${dir()} · read-only`)}
                      </Text>
                      <IconButton
                        icon={trashIcon}
                        size="sm"
                        danger
                        onPress={() => handleRemoveExternalDir(dir())}
                      />
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </View>
        </View>
      </View>
    </View>
  );
}
