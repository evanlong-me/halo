import { signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import downloadIcon from "../../assets/icons/download.svg";
import folderIcon from "../../assets/icons/folder.svg";
import layersIcon from "../../assets/icons/layers.svg";
import linkIcon from "../../assets/icons/link.svg";
import refreshIcon from "../../assets/icons/refresh.svg";
import sparkIcon from "../../assets/icons/spark.svg";
import trashIcon from "../../assets/icons/trash.svg";
import {
  MCP_SERVER_PRESETS,
  getActiveMcpToolRoutes,
  importExternalMcpSource,
  importMcpJsonText,
  mcpExternalSources,
  mcpRuntimeStates,
  mcpServers,
  removeMcpServer,
  scanExternalMcpConfigs,
  setMcpMasterEnabled,
  syncAllEnabledMcpServers,
  syncMcpServer,
  toggleMcpServerEnabled,
  upsertMcpServer,
  type McpTransport,
} from "../agent/mcp";
import {
  MEMORY_CATEGORIES,
  clearAllMemories,
  forgetMemory,
  memories,
  memoryProfile,
  openMemoryFolder,
  saveMemory,
  setCompanionStyle,
  setMemoryAutoExtract,
  setMemoryEnabled,
  updateMemoryProfile,
} from "../agent/memory";
import { playSfx } from "../agent/sfx";
import {
  getEnabledSkills,
  getSkillsList,
  openHaloSkillsFolder,
  refreshSkills,
  setSkillsMasterEnabled,
  skillsLoading,
  toggleSkillEnabled,
} from "../agent/skills";
import {
  applyPreparedUpdateNow,
  checkForHaloUpdates,
  downloadAndPrepareUpdate,
  getCurrentVersionSummary,
  setAutoUpdateEnabled,
  updateState,
} from "../agent/updater";
import { WEB_SEARCH_PRESETS } from "../agent/web";
import {
  saveSettings,
  settings,
  type CompanionStyle,
  type WebSearchPresetId,
} from "../llm/providers";
import { HairlineProgress, StatusDot, SvgIcon } from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "./theme";

const cardStyle = () => ({
  borderRadius: THEME.radiusRow + 3,
  borderCurve: "continuous" as const,
  backgroundColor: theme().bgSubtleSurface,
  borderWidth: 0.5,
  borderColor: theme().divider,
  overflow: "hidden" as const,
});

const inputBoxStyle = () => ({
  ...TEXT_BASE,
  fontSize: 11.5,
  color: theme().textPrimary,
  backgroundColor: theme().bgPillSubtle,
  borderRadius: THEME.radiusControl,
  paddingHorizontal: 9,
  paddingVertical: 6,
});

function SectionHeader(props: { title: string; right?: string; dotColor?: string }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 4,
        paddingBottom: 6,
      }}
    >
      <Text
        style={{
          ...TEXT_BASE,
          fontSize: 11,
          fontWeight: "600",
          color: theme().textMuted,
        }}
      >
        {props.title}
      </Text>
      <If when={Boolean(props.right)}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
          <If when={Boolean(props.dotColor)}>
            <StatusDot color={props.dotColor ?? theme().textMuted} size={4.5} />
          </If>
          <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
            {props.right ?? ""}
          </Text>
        </View>
      </If>
    </View>
  );
}

function PillToggle(props: {
  enabled: () => boolean;
  onPress: () => void;
  onLabel?: string;
  offLabel?: string;
}) {
  return (
    <Button
      onPress={props.onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 8,
        paddingVertical: 3.5,
        borderRadius: THEME.radiusControl,
        borderCurve: "continuous",
        backgroundColor: "transparent",
        ...TRANSITION_FAST,
      }}
      hoverStyle={{ backgroundColor: theme().bgRowHover }}
    >
      <StatusDot color={props.enabled() ? theme().emerald : theme().textMuted} size={4.5} />
      <Text
        style={{
          ...TEXT_BASE,
          fontSize: 11,
          color: props.enabled() ? theme().textPrimary : theme().textMuted,
        }}
      >
        {props.enabled() ? (props.onLabel ?? "已开启") : (props.offLabel ?? "已关闭")}
      </Text>
    </Button>
  );
}

