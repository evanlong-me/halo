import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import layersIcon from "../../assets/icons/layers.svg";
import linkIcon from "../../assets/icons/link.svg";
import refreshIcon from "../../assets/icons/refresh.svg";
import sparkIcon from "../../assets/icons/spark.svg";
import terminalIcon from "../../assets/icons/terminal.svg";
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
  evolutionLog,
  rollbackEvolutionEntry,
} from "../agent/evolution";
import {
  externalKnowledgeNotes,
  knowledgeNotes,
  knowledgeScanningExternal,
  openKnowledgeFolder,
  scanExternalKnowledgeDirs,
} from "../agent/knowledge";
import {
  MEMORY_CATEGORIES,
  clearAllMemories,
  forgetMemory,
  isProtectedMemory,
  memories,
  memoryProfile,
  openArchiveFolder,
  openMemoryFolder,
  openSoulFile,
  saveMemory,
  setMemoryAutoExtract,
  setMemoryEnabled,
  toggleMemoryPin,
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
import { liveSyncStatus } from "../agent/live-sync";
import {
  applyPreparedUpdateNow,
  cancelActiveDownload,
  checkForHaloUpdates,
  downloadAndPrepareUpdate,
  getCurrentVersionSummary,
  openManualDownloadPage,
  openUpdatePrompt,
  setAutoUpdateEnabled,
  updateState,
} from "../agent/updater";
import { WEB_SEARCH_PRESETS } from "../agent/web";
import {
  inspectSystemProxy,
  testNetworkConnectivity,
  validateProxyUrl,
} from "../llm/network";
import {
  DEFAULT_NETWORK_CONFIG,
  saveSettings,
  setAutoEvolutionEnabled,
  setKnowledgeEnabled,
  setKnowledgeExternalDirs,
  setNetworkConfig,
  settings,
  type NetworkProxyMode,
  type WebSearchPresetId,
} from "../llm/providers";
import type { SystemProxyInfo } from "../native";
import {
  ChoiceChip,
  DownloadProgressBar,
  IconButton,
  inputBoxStyle,
  PillToggle,
  settingsCardStyle,
  SettingsGroupHeader,
  StatusDot,
  UIButton,
} from "./primitives";
import { TEXT_BASE, THEME, theme } from "./theme";

export function UpdateSettingsSection() {
  const ver = () => getCurrentVersionSummary();
  const st = () => updateState();
  const pushHint = () => {
    if (!settings().autoUpdateEnabled) return "已关闭自动检查与后台下载";
    if (st().pushStatus === "connected") return "已连接更新服务 · 有新版本将自动后台下载";
    if (st().pushStatus === "connecting") return "正在连接更新服务…";
    return "有新版本时自动检测并在后台下载，准备好后提示安装";
  };

  return (
    <View>
      <SettingsGroupHeader
        title="版本更新"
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
                {st().message}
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
                  label={st().canInstall ? "立即更新" : "前往下载"}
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
                  label="取消"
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
                  label="更新详情"
                  variant="secondary"
                  size="md"
                  onPress={() => {
                    playSfx("confirm");
                    openUpdatePrompt();
                  }}
                />
                <UIButton
                  label="重启生效"
                  variant="primary"
                  size="md"
                  onPress={() => {
                    playSfx("confirm");
                    void applyPreparedUpdateNow();
                  }}
                />
              </If>
              <UIButton
                label={st().status === "checking" ? "检查中…" : "检查更新"}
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
              自动检查并下载更新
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

export function NetworkSettingsSection() {
  const sysProxy = signal<SystemProxyInfo | null>(null);
  const testing = signal(false);
  const testStatus = signal<{ ok: boolean; text: string } | null>(null);

  const refreshSystemProxy = () => {
    void inspectSystemProxy().then((info) => {
      if (info) sysProxy.set(info);
    });
  };
  refreshSystemProxy();

  const net = () => settings().network ?? DEFAULT_NETWORK_CONFIG;
  const modeLabel = () => {
    const m = net().mode;
    if (m === "direct") return "直连";
    if (m === "custom") return "自定义代理";
    return "跟随系统";
  };
  const customValidation = () => {
    if (net().mode !== "custom") return null;
    if (!net().proxyUrl.trim()) return "请填写如 http://127.0.0.1:7890 或 socks5://127.0.0.1:7891";
    const check = validateProxyUrl(net().proxyUrl);
    return check.ok ? null : (check.error ?? "代理地址格式有误");
  };

  const runProbe = async () => {
    testing.set(true);
    testStatus.set(null);
    playSfx("send");
    refreshSystemProxy();
    try {
      const res = await testNetworkConnectivity(net());
      playSfx(res.ok ? "done" : "error");
      testStatus.set({ ok: res.ok, text: res.message });
    } finally {
      testing.set(false);
    }
  };

  return (
    <View>
      <SettingsGroupHeader
        title="网络与代理"
        icon={linkIcon}
        right={modeLabel()}
        dotColor={
          testStatus()
            ? testStatus()?.ok
              ? theme().emerald
              : theme().rose
            : customValidation()
              ? theme().amber
              : undefined
        }
      />
      <View style={settingsCardStyle()}>
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 11,
            gap: 8,
            borderBottomWidth: net().mode === "custom" ? 1 : 0,
            borderColor: theme().dividerSoft,
          }}
        >
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, flex: 1 }}>
              <Each of={NETWORK_MODE_OPTIONS} key={(opt) => opt.id}>
                {(opt) => (
                  <ChoiceChip
                    label={opt().label}
                    selected={() => net().mode === opt().id}
                    onPress={() => {
                      setNetworkConfig({ mode: opt().id });
                      testStatus.set(null);
                      playSfx("confirm");
                    }}
                  />
                )}
              </Each>
            </View>
            <UIButton
              label={testing() ? "检测中…" : "检测连接"}
              variant="secondary"
              size="md"
              disabled={() => testing()}
              onPress={() => void runProbe()}
            />
          </View>

          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text style={{ ...TEXT_BASE, flex: 1, fontSize: 10.5, color: theme().textFaint }}>
              {sysProxy()
                ? `macOS 系统代理：${sysProxy()!.summary}`
                : "对模型请求、联网搜索、OAuth、离线语音下载与 MCP 全部生效"}
            </Text>
            <If
              when={
                net().mode === "custom" &&
                Boolean(sysProxy()?.suggestedProxyUrl) &&
                net().proxyUrl !== sysProxy()?.suggestedProxyUrl
              }
            >
              <UIButton
                label="填入系统代理"
                variant="ghost"
                size="sm"
                onPress={() => {
                  const suggested = sysProxy()?.suggestedProxyUrl;
                  if (suggested) {
                    setNetworkConfig({ proxyUrl: suggested });
                    testStatus.set(null);
                    playSfx("confirm");
                  }
                }}
              />
            </If>
          </View>

          <If when={Boolean(testStatus())}>
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 10.5,
                color: testStatus()?.ok ? theme().emerald : theme().rose,
              }}
            >
              {testStatus()?.text ?? ""}
            </Text>
          </If>
        </View>

        <If when={net().mode === "custom"}>
          <View style={{ paddingHorizontal: 14, paddingVertical: 10, gap: 8 }}>
            <View style={{ gap: 4 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                代理地址（HTTP / HTTPS / SOCKS5）
              </Text>
              <Input
                value={net().proxyUrl}
                placeholder="http://127.0.0.1:7890 或 socks5://127.0.0.1:7891"
                onChange={({ value }) => {
                  setNetworkConfig({ proxyUrl: value });
                  testStatus.set(null);
                }}
                style={inputBoxStyle()}
              />
              <If when={Boolean(customValidation())}>
                <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().amber }}>
                  {customValidation() ?? ""}
                </Text>
              </If>
            </View>

            <View style={{ gap: 4 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                不走代理的地址（绕过列表）
              </Text>
              <Input
                value={net().noProxy}
                placeholder="localhost, 127.0.0.1, ::1, *.local"
                onChange={({ value }) => setNetworkConfig({ noProxy: value })}
                style={inputBoxStyle()}
              />
            </View>
          </View>
        </If>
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
      <SettingsGroupHeader title="联网搜索" icon={linkIcon} right={activePreset().name} />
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
                  label={preset().name}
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
              {activePreset().needsKey ? "搜索密钥" : "搜索密钥（可选）"}
            </Text>
            <Input
              masked
              value={settings().webSearchApiKey}
              placeholder={activePreset().keyHint ?? "输入密钥"}
              onChange={({ value }) =>
                void saveSettings({ ...settings(), webSearchApiKey: value })
              }
              style={inputBoxStyle()}
            />
          </View>
        </If>

        <If when={Boolean(activePreset().needsEndpoint)}>
          <View style={{ paddingHorizontal: 14, paddingVertical: 10, gap: 5 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>服务地址</Text>
            <Input
              value={settings().webSearchEndpoint}
              placeholder={activePreset().endpointHint ?? "输入地址"}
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
              对话时自动参考你的称呼、常用习惯与近期重点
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
              交流后在后台悄悄提炼长期偏好，不打扰对话，可随时撤回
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
                placeholder="例如 小林"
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
                placeholder="例如 准备季度汇报"
                onChange={({ value }) => void updateMemoryProfile({ currentFocus: value })}
                style={inputBoxStyle()}
              />
            </View>
          </View>
          <View style={{ gap: 4 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>常用偏好</Text>
            <Input
              value={memoryProfile().preferences}
              placeholder="例如 回答直接给结论，表达简洁"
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
          title="个人知识库"
          icon={layersIcon}
          right={`${totalNotes()} 篇`}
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
                启用个人知识库
              </Text>
              <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                沉淀资料笔记，或只读关联 Obsidian 等本地 Markdown 目录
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
                label="打开目录"
                variant="secondary"
                size="md"
                onPress={() => void openKnowledgeFolder()}
              />
              <If when={settings().knowledgeExternalDirs.length > 0}>
                <UIButton
                  label={knowledgeScanningExternal() ? "扫描中…" : "重新扫描"}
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
                placeholder="添加本地笔记文件夹（仅读取，不修改原文件）"
                onChange={({ value }) => newDirDraft.set(value)}
                onSubmit={handleAddExternalDir}
                style={{ ...inputBoxStyle(), flex: 1 }}
              />
              <UIButton
                label="添加"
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
                        {`${dir()} · 仅读取`}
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
                <View style={{ flexDirection: "row", gap: 6 }}>
                  <Each of={transportOptions} key={(t) => t}>
                    {(t) => (
                      <ChoiceChip
                        label={t() === "http" ? "在线地址" : "本地命令"}
                        selected={() => newMcpTransport() === t()}
                        onPress={() => newMcpTransport.set(t())}
                      />
                    )}
                  </Each>
                </View>
                <Input
                  value={newMcpName()}
                  placeholder="名称"
                  onChange={({ value }) => newMcpName.set(value)}
                  style={inputBoxStyle()}
                />
                <If when={newMcpTransport() === "http"}>
                  <Input
                    value={newMcpUrl()}
                    placeholder="输入工具服务地址（以 https:// 开头）"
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
                      placeholder="参数（空格分隔）"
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
