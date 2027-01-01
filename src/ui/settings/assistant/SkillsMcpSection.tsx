import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { L } from "../../../i18n";
import { refreshIcon, slidersIcon, terminalIcon, trashIcon } from "../../icons";
import {
  authorizeAndSyncMcpServer,
  cancelMcpServerAuth,
  getActiveMcpToolRoutes,
  importExternalMcpSource,
  importMcpJsonText,
  isBuiltinMcpServer,
  mcpExternalSources,
  mcpRuntimeStates,
  mcpServers,
  removeMcpServer,
  scanExternalMcpConfigs,
  setMcpMasterEnabled,
  signOutMcpServerAuth,
  syncAllEnabledMcpServers,
  syncMcpServer,
  toggleMcpServerEnabled,
  upsertMcpServer,
  type McpServerConfig,
} from "../../../agent/tools/mcp";
import { playSfx } from "../../../agent/voice/sfx";
import { liveSyncStatus } from "../../../agent/memory/live-sync";
import { settings } from "../../../llm/providers";
import {
  ChoiceChip,
  IconButton,
  inputBoxStyle,
  PillToggle,
  settingsCardStyle,
  SettingsGroupHeader,
  StatusDot,
  UIButton,
} from "../../primitives";
import { TEXT_BASE, THEME, theme } from "../../theme";
import { McpServerEditor } from "./McpServerEditor";
import { SkillsListCard } from "./SkillsListCard";