export function UpdateSettingsSection() {
  const ver = () => getCurrentVersionSummary();
  const st = () => updateState();

  return (
    <View>
      <SectionHeader
        title="自动更新推送"
        right={ver().displayVersion}
        dotColor={
          st().status === "ready" || st().status === "available"
            ? theme().emerald
            : st().status === "error"
              ? theme().rose
              : theme().textMuted
        }
      />
      <View style={cardStyle()}>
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
              <Text style={{ ...TEXT_BASE, fontSize: 12, fontWeight: "500", color: theme().textPrimary }}>
                {st().message}
              </Text>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                热更新包（.nshpkg）不改动 Halo.app 本体，升级后 100% 保留全部 macOS 系统权限
              </Text>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
              <If when={st().status === "available"}>
                <Button
                  onPress={() => {
                    playSfx("confirm");
                    void downloadAndPrepareUpdate(true);
                  }}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: THEME.radiusControl,
                    borderCurve: "continuous",
                    backgroundColor: theme().ctaBg,
                  }}
                >
                  <Text style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "600", color: theme().ctaText }}>
                    下载并更新
                  </Text>
                </Button>
              </If>
              <If when={st().status === "ready"}>
                <Button
                  onPress={() => {
                    playSfx("confirm");
                    void applyPreparedUpdateNow();
                  }}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 5,
                    borderRadius: THEME.radiusControl,
                    borderCurve: "continuous",
                    backgroundColor: theme().ctaBg,
                  }}
                >
                  <Text style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "600", color: theme().ctaText }}>
                    重启生效
                  </Text>
                </Button>
              </If>
              <Button
                disabled={st().status === "checking" || st().status === "downloading"}
                onPress={() => {
                  playSfx("confirm");
                  void checkForHaloUpdates({ quiet: false });
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 9,
                  paddingVertical: 5,
                  borderRadius: THEME.radiusControl,
                  borderCurve: "continuous",
                  backgroundColor: theme().bgPillSubtle,
                  ...TRANSITION_FAST,
                }}
                hoverStyle={{ backgroundColor: theme().bgPillActive }}
              >
                <SvgIcon src={downloadIcon} size={11} color={theme().textSecondary} />
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textPrimary }}>
                  {st().status === "checking" ? "检查中…" : "检查更新"}
                </Text>
              </Button>
            </View>
          </View>

          <If when={st().status === "downloading"}>
            <HairlineProgress
              total={12}
              filled={Math.max(1, Math.round(st().progress * 12))}
              color={theme().emerald}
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
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 10,
          }}
        >
          <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
            启动时静默检测并预下载热更新
          </Text>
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

