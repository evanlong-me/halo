import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { layersIcon, linkIcon, refreshIcon, sparkIcon, terminalIcon, trashIcon } from "../../icons";
import { MCP_SERVER_PRESETS, getActiveMcpToolRoutes, importExternalMcpSource, importMcpJsonText, mcpExternalSources, mcpRuntimeStates, mcpServers, removeMcpServer, scanExternalMcpConfigs, setMcpMasterEnabled, syncAllEnabledMcpServers, syncMcpServer, toggleMcpServerEnabled, upsertMcpServer, type McpTransport } from "../../../agent/tools/mcp";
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

export function MemoryCompanionSettingsSection() {
  const newMemoryDraft = signal("");
  const showAllMemories = signal(false);
  const rollbackNotice = signal<string | null>(null);

  const handleAddMemory = async () => {
    const text = newMemoryDraft().trim();
    if (!text) return;
    await saveMemory({ content: text, category: "preference", importance: 4, source: "manual" });
    newMemoryDraft.set("");
    playSfx("confirm");
  };

  const visibleMemories = () => (showAllMemories() ? memories() : memories().slice(0, 6));
  const recentRollbackable = () =>
    evolutionLog().find(
      (e) => !e.rolledBack && (e.kind === "memory_distill" || e.kind === "soul_update"),
    ) ?? null;

  return (
    <View>
      <SettingsGroupHeader
        title="记忆与偏好"
        icon={sparkIcon}
        right={`${memories().length} 条`}
        dotColor={settings().memoryEnabled ? theme().emerald : undefined}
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
            <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>记住我的偏好</Text>
            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
              对话时参考称呼、习惯与近期重点
            </Text>
          </View>
          <PillToggle
            enabled={() => settings().memoryEnabled}
            onPress={() => {
              setMemoryEnabled(!settings().memoryEnabled);
              playSfx("confirm");
            }}
          />
        </View>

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
              自动学习与整理记忆
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
              后台提炼长期偏好 · 可随时撤回
            </Text>
          </View>
          <PillToggle
            enabled={() => settings().autoEvolutionEnabled && settings().memoryAutoExtract}
            onPress={() => {
              const next = !(settings().autoEvolutionEnabled && settings().memoryAutoExtract);
              setAutoEvolutionEnabled(next);
              setMemoryAutoExtract(next);
              playSfx("confirm");
            }}
          />
        </View>

        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 11,
            gap: 8,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
          }}
        >
          <View style={{ flexDirection: "row", gap: 8 }}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>称呼</Text>
              <Input
                value={memoryProfile().preferredName}
                placeholder="如：小林"
                onChange={({ value }) => void updateMemoryProfile({ preferredName: value })}
                style={inputBoxStyle()}
              />
            </View>
            <View style={{ flex: 1.4, gap: 4 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                近期重点
              </Text>
              <Input
                value={memoryProfile().currentFocus}
                placeholder="如：准备季度汇报"
                onChange={({ value }) => void updateMemoryProfile({ currentFocus: value })}
                style={inputBoxStyle()}
              />
            </View>
          </View>
          <View style={{ gap: 4 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>常用偏好</Text>
            <Input
              value={memoryProfile().preferences}
              placeholder="如：结论先行，表达简洁"
              onChange={({ value }) => void updateMemoryProfile({ preferences: value })}
              style={inputBoxStyle()}
            />
          </View>
        </View>

        <View style={{ paddingHorizontal: 14, paddingVertical: 11, gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Input
              value={newMemoryDraft()}
              placeholder="添加一条想让 Halo 记住的内容…"
              onChange={({ value }) => newMemoryDraft.set(value)}
              onSubmit={() => void handleAddMemory()}
              style={{ ...inputBoxStyle(), flex: 1 }}
            />
            <UIButton
              label="添加"
              variant="secondary"
              size="input"
              onPress={() => void handleAddMemory()}
            />
          </View>

          <If when={visibleMemories().length > 0}>
            <View style={{ borderTopWidth: 0.5, borderColor: theme().dividerSoft }}>
              <Each of={visibleMemories()} key={(item) => item.id}>
                {(item) => {
                  const catLabel = () =>
                    MEMORY_CATEGORIES.find((c) => c.id === item().category)?.label ??
                    item().category;
                  return (
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        paddingVertical: 8,
                        borderBottomWidth: 0.5,
                        borderColor: theme().dividerSoft,
                      }}
                    >
                      <View style={{ flex: 1, gap: 2 }}>
                        <Text
                          style={{
                            ...TEXT_BASE,
                            fontSize: 11.5,
                            color: theme().textPrimary,
                            numberOfLines: 2,
                          }}
                        >
                          {item().content}
                        </Text>
                        <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                          {isProtectedMemory(item()) ? `${catLabel()} · 已保护` : catLabel()}
                        </Text>
                      </View>
                      <ChoiceChip
                        label={item().pinned ? "已锁定" : "固定"}
                        selected={() => Boolean(item().pinned)}
                        onPress={() => {
                          playSfx("confirm");
                          void toggleMemoryPin(item().id);
                        }}
                      />
                      <IconButton
                        icon={trashIcon}
                        size="sm"
                        danger
                        onPress={() => {
                          playSfx("confirm");
                          void forgetMemory(item().id);
                        }}
                      />
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>

          <If when={recentRollbackable() !== null || Boolean(rollbackNotice())}>
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
                paddingVertical: 6,
                paddingHorizontal: 10,
                borderRadius: THEME.radiusControl,
                backgroundColor: theme().bgSubtleSurface,
              }}
            >
              <Text
                style={{
                  ...TEXT_BASE,
                  flex: 1,
                  fontSize: 10.5,
                  color: theme().textSecondary,
                  numberOfLines: 1,
                }}
              >
                {rollbackNotice() || recentRollbackable()?.summary || ""}
              </Text>
              <If when={recentRollbackable() !== null}>
                <UIButton
                  label="撤回"
                  variant="ghost"
                  size="sm"
                  onPress={async () => {
                    const target = recentRollbackable();
                    if (!target) return;
                    const res = await rollbackEvolutionEntry(target.id);
                    rollbackNotice.set(res.message);
                    playSfx(res.ok ? "confirm" : "error");
                  }}
                />
              </If>
            </View>
          </If>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              flexWrap: "wrap",
              gap: 6,
            }}
          >
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <UIButton
                label="打开目录"
                variant="secondary"
                size="md"
                onPress={() => void openMemoryFolder()}
              />
              <UIButton
                label="个性设定"
                variant="secondary"
                size="md"
                onPress={() => void openSoulFile()}
              />
              <UIButton
                label="历史归档"
                variant="secondary"
                size="md"
                onPress={() => void openArchiveFolder()}
              />
              <If when={memories().length > 6}>
                <UIButton
                  label={showAllMemories() ? "收起" : `展开全部 (${memories().length})`}
                  variant="secondary"
                  size="md"
                  onPress={() => showAllMemories.set(!showAllMemories())}
                />
              </If>
            </View>
            <If when={memories().length > 0}>
              <UIButton
                label="清空"
                variant="ghost"
                size="md"
                tone={() => "rose"}
                onPress={() => {
                  playSfx("stop");
                  void clearAllMemories();
                }}
              />
            </If>
          </View>
        </View>
      </View>
    </View>
  );
}
