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
    if (!net().proxyUrl.trim()) return "请填写代理地址 · 如 http://127.0.0.1:7890";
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
        right={`${modeLabel()} · ${net().http3Enabled ? "HTTP/3" : "HTTP/2"}`}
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
            borderBottomWidth: 1,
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
            <View style={{ flex: 1 }}>
              <SegmentedControl<NetworkProxyMode>
                size="md"
                value={() => net().mode}
                onChange={(mode) => {
                  setNetworkConfig({ mode });
                  testStatus.set(null);
                }}
                options={NETWORK_MODE_OPTIONS.map((opt) => ({
                  value: opt.id,
                  label: opt.label,
                }))}
              />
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
                ? `系统代理 · ${sysProxy()!.summary}`
                : "对模型、搜索、离线语音与扩展工具生效"}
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

        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 10,
            gap: 12,
            borderBottomWidth: net().mode === "custom" ? 1 : 0,
            borderColor: theme().dividerSoft,
          }}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 12, fontWeight: "500", color: theme().textPrimary }}>
              优先使用 HTTP/3（QUIC）
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
              默认使用 HTTP/2 · 开启后优先走 HTTP/3，不走 HTTP/1.1
            </Text>
          </View>
          <PillToggle
            enabled={() => Boolean(net().http3Enabled)}
            onPress={() => {
              setNetworkConfig({ http3Enabled: !net().http3Enabled });
              testStatus.set(null);
              playSfx("confirm");
            }}
          />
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