export function WebSearchSettingsSection() {
  const activePreset = () =>
    WEB_SEARCH_PRESETS.find((p) => p.id === settings().webSearchPreset) ?? WEB_SEARCH_PRESETS[0];

  const selectPreset = (id: WebSearchPresetId) => {
    void saveSettings({ ...settings(), webSearchPreset: id });
    playSfx("confirm");
  };

  return (
    <View>
      <SectionHeader
        title="Agent 网络搜索引擎"
        right={`${activePreset().name} · ${activePreset().badge}`}
        dotColor={theme().emerald}
      />
      <View style={cardStyle()}>
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 11,
            gap: 8,
            borderBottomWidth:
              activePreset().needsKey || activePreset().keyHint || activePreset().needsEndpoint ? 1 : 0,
            borderColor: theme().dividerSoft,
          }}
        >
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Each of={WEB_SEARCH_PRESETS} key={(p) => p.id}>
              {(preset) => {
                const selected = () => settings().webSearchPreset === preset().id;
                return (
                  <Button
                    onPress={() => selectPreset(preset().id)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 5,
                      paddingHorizontal: 9,
                      paddingVertical: 5,
                      borderRadius: THEME.radiusControl,
                      borderCurve: "continuous",
                      backgroundColor: selected() ? theme().bgPillActive : theme().bgPillSubtle,
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: theme().bgPillActive }}
                  >
                    <If when={selected()}>
                      <StatusDot color={theme().emerald} size={4.5} />
                    </If>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 11,
                        fontWeight: selected() ? "600" : "400",
                        color: selected() ? theme().textPrimary : theme().textSecondary,
                      }}
                    >
                      {preset().name}
                    </Text>
                  </Button>
                );
              }}
            </Each>
          </View>
          <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
            {activePreset().description}
          </Text>
        </View>

        <If when={Boolean(activePreset().needsKey || activePreset().keyHint)}>
          <View style={{ paddingHorizontal: 14, paddingVertical: 10, gap: 5 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
              {activePreset().needsKey ? "搜索 API Key" : "搜索 API Key（可选，留空走免费额度）"}
            </Text>
            <Input
              masked
              value={settings().webSearchApiKey}
              placeholder={activePreset().keyHint ?? "API Key"}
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
              SearXNG 实例地址
            </Text>
            <Input
              value={settings().webSearchEndpoint}
              placeholder={activePreset().endpointHint ?? "http://127.0.0.1:8080"}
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

export function MemoryCompanionSettingsSection() {
  const newMemoryDraft = signal("");
  const showAllMemories = signal(false);

  const toneOptions: { id: CompanionStyle; label: string }[] = [
    { id: "warm", label: "温暖陪伴" },
    { id: "balanced", label: "自然默契" },
    { id: "concise", label: "干脆利落" },
  ];

  const handleAddMemory = async () => {
    const text = newMemoryDraft().trim();
    if (!text) return;
    await saveMemory({ content: text, category: "preference", importance: 4, source: "manual" });
    newMemoryDraft.set("");
    playSfx("confirm");
  };

  const visibleMemories = () => (showAllMemories() ? memories() : memories().slice(0, 6));

  return (
    <View>
      <SectionHeader
        title="长期记忆与陪伴感"
        right={`${memories().length} 条本地记忆 · ~/.halo/memory`}
        dotColor={settings().memoryEnabled ? theme().emerald : theme().textMuted}
      />
      <View style={cardStyle()}>
        {/* Switches */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 10,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            <SvgIcon src={sparkIcon} size={12} color={theme().textMuted} />
            <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
              启用双层长期记忆系统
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
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 10,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
          }}
        >
          <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
            对话后后台静默沉淀新记忆
          </Text>
          <PillToggle
            enabled={() => settings().memoryAutoExtract}
            onPress={() => {
              setMemoryAutoExtract(!settings().memoryAutoExtract);
              playSfx("confirm");
            }}
          />
        </View>

        {/* Companion style */}
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 10,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
          }}
        >
          <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>陪伴语气</Text>
          <View style={{ flexDirection: "row", gap: 5 }}>
            <Each of={toneOptions} key={(opt) => opt.id}>
              {(opt) => {
                const active = () => settings().companionStyle === opt().id;
                return (
                  <Button
                    onPress={() => {
                      setCompanionStyle(opt().id);
                      playSfx("confirm");
                    }}
                    style={{
                      paddingHorizontal: 8,
                      paddingVertical: 4,
                      borderRadius: THEME.radiusControl,
                      borderCurve: "continuous",
                      backgroundColor: active() ? theme().bgPillActive : theme().bgPillSubtle,
                    }}
                  >
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 10.5,
                        fontWeight: active() ? "600" : "400",
                        color: active() ? theme().textPrimary : theme().textSecondary,
                      }}
                    >
                      {opt().label}
                    </Text>
                  </Button>
                );
              }}
            </Each>
          </View>
        </View>

        {/* Core Profile quick fields */}
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 10,
            gap: 8,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
          }}
        >
          <View style={{ flexDirection: "row", gap: 8 }}>
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                Halo 怎么称呼你
              </Text>
              <Input
                value={memoryProfile().preferredName}
                placeholder="例如 Evan / 老板 / 小林"
                onChange={({ value }) => void updateMemoryProfile({ preferredName: value })}
                style={inputBoxStyle()}
              />
            </View>
            <View style={{ flex: 1.4, gap: 4 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                近期在忙什么
              </Text>
              <Input
                value={memoryProfile().currentFocus}
                placeholder="例如 推进 Halo 发布 / 准备演讲"
                onChange={({ value }) => void updateMemoryProfile({ currentFocus: value })}
                style={inputBoxStyle()}
              />
            </View>
          </View>
          <View style={{ gap: 4 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
              常驻偏好（Halo 每次对话都会牢记）
            </Text>
            <Input
              value={memoryProfile().preferences}
              placeholder="例如 回答直接给结论、喜欢简洁极简风格、代码优先 TypeScript"
              onChange={({ value }) => void updateMemoryProfile({ preferences: value })}
              style={inputBoxStyle()}
            />
          </View>
        </View>

        {/* Manual memory entry + list */}
        <View style={{ paddingHorizontal: 14, paddingVertical: 10, gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Input
              value={newMemoryDraft()}
              placeholder="手动告诉 Halo 一件要记住的事…"
              onChange={({ value }) => newMemoryDraft.set(value)}
              onSubmit={() => void handleAddMemory()}
              style={{ ...inputBoxStyle(), flex: 1 }}
            />
            <Button
              onPress={() => void handleAddMemory()}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: THEME.radiusControl,
                borderCurve: "continuous",
                backgroundColor: theme().bgPillActive,
              }}
            >
              <Text style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "500", color: theme().textPrimary }}>
                记住
              </Text>
            </Button>
          </View>

          <If when={visibleMemories().length > 0}>
            <View style={{ gap: 5 }}>
              <Each of={visibleMemories()} key={(item) => item.id}>
                {(item) => {
                  const catLabel = () =>
                    MEMORY_CATEGORIES.find((c) => c.id === item().category)?.label ?? item().category;
                  return (
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        paddingHorizontal: 9,
                        paddingVertical: 6,
                        borderRadius: THEME.radiusControl,
                        backgroundColor: theme().bgPillSubtle,
                      }}
                    >
                      <View style={{ flex: 1, gap: 1 }}>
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
                          {`${catLabel()} · ★${item().importance}`}
                        </Text>
                      </View>
                      <Button
                        onPress={() => {
                          playSfx("confirm");
                          void forgetMemory(item().id);
                        }}
                        style={{
                          padding: 5,
                          borderRadius: 6,
                          backgroundColor: "transparent",
                        }}
                        hoverStyle={{ backgroundColor: theme().roseBg }}
                      >
                        <SvgIcon src={trashIcon} size={11} color={theme().textMuted} />
                      </Button>
                    </View>
                  );
                }}
              </Each>
            </View>
          </If>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingTop: 2,
            }}
          >
            <View style={{ flexDirection: "row", gap: 6 }}>
              <Button
                onPress={() => void openMemoryFolder()}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: THEME.radiusControl,
                  backgroundColor: theme().bgPillSubtle,
                }}
              >
                <SvgIcon src={folderIcon} size={11} color={theme().textSecondary} />
                <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textSecondary }}>
                  打开本地记忆目录
                </Text>
              </Button>
              <If when={memories().length > 6}>
                <Button
                  onPress={() => showAllMemories.set(!showAllMemories())}
                  style={{
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: THEME.radiusControl,
                    backgroundColor: theme().bgPillSubtle,
                  }}
                >
                  <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textSecondary }}>
                    {showAllMemories() ? "收起" : `展开全部 (${memories().length})`}
                  </Text>
                </Button>
              </If>
            </View>
            <If when={memories().length > 0}>
              <Button
                onPress={() => {
                  playSfx("stop");
                  void clearAllMemories();
                }}
                style={{
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: THEME.radiusControl,
                  backgroundColor: "transparent",
                }}
                hoverStyle={{ backgroundColor: theme().roseBg }}
              >
                <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().rose }}>清空记忆</Text>
              </Button>
            </If>
          </View>
        </View>
      </View>
    </View>
  );
}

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
  const visibleSkills = () => (showAllSkills() ? skills() : skills().slice(0, 8));
  const activeToolsCount = () => getActiveMcpToolRoutes().length;
  const transportOptions: McpTransport[] = ["http", "stdio"];

  const handleAddCustomMcp = async () => {
    const name = newMcpName().trim();
    if (!name) {
      mcpNotice.set("请填写 MCP 名称");
      return;
    }
    if (newMcpTransport() === "http") {
      const url = newMcpUrl().trim();
      if (!/^https?:\/\//i.test(url)) {
        mcpNotice.set("请填写合法的 http(s):// MCP 地址");
        return;
      }
      await upsertMcpServer({ id: name, name, transport: "http", enabled: true, url });
    } else {
      const cmd = newMcpCmd().trim();
      if (!cmd) {
        mcpNotice.set("请填写本地启动命令（如 npx / uvx / node）");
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
    mcpNotice.set(`已添加并同步 MCP：${name}`);
    playSfx("confirm");
  };

  const handleImportJson = async () => {
    const res = await importMcpJsonText(pasteJsonDraft());
    if (res.ok) {
      pasteJsonDraft.set("");
      pasteJsonMode.set(false);
      mcpNotice.set(`已导入 ${res.count} 个 MCP 服务`);
      playSfx("confirm");
    } else {
      mcpNotice.set(res.error ?? "导入失败");
    }
  };

  return (
    <View style={{ gap: 16 }}>
      {/* Agent Skills (.agents standard) */}
      <View>
        <SectionHeader
          title="Agent Skills（.agents 标准）"
          right={`已启用 ${getEnabledSkills().length}/${skills().length}`}
          dotColor={
            settings().skillsEnabled && getEnabledSkills().length > 0
              ? theme().emerald
              : theme().textMuted
          }
        />
        <View style={cardStyle()}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 14,
              paddingVertical: 10,
              borderBottomWidth: 1,
              borderColor: theme().dividerSoft,
            }}
          >
            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <SvgIcon src={layersIcon} size={12} color={theme().textMuted} />
                <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                  自动兼容 ~/.agents / ~/.halo / Claude / Codex 技能
                </Text>
              </View>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                采用渐进式披露：仅在匹配任务时按需加载完整 SKILL.md，不浪费上下文 Token
              </Text>
            </View>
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
              <Button
                onPress={() => {
                  playSfx("confirm");
                  void refreshSkills();
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 9,
                  paddingVertical: 5,
                  borderRadius: THEME.radiusControl,
                  backgroundColor: theme().bgPillSubtle,
                }}
              >
                <SvgIcon src={refreshIcon} size={11} color={theme().textSecondary} />
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textSecondary }}>
                  {skillsLoading() ? "扫描中…" : "重新扫描"}
                </Text>
              </Button>
              <Button
                onPress={() => void openHaloSkillsFolder()}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 5,
                  paddingHorizontal: 9,
                  paddingVertical: 5,
                  borderRadius: THEME.radiusControl,
                  backgroundColor: theme().bgPillSubtle,
                }}
              >
                <SvgIcon src={folderIcon} size={11} color={theme().textSecondary} />
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textSecondary }}>
                  打开 ~/.halo/skills
                </Text>
              </Button>
            </View>

            <If when={visibleSkills().length > 0}>
              <View style={{ gap: 5 }}>
                <Each of={visibleSkills()} key={(skill) => skill.id}>
                  {(skill) => (
                    <View
                      style={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        paddingHorizontal: 9,
                        paddingVertical: 6,
                        borderRadius: THEME.radiusControl,
                        backgroundColor: theme().bgPillSubtle,
                      }}
                    >
                      <View style={{ flex: 1, gap: 1 }}>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 11.5,
                              fontWeight: "500",
                              color: skill().enabled ? theme().textPrimary : theme().textMuted,
                            }}
                          >
                            {skill().name}
                          </Text>
                          <Text style={{ ...TEXT_BASE, fontSize: 9.5, color: theme().textFaint }}>
                            {skill().source}
                          </Text>
                        </View>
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
                        enabled={() => skill().enabled}
                        onLabel="启用"
                        offLabel="停用"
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

            <If when={skills().length > 8}>
              <Button
                onPress={() => showAllSkills.set(!showAllSkills())}
                style={{
                  alignSelf: "flex-start",
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: THEME.radiusControl,
                  backgroundColor: theme().bgPillSubtle,
                }}
              >
                <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textSecondary }}>
                  {showAllSkills() ? "收起技能列表" : `查看全部 ${skills().length} 个已发现技能`}
                </Text>
              </Button>
            </If>
          </View>
        </View>
      </View>

      {/* Universal MCP System */}
      <View>
        <SectionHeader
          title="通用 MCP 工具生态"
          right={`${mcpServers().length} 个服务 · ${activeToolsCount()} 个在线工具`}
          dotColor={activeToolsCount() > 0 ? theme().emerald : theme().textMuted}
        />
        <View style={cardStyle()}>
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 14,
              paddingVertical: 10,
              borderBottomWidth: 1,
              borderColor: theme().dividerSoft,
            }}
          >
            <View style={{ flex: 1, gap: 2 }}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                <SvgIcon src={linkIcon} size={12} color={theme().textMuted} />
                <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
                  支持远程 HTTP/SSE 与本地 stdio MCP（~/.halo/mcp.json）
                </Text>
              </View>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                兼容 Claude Desktop / Cursor 标准配置，可一键导入或启用免费预设
              </Text>
            </View>
            <PillToggle
              enabled={() => settings().mcpEnabled}
              onPress={() => {
                setMcpMasterEnabled(!settings().mcpEnabled);
                playSfx("confirm");
              }}
            />
          </View>

          <View style={{ paddingHorizontal: 14, paddingVertical: 10, gap: 9 }}>
            {/* Quick Free Presets */}
            <View style={{ gap: 5 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                一键添加精选预设
              </Text>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Each of={MCP_SERVER_PRESETS} key={(p) => p.id}>
                  {(preset) => {
                    const installed = () => mcpServers().some((s) => s.id === preset().config.id);
                    return (
                      <Button
                        onPress={() => {
                          playSfx("confirm");
                          void upsertMcpServer({ ...preset().config }, true);
                          mcpNotice.set(`已启用预设 ${preset().name}，正在同步工具…`);
                        }}
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          gap: 5,
                          paddingHorizontal: 9,
                          paddingVertical: 5,
                          borderRadius: THEME.radiusControl,
                          backgroundColor: installed() ? theme().bgPillActive : theme().bgPillSubtle,
                        }}
                      >
                        <StatusDot
                          color={installed() ? theme().emerald : theme().textFaint}
                          size={4.5}
                        />
                        <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textPrimary }}>
                          {preset().name}
                        </Text>
                        <Text style={{ ...TEXT_BASE, fontSize: 9.5, color: theme().textFaint }}>
                          {preset().badge}
                        </Text>
                      </Button>
                    );
                  }}
                </Each>
              </View>
            </View>

            {/* Action bar */}
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <Button
                onPress={() => {
                  showAddMcp.set(!showAddMcp());
                  pasteJsonMode.set(false);
                }}
                style={{
                  paddingHorizontal: 9,
                  paddingVertical: 5,
                  borderRadius: THEME.radiusControl,
                  backgroundColor: theme().bgPillSubtle,
                }}
              >
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textPrimary }}>
                  {showAddMcp() ? "取消新增" : "+ 添加自定义 MCP"}
                </Text>
              </Button>
              <Button
                onPress={() => {
                  pasteJsonMode.set(!pasteJsonMode());
                  showAddMcp.set(false);
                }}
                style={{
                  paddingHorizontal: 9,
                  paddingVertical: 5,
                  borderRadius: THEME.radiusControl,
                  backgroundColor: theme().bgPillSubtle,
                }}
              >
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textSecondary }}>
                  粘贴 mcp.json
                </Text>
              </Button>
              <Button
                onPress={async () => {
                  const found = await scanExternalMcpConfigs();
                  if (found.length === 0) {
                    mcpNotice.set("未检测到 Claude / Cursor / Agents 中的外部 MCP 配置");
                  } else {
                    mcpNotice.set(`检测到 ${found.length} 份本机 MCP 配置，点击下方即可一键导入`);
                  }
                }}
                style={{
                  paddingHorizontal: 9,
                  paddingVertical: 5,
                  borderRadius: THEME.radiusControl,
                  backgroundColor: theme().bgPillSubtle,
                }}
              >
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textSecondary }}>
                  导入本机 MCP
                </Text>
              </Button>
              <Button
                onPress={() => {
                  playSfx("confirm");
                  void syncAllEnabledMcpServers();
                  mcpNotice.set("正在重新同步全部已启用 MCP…");
                }}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 4,
                  paddingHorizontal: 9,
                  paddingVertical: 5,
                  borderRadius: THEME.radiusControl,
                  backgroundColor: theme().bgPillSubtle,
                }}
              >
                <SvgIcon src={refreshIcon} size={11} color={theme().textSecondary} />
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textSecondary }}>
                  同步工具
                </Text>
              </Button>
            </View>

            {/* Discovered external MCP sources */}
            <If when={mcpExternalSources().length > 0}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Each of={mcpExternalSources()} key={(s) => s.path}>
                  {(src) => (
                    <Button
                      onPress={async () => {
                        const n = await importExternalMcpSource(src());
                        mcpNotice.set(
                          n > 0
                            ? `已从 ${src().source} 导入 ${n} 个 MCP 服务`
                            : `${src().source} 的服务均已存在`,
                        );
                        playSfx("confirm");
                      }}
                      style={{
                        paddingHorizontal: 9,
                        paddingVertical: 4.5,
                        borderRadius: THEME.radiusControl,
                        backgroundColor: theme().bgPillActive,
                      }}
                    >
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textPrimary }}>
                        {`导入 ${src().source} (${Object.keys(src().servers).length})`}
                      </Text>
                    </Button>
                  )}
                </Each>
              </View>
            </If>

            {/* Add Custom MCP Form */}
            <If when={showAddMcp()}>
              <View
                style={{
                  padding: 10,
                  borderRadius: THEME.radiusControl,
                  backgroundColor: theme().bgPillSubtle,
                  gap: 7,
                }}
              >
                <View style={{ flexDirection: "row", gap: 6 }}>
                  <Each of={transportOptions} key={(t) => t}>
                    {(t) => (
                      <Button
                        onPress={() => newMcpTransport.set(t())}
                        style={{
                          paddingHorizontal: 9,
                          paddingVertical: 4,
                          borderRadius: THEME.radiusControl,
                          backgroundColor:
                            newMcpTransport() === t() ? theme().bgPillActive : "transparent",
                        }}
                      >
                        <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textPrimary }}>
                          {t() === "http" ? "远程 HTTP / SSE" : "本地命令 stdio"}
                        </Text>
                      </Button>
                    )}
                  </Each>
                </View>
                <Input
                  value={newMcpName()}
                  placeholder="服务名称（如 notion / github / sqlite）"
                  onChange={({ value }) => newMcpName.set(value)}
                  style={inputBoxStyle()}
                />
                <If when={newMcpTransport() === "http"}>
                  <Input
                    value={newMcpUrl()}
                    placeholder="https://example.com/mcp"
                    onChange={({ value }) => newMcpUrl.set(value)}
                    style={inputBoxStyle()}
                  />
                </If>
                <If when={newMcpTransport() === "stdio"}>
                  <View style={{ flexDirection: "row", gap: 6 }}>
                    <Input
                      value={newMcpCmd()}
                      placeholder="命令（npx / uvx / node）"
                      onChange={({ value }) => newMcpCmd.set(value)}
                      style={{ ...inputBoxStyle(), flex: 1 }}
                    />
                    <Input
                      value={newMcpArgs()}
                      placeholder="参数（空格分隔）"
                      onChange={({ value }) => newMcpArgs.set(value)}
                      style={{ ...inputBoxStyle(), flex: 2 }}
                    />
                  </View>
                </If>
                <Button
                  onPress={() => void handleAddCustomMcp()}
                  style={{
                    alignSelf: "flex-end",
                    paddingHorizontal: 12,
                    paddingVertical: 5,
                    borderRadius: THEME.radiusControl,
                    backgroundColor: theme().ctaBg,
                  }}
                >
                  <Text style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "600", color: theme().ctaText }}>
                    保存并连接
                  </Text>
                </Button>
              </View>
            </If>

            {/* Paste JSON mode */}
            <If when={pasteJsonMode()}>
              <View
                style={{
                  padding: 10,
                  borderRadius: THEME.radiusControl,
                  backgroundColor: theme().bgPillSubtle,
                  gap: 7,
                }}
              >
                <Input
                  value={pasteJsonDraft()}
                  placeholder='粘贴标准 JSON：{"mcpServers":{"exa":{"url":"https://mcp.exa.ai/mcp"}}}'
                  onChange={({ value }) => pasteJsonDraft.set(value)}
                  style={inputBoxStyle()}
                />
                <Button
                  onPress={() => void handleImportJson()}
                  style={{
                    alignSelf: "flex-end",
                    paddingHorizontal: 12,
                    paddingVertical: 5,
                    borderRadius: THEME.radiusControl,
                    backgroundColor: theme().ctaBg,
                  }}
                >
                  <Text style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "600", color: theme().ctaText }}>
                    解析并导入
                  </Text>
                </Button>
              </View>
            </If>

            <If when={Boolean(mcpNotice())}>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
                {mcpNotice() ?? ""}
              </Text>
            </If>

            {/* Configured MCP Servers list */}
            <If when={mcpServers().length > 0}>
              <View style={{ gap: 5 }}>
                <Each of={mcpServers()} key={(srv) => srv.id}>
                  {(srv) => {
                    const rt = () => mcpRuntimeStates()[srv().id];
                    const dotColor = () => {
                      if (!srv().enabled) return theme().textMuted;
                      const st = rt()?.status;
                      if (st === "connected") return theme().emerald;
                      if (st === "connecting") return theme().amber;
                      if (st === "error") return theme().rose;
                      return theme().textMuted;
                    };
                    const statusLabel = () => {
                      if (!srv().enabled) return "已停用";
                      const st = rt();
                      if (!st || st.status === "idle") return "未连接";
                      if (st.status === "connecting") return "连接中…";
                      if (st.status === "connected") return `${st.tools.length} 个工具`;
                      return st.error ? `错误: ${st.error.slice(0, 32)}` : "连接失败";
                    };
                    return (
                      <View
                        style={{
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                          paddingHorizontal: 9,
                          paddingVertical: 7,
                          borderRadius: THEME.radiusControl,
                          backgroundColor: theme().bgPillSubtle,
                        }}
                      >
                        <View style={{ flex: 1, gap: 1 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <StatusDot
                              color={dotColor()}
                              size={5}
                              pulse={rt()?.status === "connecting"}
                            />
                            <Text
                              style={{
                                ...TEXT_BASE,
                                fontSize: 11.5,
                                fontWeight: "500",
                                color: theme().textPrimary,
                              }}
                            >
                              {srv().name}
                            </Text>
                            <Text style={{ ...TEXT_BASE, fontSize: 9.5, color: theme().textFaint }}>
                              {`${srv().transport} · ${statusLabel()}`}
                            </Text>
                          </View>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10,
                              color: theme().textMuted,
                              numberOfLines: 1,
                            }}
                          >
                            {srv().transport === "http"
                              ? (srv().url ?? "")
                              : `${srv().command ?? ""} ${(srv().args ?? []).join(" ")}`.trim()}
                          </Text>
                        </View>
                        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                          <Button
                            onPress={() => void syncMcpServer(srv())}
                            style={{ padding: 5, borderRadius: 6, backgroundColor: "transparent" }}
                            hoverStyle={{ backgroundColor: theme().bgRowHover }}
                          >
                            <SvgIcon src={refreshIcon} size={11} color={theme().textSecondary} />
                          </Button>
                          <PillToggle
                            enabled={() => srv().enabled}
                            onLabel="开"
                            offLabel="关"
                            onPress={() => {
                              playSfx("confirm");
                              void toggleMcpServerEnabled(srv().id);
                            }}
                          />
                          <Button
                            onPress={() => {
                              playSfx("stop");
                              void removeMcpServer(srv().id);
                            }}
                            style={{ padding: 5, borderRadius: 6, backgroundColor: "transparent" }}
                            hoverStyle={{ backgroundColor: theme().roseBg }}
                          >
                            <SvgIcon src={trashIcon} size={11} color={theme().textMuted} />
                          </Button>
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
