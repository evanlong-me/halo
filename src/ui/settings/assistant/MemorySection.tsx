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
        title={L("记忆与偏好", "Memory & Preferences")}
        icon={sparkIcon}
        right={L(`${memories().length} 条`, `${memories().length} items`)}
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
            <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
              {L("记住我的偏好", "Remember my preferences")}
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
              {L(
                "对话时参考称呼、习惯与近期重点",
                "Uses your name, habits, and current focus in conversations",
              )}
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
              {L("自动学习与整理记忆", "Auto-learn & distill memories")}
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
              {L("后台提炼长期偏好 · 可随时撤回", "Extracts long-term preferences in background · reversible")}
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
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                {L("称呼", "Preferred Name")}
              </Text>
              <Input
                value={memoryProfile().preferredName}
                placeholder={L("如：小林", "e.g. Alex")}
                onChange={({ value }) => void updateMemoryProfile({ preferredName: value })}
                style={inputBoxStyle()}
              />
            </View>
            <View style={{ flex: 1.4, gap: 4 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                {L("近期重点", "Current Focus")}
              </Text>
              <Input
                value={memoryProfile().currentFocus}
                placeholder={L("如：准备季度汇报", "e.g. Q1 launch deck")}
                onChange={({ value }) => void updateMemoryProfile({ currentFocus: value })}
                style={inputBoxStyle()}
              />
            </View>
          </View>
          <View style={{ gap: 4 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
              {L("常用偏好", "Preferences")}
            </Text>
            <Input
              value={memoryProfile().preferences}
              placeholder={L("如：结论先行，表达简洁", "e.g. Be concise and lead with conclusions")}
              onChange={({ value }) => void updateMemoryProfile({ preferences: value })}
              style={inputBoxStyle()}
            />
          </View>
        </View>

        <View style={{ paddingHorizontal: 14, paddingVertical: 11, gap: 10 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Input
              value={newMemoryDraft()}
              placeholder={L("添加一条想让 Halo 记住的内容…", "Add something for Halo to remember…")}
              onChange={({ value }) => newMemoryDraft.set(value)}
              onSubmit={() => void handleAddMemory()}
              style={{ ...inputBoxStyle(), flex: 1 }}
            />
            <UIButton
              label={L("添加", "Add")}
              variant="secondary"
              size="input"
              onPress={() => void handleAddMemory()}
            />
          </View>

          <If when={visibleMemories().length > 0}>
            <View style={{ borderTopWidth: 0.5, borderColor: theme().dividerSoft }}>
              <Each of={visibleMemories()} key={(item) => item.id}>
                {(item) => {
                  const catLabel = () => {
                    const raw =
                      MEMORY_CATEGORIES.find((c) => c.id === item().category)?.label ??
                      item().category;
                    return localizeLabel(raw);
                  };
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
                          {isProtectedMemory(item())
                            ? L(`${catLabel()} · 已保护`, `${catLabel()} · Protected`)
                            : catLabel()}
                        </Text>
                      </View>
                      <ChoiceChip
                        label={item().pinned ? L("已锁定", "Pinned") : L("固定", "Pin")}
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
                  label={L("撤回", "Undo")}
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
                label={L("打开目录", "Open Folder")}
                variant="secondary"
                size="md"
                onPress={() => void openMemoryFolder()}
              />
              <UIButton
                label={L("个性设定", "SOUL.md")}
                variant="secondary"
                size="md"
                onPress={() => void openSoulFile()}
              />
              <UIButton
                label={L("历史归档", "Archive")}
                variant="secondary"
                size="md"
                onPress={() => void openArchiveFolder()}
              />
              <If when={memories().length > 6}>
                <UIButton
                  label={
                    showAllMemories()
                      ? L("收起", "Collapse")
                      : L(`展开全部 (${memories().length})`, `Show all (${memories().length})`)
                  }
                  variant="secondary"
                  size="md"
                  onPress={() => showAllMemories.set(!showAllMemories())}
                />
              </If>
            </View>
            <If when={memories().length > 0}>
              <UIButton
                label={L("清空", "Clear All")}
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