export function SkillsAndMcpSettingsSection() {
  const showAddMcp = signal(false);
  const editingServerId = signal<string | null>(null);
  const mcpNotice = signal<string | null>(null);
  const pasteJsonMode = signal(false);
  const pasteJsonDraft = signal("");

  const activeToolsCount = () => getActiveMcpToolRoutes().length;
  const editingServer = (): McpServerConfig | null => {
    const id = editingServerId();
    if (!id) return null;
    return mcpServers().find((s) => s.id === id) ?? null;
  };

  const closeEditor = () => {
    showAddMcp.set(false);
    editingServerId.set(null);
  };

  const handleSaveMcp = async (config: McpServerConfig) => {
    const isEdit = Boolean(editingServerId());
    await upsertMcpServer(config, true);
    closeEditor();
    mcpNotice.set(
      isEdit
        ? L(`已更新「${config.name}」，正在重新连接…`, `Updated "${config.name}", reconnecting…`)
        : L(`已添加「${config.name}」，正在连接…`, `Added "${config.name}", connecting…`),
    );
    playSfx("confirm");
  };

  const handleImportJson = async () => {
    const res = await importMcpJsonText(pasteJsonDraft());
    if (res.ok) {
      pasteJsonDraft.set("");
      pasteJsonMode.set(false);
      mcpNotice.set(L(`已导入 ${res.count} 项工具`, `Imported ${res.count} server(s)`));
      playSfx("confirm");
    } else {
      mcpNotice.set(res.error || L("配置格式有误，请检查后重试", "Invalid config format"));
    }
  };

  const handleAuthorize = async (srv: McpServerConfig) => {
    playSfx("confirm");
    mcpNotice.set(
      L(
        `正在打开浏览器授权「${srv.name}」…`,
        `Opening browser to authorize "${srv.name}"…`,
      ),
    );
    const res = await authorizeAndSyncMcpServer(srv.id);
    mcpNotice.set(res.message);
    playSfx(res.ok ? "done" : "error");
  };

  return (
    <View style={{ gap: 16 }}>
      {/* Skills */}
      <SkillsListCard />

      {/* External Tools (MCP) */}
      <View>
        <SettingsGroupHeader
          title={L("扩展工具", "MCP Tools")}
          icon={terminalIcon}
          right={L(`${activeToolsCount()} 个可用`, `${activeToolsCount()} active`)}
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
              {L("启用扩展工具", "Enable MCP Tools")}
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
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              <UIButton
                label={
                  showAddMcp() && !editingServerId()
                    ? L("取消", "Cancel")
                    : L("添加工具", "Add Server")
                }
                variant="secondary"
                size="md"
                onPress={() => {
                  if (showAddMcp() && !editingServerId()) {
                    closeEditor();
                  } else {
                    editingServerId.set(null);
                    showAddMcp.set(true);
                    pasteJsonMode.set(false);
                  }
                }}
              />
              <UIButton
                label={L("粘贴配置", "Paste JSON")}
                variant="secondary"
                size="md"
                onPress={() => {
                  pasteJsonMode.set(!pasteJsonMode());
                  closeEditor();
                }}
              />
              <UIButton
                label={L("导入已有", "Import")}
                variant="secondary"
                size="md"
                onPress={async () => {
                  const found = await scanExternalMcpConfigs();
                  mcpNotice.set(
                    found.length === 0
                      ? L("未找到本机已有配置", "No existing MCP configs found")
                      : L(
                          `找到 ${found.length} 份配置，点击下方导入`,
                          `Found ${found.length} config(s) — click below to import`,
                        ),
                  );
                }}
              />
              <UIButton
                label={L("刷新", "Refresh")}
                variant="secondary"
                size="md"
                onPress={() => {
                  playSfx("confirm");
                  void syncAllEnabledMcpServers();
                  mcpNotice.set(L("正在重新连接…", "Reconnecting…"));
                }}
              />
            </View>

            <If when={mcpExternalSources().length > 0}>
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Each of={mcpExternalSources()} key={(s) => s.path}>
                  {(src) => (
                    <ChoiceChip
                      label={L(
                        `导入 ${src().source} (${Object.keys(src().servers).length})`,
                        `Import ${src().source} (${Object.keys(src().servers).length})`,
                      )}
                      selected={() => false}
                      onPress={async () => {
                        const n = await importExternalMcpSource(src());
                        mcpNotice.set(
                          n > 0
                            ? L(`已导入 ${n} 项工具`, `Imported ${n} server(s)`)
                            : L(
                                `${src().source} 的工具均已添加`,
                                `All servers from ${src().source} already added`,
                              ),
                        );
                        playSfx("confirm");
                      }}
                    />
                  )}
                </Each>
              </View>
            </If>

            <If when={showAddMcp()}>
              <McpServerEditor
                initialServer={editingServer()}
                onSave={handleSaveMcp}
                onCancel={closeEditor}
                onError={(msg) => {
                  playSfx("error");
                  mcpNotice.set(msg);
                }}
              />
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
                  placeholder={L("粘贴工具配置内容…", "Paste MCP JSON config…")}
                  onChange={({ value }) => pasteJsonDraft.set(value)}
                  style={inputBoxStyle()}
                />
                <UIButton
                  label={L("导入", "Import")}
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
                      if (st === "connecting" || st === "authorizing" || st === "auth_required") {
                        return theme().amber;
                      }
                      if (st === "error") return theme().rose;
                      return theme().textFaint;
                    };
                    const statusLabel = () => {
                      if (!srv().enabled) return L("已关闭", "Off");
                      const st = rt();
                      if (!st || st.status === "idle") return L("未连接", "Disconnected");
                      if (st.status === "connecting") return L("连接中…", "Connecting…");
                      if (st.status === "authorizing") return L("授权中…", "Authorizing…");
                      if (st.status === "auth_required") return L("需要授权", "Auth required");
                      if (st.status === "connected") {
                        return st.oauthConnected
                          ? L(`${st.tools.length} 项 · 已授权`, `${st.tools.length} tools · authorized`)
                          : L(`${st.tools.length} 项`, `${st.tools.length} tools`);
                      }
                      return L("连接失败", "Failed");
                    };
                    const showDetail = () => {
                      const st = rt();
                      return (
                        srv().enabled &&
                        (st?.status === "error" || st?.status === "auth_required") &&
                        Boolean(st?.error)
                      );
                    };
                    return (
                      <View
                        style={{
                          paddingVertical: 8,
                          gap: 4,
                          borderBottomWidth: 0.5,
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
                          <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 7 }}>
                            <StatusDot
                              color={dotColor()}
                              size={3.5}
                              pulse={rt()?.status === "connecting" || rt()?.status === "authorizing"}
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
                            <If when={isBuiltinMcpServer(srv().id)}>
                              <Text
                                style={{
                                  ...TEXT_BASE,
                                  fontSize: 9.5,
                                  color: theme().textFaint,
                                  backgroundColor: theme().bgSubtleSurface,
                                  paddingHorizontal: 5,
                                  paddingVertical: 1,
                                  borderRadius: 4,
                                  borderWidth: 0.5,
                                  borderColor: theme().dividerSoft,
                                }}
                              >
                                {L("内置", "Built-in")}
                              </Text>
                            </If>
                            <Text
                              style={{
                                ...TEXT_BASE,
                                fontSize: 10.5,
                                fontVariant: ["tabular-nums"],
                                color:
                                  !srv().enabled
                                    ? theme().textFaint
                                    : rt()?.status === "error"
                                      ? theme().rose
                                      : rt()?.status === "auth_required" || rt()?.status === "authorizing"
                                        ? theme().amber
                                        : theme().textFaint,
                              }}
                            >
                              {statusLabel()}
                            </Text>
                          </View>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                            <If when={srv().enabled && rt()?.status === "auth_required"}>
                              <UIButton
                                label={L("去授权", "Authorize")}
                                variant="secondary"
                                size="sm"
                                tone={() => "amber"}
                                onPress={() => void handleAuthorize(srv())}
                              />
                            </If>
                            <If when={srv().enabled && rt()?.status === "authorizing"}>
                              <UIButton
                                label={L("取消", "Cancel")}
                                variant="ghost"
                                size="sm"
                                onPress={() => {
                                  cancelMcpServerAuth(srv().id);
                                  playSfx("back");
                                }}
                              />
                            </If>
                            <If when={srv().enabled && rt()?.status === "connected" && Boolean(rt()?.oauthConnected)}>
                              <UIButton
                                label={L("退出授权", "Sign Out")}
                                variant="ghost"
                                size="sm"
                                onPress={() => {
                                  playSfx("back");
                                  void signOutMcpServerAuth(srv().id);
                                }}
                              />
                            </If>
                            <IconButton
                              icon={refreshIcon}
                              size="sm"
                              tooltip={L("重新连接", "Reconnect")}
                              onPress={() => void syncMcpServer(srv())}
                            />
                            <IconButton
                              icon={slidersIcon}
                              size="sm"
                              tooltip={L("编辑配置", "Edit")}
                              onPress={() => {
                                editingServerId.set(srv().id);
                                showAddMcp.set(true);
                                pasteJsonMode.set(false);
                                playSfx("confirm");
                              }}
                            />
                            <PillToggle
                              size="sm"
                              enabled={() => srv().enabled}
                              onLabel={L("开", "On")}
                              offLabel={L("关", "Off")}
                              onPress={() => {
                                playSfx("confirm");
                                void toggleMcpServerEnabled(srv().id);
                              }}
                            />
                            <If when={!isBuiltinMcpServer(srv().id)}>
                              <IconButton
                                icon={trashIcon}
                                size="sm"
                                danger
                                tooltip={L("删除", "Delete")}
                                onPress={() => {
                                  playSfx("stop");
                                  void removeMcpServer(srv().id);
                                }}
                              />
                            </If>
                          </View>
                        </View>
                        <If when={showDetail()}>
                          <Text
                            style={{
                              ...TEXT_BASE,
                              fontSize: 10,
                              paddingLeft: 11,
                              numberOfLines: 2,
                              color:
                                rt()?.status === "auth_required"
                                  ? theme().amber
                                  : theme().rose,
                            }}
                          >
                            {rt()?.error ?? ""}
                          </Text>
                        </If>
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
