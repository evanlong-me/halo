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

export function SkillsAndMcpSettingsSection() {
  const showAllSkills = signal(false);
  const showAddMcp = signal(false);
  const mcpNotice = signal<string | null>(null);
  const newMcpName = signal("");
  const newMcpTransport = signal<McpTransport>("http");
  const newMcpUrl = signal("");
  const newMcpCmd = signal("");
  const newMcpArgs = signal("");
  const pasteJsonMode = signal(false);
  const pasteJsonDraft = signal("");

  const skills = () => getSkillsList();
  const visibleSkills = () => (showAllSkills() ? skills() : skills().slice(0, 6));
  const activeToolsCount = () => getActiveMcpToolRoutes().length;
  const transportOptions: McpTransport[] = ["http", "stdio"];

  const handleAddCustomMcp = async () => {
    const name = newMcpName().trim();
    if (!name) {
      mcpNotice.set("请填写工具名称");
      return;
    }
    if (newMcpTransport() === "http") {
      const url = newMcpUrl().trim();
      if (!/^https?:\/\//i.test(url)) {
        mcpNotice.set("请填写有效的网址");
        return;
      }
      await upsertMcpServer({ id: name, name, transport: "http", enabled: true, url });
    } else {
      const cmd = newMcpCmd().trim();
      if (!cmd) {
        mcpNotice.set("请填写启动命令");
        return;
      }
      const args = newMcpArgs()
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      await upsertMcpServer({
        id: name,
        name,
        transport: "stdio",
        enabled: true,
        command: cmd,
        args,
      });
    }
    newMcpName.set("");
    newMcpUrl.set("");
    newMcpCmd.set("");
    newMcpArgs.set("");
    showAddMcp.set(false);
    mcpNotice.set(`已添加「${name}」`);
    playSfx("confirm");
  };

  const handleImportJson = async () => {
    const res = await importMcpJsonText(pasteJsonDraft());
    if (res.ok) {
      pasteJsonDraft.set("");
      pasteJsonMode.set(false);
      mcpNotice.set(`已导入 ${res.count} 项工具`);
      playSfx("confirm");
    } else {
      mcpNotice.set("配置格式有误，请检查后重试");
    }
  };

  return (
    <View style={{ gap: 16 }}>
      {/* Skills */}
      <View>
        <SettingsGroupHeader
          title="技能"
          icon={layersIcon}
          right={`${getEnabledSkills().length}/${skills().length}`}
          dotColor={settings().skillsEnabled && liveSyncStatus().active ? theme().emerald : undefined}
        />
        <View style={settingsCardStyle()}>
          <View
            style={{
              minHeight: 44,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 14,
              gap: 12,
              borderBottomWidth: 1,
              borderColor: theme().dividerSoft,
            }}
          >
            <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>启用技能</Text>
            <PillToggle
              enabled={() => settings().skillsEnabled}
              onPress={() => {
                setSkillsMasterEnabled(!settings().skillsEnabled);
                playSfx("confirm");
              }}
            />
          </View>

          <View style={{ paddingHorizontal: 14, paddingVertical: 10, gap: 8 }}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <UIButton
                label={skillsLoading() ? "扫描中…" : "重新扫描"}
                variant="secondary"
                size="md"
                onPress={() => {
                  playSfx("confirm");
                  void refreshSkills();
                }}
              />
              <UIButton
                label="打开目录"
                variant="secondary"
                size="md"
                onPress={() => void openHaloSkillsFolder()}
              />
            </View>

            <If when={visibleSkills().length > 0}>
              <View style={{ borderTopWidth: 0.5, borderColor: theme().dividerSoft }}>
                <Each of={visibleSkills()} key={(skill) => skill.id}>
                  {(skill) => (
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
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
                            fontWeight: "500",
                            color: skill().enabled ? theme().textPrimary : theme().textMuted,
                            numberOfLines: 1,
                          }}
                        >
                          {skill().name}
                        </Text>
                        <If when={Boolean(skill().description)}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10.5,
                              color: theme().textMuted,
                              numberOfLines: 1,
                            }}
                          >
                            {skill().description}
                          </Text>
                        </If>
                      </View>
                      <PillToggle
                        size="sm"
                        enabled={() => skill().enabled}
                        onLabel="开"
                        offLabel="关"
                        onPress={() => {
                          toggleSkillEnabled(skill().id);
                          playSfx("confirm");
                        }}
                      />
                    </View>
                  )}
                </Each>
              </View>
            </If>

            <If when={skills().length > 6}>
              <UIButton
                label={showAllSkills() ? "收起" : `查看全部 (${skills().length})`}
                variant="secondary"
                size="md"
                alignSelf="flex-start"
                onPress={() => showAllSkills.set(!showAllSkills())}
              />
            </If>
          </View>
        </View>
      </View>

      {/* External Tools (MCP) */}
      <View>
        <SettingsGroupHeader
          title="扩展工具"
          icon={terminalIcon}
          right={`${activeToolsCount()} 个可用`}
          dotColor={settings().mcpEnabled && liveSyncStatus().active ? theme().emerald : undefined}
        />
        <View style={settingsCardStyle()}>
          <View
            style={{
              minHeight: 44,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 14,
              gap: 12,
              borderBottomWidth: 1,
              borderColor: theme().dividerSoft,
            }}
          >
            <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
              启用扩展工具
            </Text>
            <PillToggle
              enabled={() => settings().mcpEnabled}
              onPress={() => {
                setMcpMasterEnabled(!settings().mcpEnabled);
                playSfx("confirm");
              }}
            />
          </View>

          <View style={{ paddingHorizontal: 14, paddingVertical: 11, gap: 10 }}>
            <View style={{ gap: 6 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>精选</Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Each of={MCP_SERVER_PRESETS} key={(p) => p.id}>
                  {(preset) => {
                    const installed = () => mcpServers().some((s) => s.id === preset().config.id);
                    return (
                      <ChoiceChip
                        label={preset().name}
                        selected={installed}
                        dotColor={() => (installed() ? theme().emerald : null)}
                        onPress={() => {
                          playSfx("confirm");
                          void upsertMcpServer({ ...preset().config }, true);
                          mcpNotice.set(`已添加「${preset().name}」，正在连接…`);
                        }}
                      />
                    );
                  }}
                </Each>
              </View>
            </View>

            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <UIButton
                label={showAddMcp() ? "取消" : "添加工具"}
                variant="secondary"
                size="md"
                onPress={() => {
                  showAddMcp.set(!showAddMcp());
                  pasteJsonMode.set(false);
                }}
              />
              <UIButton
                label="粘贴配置"
                variant="secondary"
                size="md"
                onPress={() => {
                  pasteJsonMode.set(!pasteJsonMode());
                  showAddMcp.set(false);
                }}
              />
              <UIButton
                label="导入已有"
                variant="secondary"
                size="md"
                onPress={async () => {
                  const found = await scanExternalMcpConfigs();
                  mcpNotice.set(
                    found.length === 0
                      ? "未找到本机已有配置"
                      : `找到 ${found.length} 份配置，点击下方导入`,
                  );
                }}
              />
              <UIButton
                label="刷新"
                variant="secondary"
                size="md"
                onPress={() => {
                  playSfx("confirm");
                  void syncAllEnabledMcpServers();
                  mcpNotice.set("正在重新连接…");
                }}
              />
            </View>

            <If when={mcpExternalSources().length > 0}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Each of={mcpExternalSources()} key={(s) => s.path}>
                  {(src) => (
                    <ChoiceChip
                      label={`导入 ${src().source} (${Object.keys(src().servers).length})`}
                      selected={() => false}
                      onPress={async () => {
                        const n = await importExternalMcpSource(src());
                        mcpNotice.set(
                          n > 0 ? `已导入 ${n} 项工具` : `${src().source} 的工具均已添加`,
                        );
                        playSfx("confirm");
                      }}
                    />
                  )}
                </Each>
              </View>
            </If>

            <If when={showAddMcp()}>
              <View
                style={{
                  padding: 10,
                  borderRadius: THEME.radiusRow,
                  borderCurve: "continuous",
                  backgroundColor: theme().bgSubtleSurface,
                  borderWidth: 0.5,
                  borderColor: theme().dividerSoft,
                  gap: 8,
                }}
              >
                <SegmentedControl<McpTransport>
                  size="md"
                  width={176}
                  value={() => newMcpTransport()}
                  onChange={(t) => newMcpTransport.set(t)}
                  options={transportOptions.map((t) => ({
                    value: t,
                    label: t === "http" ? "在线地址" : "本地命令",
                  }))}
                />
                <Input
                  value={newMcpName()}
                  placeholder="名称"
                  onChange={({ value }) => newMcpName.set(value)}
                  style={inputBoxStyle()}
                />
                <If when={newMcpTransport() === "http"}>
                  <Input
                    value={newMcpUrl()}
                    placeholder="服务地址（https:// 开头）"
                    onChange={({ value }) => newMcpUrl.set(value)}
                    style={inputBoxStyle()}
                  />
                </If>
                <If when={newMcpTransport() === "stdio"}>
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    <Input
                      value={newMcpCmd()}
                      placeholder="命令"
                      onChange={({ value }) => newMcpCmd.set(value)}
                      style={{ ...inputBoxStyle(), flex: 1 }}
                    />
                    <Input
                      value={newMcpArgs()}
                      placeholder="启动参数（空格分隔）"
                      onChange={({ value }) => newMcpArgs.set(value)}
                      style={{ ...inputBoxStyle(), flex: 2 }}
                    />
                  </View>
                </If>
                <UIButton
                  label="保存并连接"
                  variant="primary"
                  size="md"
                  alignSelf="flex-end"
                  onPress={() => void handleAddCustomMcp()}
                />
              </View>
            </If>

            <If when={pasteJsonMode()}>
              <View
                style={{
                  padding: 10,
                  borderRadius: THEME.radiusRow,
                  borderCurve: "continuous",
                  backgroundColor: theme().bgSubtleSurface,
                  borderWidth: 0.5,
                  borderColor: theme().dividerSoft,
                  gap: 8,
                }}
              >
                <Input
                  value={pasteJsonDraft()}
                  placeholder="粘贴工具配置内容…"
                  onChange={({ value }) => pasteJsonDraft.set(value)}
                  style={inputBoxStyle()}
                />
                <UIButton
                  label="导入"
                  variant="primary"
                  size="md"
                  alignSelf="flex-end"
                  onPress={() => void handleImportJson()}
                />
              </View>
            </If>

            <If when={Boolean(mcpNotice())}>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                {mcpNotice() ?? ""}
              </Text>
            </If>

            <If when={mcpServers().length > 0}>
              <View style={{ borderTopWidth: 0.5, borderColor: theme().dividerSoft }}>
                <Each of={mcpServers()} key={(srv) => srv.id}>
                  {(srv) => {
                    const rt = () => mcpRuntimeStates()[srv().id];
                    const dotColor = () => {
                      if (!srv().enabled) return theme().textFaint;
                      const st = rt()?.status;
                      if (st === "connected") return theme().emerald;
                      if (st === "connecting") return theme().amber;
                      if (st === "error") return theme().rose;
                      return theme().textFaint;
                    };
                    const statusLabel = () => {
                      if (!srv().enabled) return "已关闭";
                      const st = rt();
                      if (!st || st.status === "idle") return "未连接";
                      if (st.status === "connecting") return "连接中…";
                      if (st.status === "connected") return `${st.tools.length} 项`;
                      return "连接失败";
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
                        <View style={{ flex: 1, flexDirection: "row", alignItems: "center", gap: 7 }}>
                          <StatusDot
                            color={dotColor()}
                            size={3.5}
                            pulse={rt()?.status === "connecting"}
                          />
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 11.5,
                              fontWeight: "500",
                              color: theme().textPrimary,
                              numberOfLines: 1,
                            }}
                          >
                            {srv().name}
                          </Text>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10.5,
                              fontVariant: ["tabular-nums"],
                              color:
                                rt()?.status === "error" && srv().enabled
                                  ? theme().rose
                                  : theme().textFaint,
                            }}
                          >
                            {statusLabel()}
                          </Text>
                        </View>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                          <IconButton
                            icon={refreshIcon}
                            size="sm"
                            onPress={() => void syncMcpServer(srv())}
                          />
                          <PillToggle
                            size="sm"
                            enabled={() => srv().enabled}
                            onLabel="开"
                            offLabel="关"
                            onPress={() => {
                              playSfx("confirm");
                              void toggleMcpServerEnabled(srv().id);
                            }}
                          />
                          <IconButton
                            icon={trashIcon}
                            size="sm"
                            danger
                            onPress={() => {
                              playSfx("stop");
                              void removeMcpServer(srv().id);
                            }}
                          />
                        </View>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </If>
          </View>
        </View>
      </View>
    </View>
  );
}
