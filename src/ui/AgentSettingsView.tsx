import { Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import cpuIcon from "../../assets/icons/cpu.svg";
import trashIcon from "../../assets/icons/trash.svg";
import { playSfx } from "../agent/sfx";
import {
  cancelVoiceDownload,
  deleteVoiceModel,
  downloadVoiceModel,
  formatBytes,
  formatSpeed,
  getLocalBrainState,
  isLocalBrainReady,
  refreshVoiceStatus,
} from "../agent/voice";
import { fetchProviderModels, testConnection, warmUpProviderTls } from "../llm/client";
import {
  evaluateModelForRole,
  evaluateProviderForRole,
  getActiveProvider,
  getMergedCatalogForProvider,
  getProviderCreds,
  getProviderForRole,
  hasProviderAuth,
  inferModelReleaseTimestamp,
  LOCAL_MLX_PROVIDER_ID,
  PROVIDERS,
  setActiveProviderId,
  setModelSlot,
  setModelSlotThinkingLevel,
  settings,
  THINKING_LEVEL_OPTIONS,
  updateActiveCredentials,
  type ModelCatalogEntry,
  type ModelRoleId,
  type ProviderPreset,
} from "../llm/providers";
import {
  KnowledgeAndProactiveSettingsSection,
  MemoryCompanionSettingsSection,
  SkillsAndMcpSettingsSection,
  WebSearchSettingsSection,
} from "./AssistantSettingsSections";
import {
  ChoiceChip,
  DownloadProgressBar,
  footerBarStyle,
  IconButton,
  PageHeader,
  SegmentedControl,
  settingsCardStyle,
  SettingsGroupHeader,
  StatusDot,
  UIButton,
} from "./primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "./theme";

export type AgentSettingsTab = "model" | "memory" | "capabilities";

export interface AgentSettingsViewProps {
  activeTab: () => AgentSettingsTab;
  onChangeTab: (tab: AgentSettingsTab) => void;
  onBack: () => void;
  onSwitchToAppSettings: () => void;
}

const ROLE_META: Array<{ id: ModelRoleId; title: string; subtitle: string }> = [
  { id: "control", title: "主力模型", subtitle: "实时对话、看屏理解与桌面操作共用" },
  { id: "background", title: "后台整理", subtitle: "自动整理记忆与个人知识库" },
];

const inlineInputStyle = () => ({
  ...TEXT_BASE,
  flex: 1,
  height: THEME.controlHeight,
  fontSize: 12,
  color: theme().textPrimary,
  placeholderColor: theme().textFaint,
  caretColor: theme().textPrimary,
  paddingVertical: 0,
  backgroundColor: "transparent",
});

export function AgentSettingsView(props: AgentSettingsViewProps) {
  void refreshVoiceStatus();
  const testing = signal(false);
  const testResult = signal<{ ok: boolean; text: string } | null>(null);
  const expandedRole = signal<ModelRoleId | null>(null);
  const pickerProviderId = signal<string>("openai");
  const searchQuery = signal<string>("");
  const fetchingModels = signal(false);
  const autoFetchedProviders = new Set<string>();

  const maybeAutoFetchProvider = (providerId: string) => {
    if (autoFetchedProviders.has(providerId)) return;
    const { preset, creds } = getProviderCreds(providerId);
    if (!hasProviderAuth(providerId, creds)) return;
    autoFetchedProviders.add(providerId);
    void fetchProviderModels(preset, creds).catch(() => {
      autoFetchedProviders.delete(providerId);
    });
  };

  const overseas = () => PROVIDERS.filter((p) => p.region === "overseas");
  const domestic = () => PROVIDERS.filter((p) => p.region !== "overseas");
  const active = () => getActiveProvider();

  const hasAuth = (providerId: string) => {
    if (providerId === LOCAL_MLX_PROVIDER_ID) {
      return isLocalBrainReady();
    }
    return hasProviderAuth(providerId, settings().providers[providerId]);
  };
  const localBrainState = () => getLocalBrainState();
  const localBrainDownloading = () => localBrainState().status === "downloading";
  const localBrainReady = () => localBrainState().status === "ready";
  const localBrainError = () => localBrainState().status === "error";
  const localBrainIndeterminate = () =>
    localBrainDownloading() &&
    (localBrainState().progress <= 0 || localBrainState().currentFile.startsWith("正在"));
  const localBrainDetail = () => {
    const s = localBrainState();
    if (s.status === "downloading") {
      if (s.currentFile.startsWith("正在")) return s.currentFile;
      return [formatSpeed(s.speedBytesPerSec), s.sourceLabel].filter(Boolean).join(" · ") || "正在拉取模型文件…";
    }
    if (s.status === "ready") {
      return `已就绪 · ${formatBytes(s.downloadedBytes)} · 可在无网环境运行`;
    }
    if (s.status === "error") {
      return s.error || "下载失败，请重试";
    }
    return `可选独立下载 · 约 ${formatBytes(s.totalBytes || 3_061_129_077)}（不下载不影响云端模型与语音）`;
  };

  const toggleRolePicker = (role: ModelRoleId) => {
    if (expandedRole() === role) {
      expandedRole.set(null);
      return;
    }
    const slot = getProviderForRole(role);
    pickerProviderId.set(slot.preset.id);
    searchQuery.set("");
    expandedRole.set(role);
    maybeAutoFetchProvider(slot.preset.id);
    playSfx("confirm");
  };

  const refreshModelsForPicker = async () => {
    const pid = pickerProviderId();
    const { preset, creds } = getProviderCreds(pid);
    fetchingModels.set(true);
    testResult.set(null);
    try {
      const list = await fetchProviderModels(preset, creds);
      playSfx("done");
      testResult.set({
        ok: true,
        text: `已同步 ${preset.shortName} 的 ${list.length} 个可用模型`,
      });
    } catch (err) {
      playSfx("error");
      testResult.set({
        ok: false,
        text: err instanceof Error ? err.message : String(err),
      });
    } finally {
      fetchingModels.set(false);
    }
  };

  const selectProviderForCreds = (p: ProviderPreset) => {
    setActiveProviderId(p.id);
    const { preset, creds } = getActiveProvider();
    warmUpProviderTls(preset, creds);
    testResult.set(null);
    playSfx("confirm");
  };

  const runTest = async () => {
    testing.set(true);
    testResult.set(null);
    playSfx("send");
    try {
      const { preset, creds } = active();
      const res = await testConnection(preset, creds);
      playSfx(res.ok ? "done" : "error");
      if (res.ok) {
        autoFetchedProviders.delete(preset.id);
        maybeAutoFetchProvider(preset.id);
      }
      testResult.set({
        ok: res.ok,
        text: res.ok ? `连接成功 · ${res.latencyMs} 毫秒` : res.message,
      });
    } finally {
      testing.set(false);
    }
  };

  const renderProviderChip = (p: () => ProviderPreset) => (
    <ChoiceChip
      label={p().shortName}
      selected={() => settings().activeProviderId === p().id}
      dotColor={() => (hasAuth(p().id) ? theme().emerald : null)}
      onPress={() => selectProviderForCreds(p())}
    />
  );

  const getFilteredProviders = (role: ModelRoleId): ProviderPreset[] => {
    const supported: ProviderPreset[] = [];
    const unsupported: ProviderPreset[] = [];
    for (const p of PROVIDERS) {
      if (evaluateProviderForRole(p, role).supported) {
        supported.push(p);
      } else {
        unsupported.push(p);
      }
    }
    return [...supported, ...unsupported];
  };

  const getFilteredModels = (
    providerId: string,
    role: ModelRoleId,
  ): Array<{ entry: ModelCatalogEntry; supported: boolean; reason?: string }> => {
    const preset = PROVIDERS.find((p) => p.id === providerId) ?? PROVIDERS[0];
    const q = searchQuery().trim().toLowerCase();
    const merged = getMergedCatalogForProvider(providerId);
    const matched = q
      ? merged.filter(
          (m) =>
            m.id.toLowerCase().includes(q) ||
            preset.shortName.toLowerCase().includes(q) ||
            preset.name.toLowerCase().includes(q),
        )
      : merged;

    const mapped = matched.map((entry) => {
      const evalRes = evaluateModelForRole(preset, entry, role);
      return { entry, supported: evalRes.supported, reason: evalRes.reason };
    });

    mapped.sort((a, b) => {
      if (a.supported !== b.supported) return a.supported ? -1 : 1;
      const ta = a.entry.releasedAt ?? inferModelReleaseTimestamp(a.entry.id);
      const tb = b.entry.releasedAt ?? inferModelReleaseTimestamp(b.entry.id);
      if (tb !== ta) return tb - ta;
      return a.entry.id.localeCompare(b.entry.id);
    });
    return mapped;
  };

  const countMatchingSupported = (providerId: string, role: ModelRoleId): number => {
    const q = searchQuery().trim().toLowerCase();
    if (!q) return 0;
    return getFilteredModels(providerId, role).filter((m) => m.supported).length;
  };

  const renderRolePicker = (role: ModelRoleId) => {
    const currentSlot = () => getProviderForRole(role);
    const currentPid = () => pickerProviderId();
    const currentPreset = () => PROVIDERS.find((p) => p.id === currentPid()) ?? PROVIDERS[0];
    const providerList = () => getFilteredProviders(role);
    const modelRows = () => getFilteredModels(currentPid(), role);
    const customQuery = () => searchQuery().trim();
    const showCustomAdd = () => {
      const q = customQuery();
      if (!q || currentPid() !== "custom") return false;
      return !modelRows().some((r) => r.entry.id.toLowerCase() === q.toLowerCase());
    };

    return (
      <View
        style={{
          backgroundColor: theme().bgSubtleSurface,
          borderBottomWidth: 1,
          borderColor: theme().dividerSoft,
          padding: 10,
          gap: 8,
        }}
      >
        {/* Top Search + Sync Bar */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View
            style={{
              flex: 1,
              height: 30,
              flexDirection: "row",
              alignItems: "center",
              paddingHorizontal: 9,
              borderRadius: THEME.radiusControl,
              borderCurve: "continuous",
              backgroundColor: theme().bgPillSubtle,
              borderWidth: 0.5,
              borderColor: theme().dividerSoft,
            }}
          >
            <Input
              value={searchQuery()}
              onChange={({ value }) => searchQuery.set(value)}
              placeholder={`搜索 ${currentPreset().shortName} 或其他厂家模型…`}
              style={{
                ...TEXT_BASE,
                flex: 1,
                height: 28,
                fontSize: 11.5,
                color: theme().textPrimary,
                placeholderColor: theme().textFaint,
                caretColor: theme().textPrimary,
                backgroundColor: "transparent",
                paddingVertical: 0,
              }}
            />
          </View>
          <UIButton
            label={fetchingModels() ? "同步中…" : "刷新模型"}
            variant="secondary"
            size="sm"
            disabled={() => fetchingModels()}
            onPress={() => void refreshModelsForPicker()}
          />
        </View>

        {/* Two-Pane Picker: Unified Providers (Left) | Provider Models (Right) */}
        <View
          style={{
            height: 216,
            flexDirection: "row",
            borderRadius: THEME.radiusControl,
            borderCurve: "continuous",
            borderWidth: 0.5,
            borderColor: theme().dividerSoft,
            backgroundColor: theme().bgCard,
            overflow: "hidden",
          }}
        >
          {/* Left: Unified Provider List */}
          <View
            style={{
              width: 136,
              borderRightWidth: 1,
              borderColor: theme().dividerSoft,
            }}
          >
            <Scroll style={{ flex: 1 }}>
              <View style={{ padding: 4, gap: 2 }}>
                <Each of={providerList()} key={(p) => p.id}>
                  {(p) => {
                    const evalProv = () => evaluateProviderForRole(p(), role);
                    const selected = () => currentPid() === p().id;
                    const matchCount = () =>
                      evalProv().supported ? countMatchingSupported(p().id, role) : 0;
                    return (
                      <Button
                        disabled={!evalProv().supported}
                        onPress={() => {
                          if (!evalProv().supported) return;
                          pickerProviderId.set(p().id);
                          maybeAutoFetchProvider(p().id);
                          playSfx("confirm");
                        }}
                        style={{
                          height: 30,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          paddingHorizontal: 8,
                          borderRadius: THEME.radiusControl,
                          borderCurve: "continuous",
                          gap: 6,
                          opacity: evalProv().supported ? 1 : 0.42,
                          backgroundColor: selected()
                            ? theme().bgPillActive
                            : "transparent",
                          ...TRANSITION_FAST,
                        }}
                        hoverStyle={
                          evalProv().supported
                            ? { backgroundColor: theme().bgRowHover }
                            : undefined
                        }
                      >
                        <View
                          style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 5,
                            flex: 1,
                            minWidth: 0,
                          }}
                        >
                          <StatusDot
                            color={
                              hasAuth(p().id) ? theme().emerald : theme().textFaint
                            }
                            size={3.5}
                          />
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 11.5,
                              fontWeight: selected() ? "600" : "400",
                              numberOfLines: 1,
                              color: selected()
                                ? theme().textPrimary
                                : theme().textSecondary,
                            }}
                          >
                            {p().shortName}
                          </Text>
                        </View>
                        <If when={!evalProv().supported}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 9.5,
                              color: theme().textFaint,
                            }}
                          >
                            不支持
                          </Text>
                        </If>
                        <If when={evalProv().supported && matchCount() > 0}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10,
                              fontVariant: ["tabular-nums"],
                              color: theme().textMuted,
                            }}
                          >
                            {String(matchCount())}
                          </Text>
                        </If>
                      </Button>
                    );
                  }}
                </Each>
              </View>
            </Scroll>
          </View>

          {/* Right: Models for Highlighted Provider */}
          <View style={{ flex: 1 }}>
            <Scroll style={{ flex: 1 }}>
              <View style={{ padding: 4, gap: 2 }}>
                <If when={showCustomAdd()}>
                  <Button
                    onPress={() => {
                      setModelSlot(role, { providerId: "custom", model: customQuery() });
                      playSfx("confirm");
                    }}
                    style={{
                      minHeight: 34,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 9,
                      paddingVertical: 6,
                      borderRadius: THEME.radiusControl,
                      borderCurve: "continuous",
                      backgroundColor: theme().bgPillSubtle,
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: theme().bgRowHover }}
                  >
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 11.5,
                        color: theme().textPrimary,
                        numberOfLines: 1,
                      }}
                    >
                      {`使用自定义模型：${customQuery()}`}
                    </Text>
                  </Button>
                </If>

                <Each of={modelRows()} key={(r) => `${currentPid()}_${r.entry.id}`}>
                  {(row) => {
                    const isPicked = () =>
                      currentSlot().preset.id === currentPid() &&
                      currentSlot().model === row().entry.id;
                    return (
                      <Button
                        disabled={!row().supported}
                        onPress={() => {
                          if (!row().supported) return;
                          setModelSlot(role, {
                            providerId: currentPid(),
                            model: row().entry.id,
                          });
                          playSfx("confirm");
                        }}
                        style={{
                          height: 30,
                          flexDirection: "row",
                          alignItems: "center",
                          justifyContent: "space-between",
                          paddingHorizontal: 9,
                          borderRadius: THEME.radiusControl,
                          borderCurve: "continuous",
                          gap: 8,
                          opacity: row().supported ? 1 : 0.42,
                          backgroundColor: isPicked()
                            ? theme().bgPillActive
                            : "transparent",
                          ...TRANSITION_FAST,
                        }}
                        hoverStyle={
                          row().supported
                            ? { backgroundColor: theme().bgRowHover }
                            : undefined
                        }
                      >
                        <View
                          style={{
                            flex: 1,
                            minWidth: 0,
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 6,
                          }}
                        >
                          <If when={isPicked()}>
                            <StatusDot color={theme().emerald} size={3.5} />
                          </If>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 11.5,
                              fontWeight: isPicked() ? "600" : "400",
                              numberOfLines: 1,
                              color: isPicked() ? theme().textPrimary : theme().textBody,
                            }}
                          >
                            {row().entry.id}
                          </Text>
                        </View>

                        <If when={!row().supported && Boolean(row().reason)}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 9.5,
                              color: theme().textFaint,
                              flexShrink: 0,
                            }}
                          >
                            {row().reason ?? "不支持"}
                          </Text>
                        </If>
                      </Button>
                    );
                  }}
                </Each>

                <If when={modelRows().length === 0 && !showCustomAdd()}>
                  <View
                    style={{
                      paddingVertical: 28,
                      alignItems: "center",
                      justifyContent: "center",
                      gap: 4,
                    }}
                  >
                    <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textMuted }}>
                      {currentPid() === "custom"
                        ? "在上方输入自定义模型名称或点击「刷新模型」"
                        : "未找到匹配的模型"}
                    </Text>
                  </View>
                </If>
              </View>
            </Scroll>
          </View>
        </View>
      </View>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      <PageHeader
        title="Agent 设置"
        onBack={props.onBack}
        switchLabel="软件设置"
        onSwitch={props.onSwitchToAppSettings}
      />

      <View
        style={{
          paddingHorizontal: 14,
          paddingVertical: 9,
          borderBottomWidth: 1,
          borderColor: theme().dividerSoft,
        }}
      >
        <SegmentedControl<AgentSettingsTab>
          value={props.activeTab}
          onChange={props.onChangeTab}
          options={[
            {
              value: "model",
              label: "模型",
              dotColor: () =>
                hasAuth(getProviderForRole("control").preset.id) ? null : theme().amber,
            },
            { value: "memory", label: "记忆" },
            { value: "capabilities", label: "能力" },
          ]}
        />
      </View>

      <Scroll style={{ flex: 1 }}>
        <View style={{ paddingHorizontal: 14, paddingVertical: 14, gap: 16 }}>
          <If when={props.activeTab() === "model"}>
            <View style={{ gap: 16 }}>
              {/* Section 1: Mode-First Model Slots */}
              <View>
                <SettingsGroupHeader
                  title="模型分配"
                  icon={cpuIcon}
                  right="按用途自由搭配"
                />
                <View style={settingsCardStyle()}>
                  <Each of={ROLE_META} key={(r) => r.id}>
                    {(roleMeta) => {
                      const slot = () => getProviderForRole(roleMeta().id);
                      const isExpanded = () => expandedRole() === roleMeta().id;
                      const slotAuthed = () => hasAuth(slot().preset.id);
                      return (
                        <View>
                          <Button
                            onPress={() => toggleRolePicker(roleMeta().id)}
                            style={{
                              minHeight: 46,
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              paddingHorizontal: 14,
                              paddingVertical: 8,
                              gap: 10,
                              borderBottomWidth: 1,
                              borderColor: theme().dividerSoft,
                              backgroundColor: isExpanded()
                                ? theme().bgSubtleSurface
                                : "transparent",
                              ...TRANSITION_FAST,
                            }}
                            hoverStyle={{ backgroundColor: theme().bgRowHover }}
                          >
                            <View style={{ gap: 1, flexShrink: 0 }}>
                              <Text
                                style={{
                                  ...TEXT_BASE,
                                  fontSize: 12,
                                  fontWeight: "500",
                                  color: theme().textPrimary,
                                }}
                              >
                                {roleMeta().title}
                              </Text>
                              <Text
                                style={{
                                  ...TEXT_BASE,
                                  fontSize: 10,
                                  color: theme().textFaint,
                                }}
                              >
                                {roleMeta().subtitle}
                              </Text>
                            </View>

                            <View
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: 6,
                                flex: 1,
                                justifyContent: "flex-end",
                                minWidth: 0,
                              }}
                            >
                              <StatusDot
                                color={slotAuthed() ? theme().emerald : theme().amber}
                                size={3.5}
                              />
                              <Text
                                style={{
                                  ...TEXT_BASE,
                                  fontSize: 11.5,
                                  numberOfLines: 1,
                                  color: theme().textSecondary,
                                }}
                              >
                                {`${slot().preset.shortName} · ${slot().model}`}
                              </Text>
                              <Text
                                style={{
                                  ...TEXT_BASE,
                                  fontSize: 10,
                                  color: theme().textFaint,
                                }}
                              >
                                {isExpanded() ? "▴" : "▾"}
                              </Text>
                            </View>
                          </Button>

                          {/* Independent Thinking Level for this slot */}
                          <View
                            style={{
                              minHeight: 34,
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              paddingHorizontal: 14,
                              paddingVertical: 5,
                              gap: 10,
                              borderBottomWidth: 1,
                              borderColor: theme().dividerSoft,
                              backgroundColor: theme().bgCard,
                            }}
                          >
                            <Text
                              style={{
                                ...TEXT_BASE,
                                fontSize: 10.5,
                                color: theme().textFaint,
                              }}
                            >
                              思考等级
                            </Text>
                            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                              <Each of={THINKING_LEVEL_OPTIONS} key={(opt) => opt.value}>
                                {(opt) => (
                                  <ChoiceChip
                                    label={opt().label}
                                    selected={() => slot().thinkingLevel === opt().value}
                                    onPress={() => {
                                      setModelSlotThinkingLevel(roleMeta().id, opt().value);
                                      playSfx("confirm");
                                    }}
                                  />
                                )}
                              </Each>
                            </View>
                          </View>

                          <If when={isExpanded()}>{renderRolePicker(roleMeta().id)}</If>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </View>

              {/* Section 2: Unified Provider Credentials */}
              <View>
                <SettingsGroupHeader
                  title="服务商配置"
                  dotColor={hasAuth(active().preset.id) ? theme().emerald : theme().amber}
                  right={
                    active().preset.id === LOCAL_MLX_PROVIDER_ID
                      ? localBrainReady()
                        ? "本地主脑已就绪 · 免密钥"
                        : localBrainDownloading()
                          ? "正在下载本地主脑…"
                          : "可选 · 未下载"
                      : hasAuth(active().preset.id)
                        ? "已配置"
                        : "未配置密钥"
                  }
                />
                <View style={settingsCardStyle()}>
                  <View
                    style={{
                      paddingHorizontal: 14,
                      paddingVertical: 12,
                      gap: 10,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <View style={{ gap: 6 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                        海外
                      </Text>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        <Each of={overseas()} key={(p) => p.id}>
                          {(p) => renderProviderChip(p)}
                        </Each>
                      </View>
                    </View>

                    <View style={{ gap: 6 }}>
                      <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                        国内与自定义
                      </Text>
                      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        <Each of={domestic()} key={(p) => p.id}>
                          {(p) => renderProviderChip(p)}
                        </Each>
                      </View>
                    </View>
                  </View>

                  <View
                    style={{
                      height: 38,
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 14,
                      borderBottomWidth: 1,
                      borderColor: theme().dividerSoft,
                    }}
                  >
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 12,
                        fontWeight: "600",
                        color: theme().textPrimary,
                      }}
                    >
                      {active().preset.name}
                    </Text>
                    <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                      实时对话与桌面操控共用
                    </Text>
                  </View>

                  <If when={active().preset.id === LOCAL_MLX_PROVIDER_ID}>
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
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                            <StatusDot
                              color={
                                localBrainReady()
                                  ? theme().emerald
                                  : localBrainDownloading()
                                    ? theme().amber
                                    : localBrainError()
                                      ? theme().rose
                                      : theme().textFaint
                              }
                              size={3.5}
                              pulse={localBrainDownloading()}
                            />
                            <Text
                              style={{
                                ...TEXT_BASE,
                                fontSize: 12,
                                fontWeight: "500",
                                color: theme().textPrimary,
                              }}
                            >
                              Qwen3.5-4B-MLX-4bit 离线主脑
                            </Text>
                            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                              可选
                            </Text>
                          </View>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10.5,
                              color: localBrainError() ? theme().rose : theme().textMuted,
                              numberOfLines: 1,
                            }}
                          >
                            {localBrainDetail()}
                          </Text>
                        </View>

                        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                          <If when={!localBrainReady() && !localBrainDownloading()}>
                            <UIButton
                              label={localBrainError() ? "重试下载" : "下载本地主脑"}
                              variant="primary"
                              size="md"
                              onPress={() => {
                                playSfx("confirm");
                                void downloadVoiceModel("brain");
                              }}
                            />
                          </If>
                          <If when={localBrainDownloading()}>
                            <UIButton
                              label="取消"
                              variant="danger"
                              size="md"
                              onPress={() => {
                                playSfx("stop");
                                void cancelVoiceDownload("brain");
                              }}
                            />
                          </If>
                          <If when={localBrainReady()}>
                            <IconButton
                              icon={trashIcon}
                              danger
                              tooltip="删除本地大模型主脑"
                              onPress={() => {
                                playSfx("back");
                                void deleteVoiceModel("brain");
                              }}
                            />
                          </If>
                        </View>
                      </View>
                      <If when={localBrainDownloading()}>
                        <DownloadProgressBar
                          progress={localBrainState().progress}
                          indeterminate={localBrainIndeterminate()}
                        />
                      </If>
                    </View>
                  </If>

                  <If when={active().preset.id !== LOCAL_MLX_PROVIDER_ID}>
                    <View
                      style={{
                        minHeight: 42,
                        flexDirection: "row",
                        alignItems: "center",
                        paddingHorizontal: 14,
                        gap: 10,
                        borderBottomWidth: 1,
                        borderColor: theme().dividerSoft,
                      }}
                    >
                      <Text
                        style={{ ...TEXT_BASE, width: 68, fontSize: 11.5, color: theme().textMuted }}
                      >
                        API 密钥
                      </Text>
                      <Input
                        masked
                        value={active().creds.apiKey}
                        onChange={({ value }) => updateActiveCredentials({ apiKey: value })}
                        placeholder={active().preset.keyHint}
                        style={inlineInputStyle()}
                      />
                    </View>
                  </If>

                  <View
                    style={{
                      minHeight: 42,
                      flexDirection: "row",
                      alignItems: "center",
                      paddingHorizontal: 14,
                      gap: 10,
                    }}
                  >
                    <Text
                      style={{ ...TEXT_BASE, width: 68, fontSize: 11.5, color: theme().textMuted }}
                    >
                      服务地址
                    </Text>
                    <Input
                      value={active().creds.baseUrl}
                      onChange={({ value }) => updateActiveCredentials({ baseUrl: value })}
                      placeholder={active().preset.defaultBaseUrl}
                      style={{ ...inlineInputStyle(), fontSize: 11.5, color: theme().textSecondary }}
                    />
                  </View>
                </View>
              </View>
            </View>
          </If>

          <If when={props.activeTab() === "memory"}>
            <View style={{ gap: 16 }}>
              <MemoryCompanionSettingsSection />
              <KnowledgeAndProactiveSettingsSection />
            </View>
          </If>

          <If when={props.activeTab() === "capabilities"}>
            <View style={{ gap: 16 }}>
              <WebSearchSettingsSection />
              <SkillsAndMcpSettingsSection />
            </View>
          </If>
        </View>
      </Scroll>

      <View style={footerBarStyle()}>
        <Text
          style={{
            ...TEXT_BASE,
            flex: 1,
            fontSize: 11,
            paddingLeft: 4,
            numberOfLines: 1,
            color: testResult()
              ? testResult()?.ok
                ? theme().emerald
                : theme().rose
              : theme().textMuted,
          }}
        >
          {testResult()?.text ?? ""}
        </Text>
        <UIButton
          label={testing() ? "测试中…" : "测试连接"}
          variant="primary"
          size="md"
          disabled={() => testing()}
          onPress={() => void runTest()}
        />
      </View>
    </View>
  );
}
