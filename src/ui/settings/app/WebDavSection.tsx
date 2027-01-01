import { Text, View } from "nsh";
import { Input } from "nsh/base";
import { L } from "../../../i18n";
import { layersIcon } from "../../icons";
import {
  loadWebDavPassword,
  pullConfigFromWebDav,
  pushConfigToWebDav,
  resolveWebDavPaths,
  runWebDavConnectionTest,
  saveWebDavPassword,
  webdavPassword,
  webdavPasswordLoaded,
  webdavSyncState,
} from "../../../agent/system/webdav";
import { playSfx } from "../../../agent/voice/sfx";
import { DEFAULT_WEBDAV_CONFIG, setWebDavConfig, settings } from "../../../llm/providers";
import {
  inputBoxStyle,
  PillToggle,
  settingsCardStyle,
  SettingsGroupHeader,
  UIButton,
} from "../../primitives";
import { TEXT_BASE, theme } from "../../theme";

const NUTSTORE_WEBDAV_URL = "https://dav.jianguoyun.com/dav";

function formatSyncTime(ts?: number): string {
  if (!ts || !Number.isFinite(ts)) return L("尚未同步", "Not synced yet");
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${d.getMonth() + 1}/${d.getDate()} ${hh}:${mm}`;
}

export function WebDavSettingsSection() {
  if (!webdavPasswordLoaded()) {
    void loadWebDavPassword();
  }

  const cfg = () => settings().webdav ?? DEFAULT_WEBDAV_CONFIG;
  const rt = () => webdavSyncState();
  const busy = () => rt().status !== "idle";

  const statusLabel = () => {
    const s = rt().status;
    if (s === "testing") return L("测试中…", "Testing…");
    if (s === "pushing") return L("上传中…", "Pushing…");
    if (s === "pulling") return L("拉取中…", "Pulling…");
    if (s === "syncing") return L("同步中…", "Syncing…");
    if (!cfg().enabled) return L("未开启", "Off");
    if (cfg().lastSyncError) return L("上次同步失败", "Last sync failed");
    if (cfg().lastSyncAt) return formatSyncTime(cfg().lastSyncAt);
    return cfg().serverUrl.trim() ? L("已就绪", "Ready") : L("待配置", "Setup needed");
  };

  const dotColor = () => {
    const notice = rt().notice;
    if (busy()) return theme().amber;
    if (notice) return notice.ok ? theme().emerald : theme().rose;
    if (!cfg().enabled) return undefined;
    if (cfg().lastSyncError) return theme().rose;
    if (cfg().lastSyncAt) return theme().emerald;
    return cfg().serverUrl.trim() ? undefined : theme().amber;
  };

  const resolvedFilePreview = () =>
    resolveWebDavPaths("https://example.invalid", cfg().remotePath).filePath;

  const onTest = async () => {
    playSfx("send");
    const res = await runWebDavConnectionTest();
    playSfx(res.ok ? "done" : "error");
  };

  const onPush = async () => {
    playSfx("send");
    const res = await pushConfigToWebDav({ action: "push" });
    playSfx(res.ok ? "done" : "error");
  };

  const onPull = async () => {
    playSfx("send");
    const res = await pullConfigFromWebDav({ action: "pull" });
    playSfx(res.ok ? "done" : "error");
  };

  return (
    <View>
      <SettingsGroupHeader
        title={L("WebDAV 云同步", "WebDAV Sync")}
        icon={layersIcon}
        right={statusLabel()}
        dotColor={dotColor()}
      />
      <View style={settingsCardStyle()}>
        <View
          style={{
            minHeight: 50,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 8,
            gap: 10,
            borderBottomWidth: cfg().enabled ? 1 : 0,
            borderColor: theme().dividerSoft,
          }}
        >
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textPrimary }}>
              {L("启用 WebDAV 配置云同步", "Enable WebDAV Cloud Sync")}
            </Text>
            <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
              {L(
                "支持坚果云、Nextcloud、NAS 等标准 WebDAV 服务",
                "Works with Nutstore, Nextcloud, NAS, and standard WebDAV servers",
              )}
            </Text>
          </View>
          <PillToggle
            enabled={() => cfg().enabled}
            onPress={() => {
              setWebDavConfig({ enabled: !cfg().enabled });
              playSfx("confirm");
            }}
          />
        </View>

        <If when={cfg().enabled}>
          <View style={{ paddingHorizontal: 14, paddingVertical: 11, gap: 10 }}>
            <View style={{ gap: 4 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                  {L("服务器地址", "Server URL")}
                </Text>
                <If when={cfg().serverUrl.trim() !== NUTSTORE_WEBDAV_URL}>
                  <UIButton
                    label={L("填入坚果云", "Use Nutstore")}
                    variant="ghost"
                    size="sm"
                    onPress={() => {
                      setWebDavConfig({ serverUrl: NUTSTORE_WEBDAV_URL });
                      playSfx("confirm");
                    }}
                  />
                </If>
              </View>
              <Input
                value={cfg().serverUrl}
                placeholder="https://dav.jianguoyun.com/dav"
                onChange={({ value }) => setWebDavConfig({ serverUrl: value })}
                style={inputBoxStyle()}
              />
            </View>

            <View style={{ flexDirection: "row", gap: 8 }}>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                  {L("用户名", "Username")}
                </Text>
                <Input
                  value={cfg().username}
                  placeholder={L("账号邮箱 / 用户名", "Email / username")}
                  onChange={({ value }) => setWebDavConfig({ username: value })}
                  style={inputBoxStyle()}
                />
              </View>
              <View style={{ flex: 1, gap: 4 }}>
                <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                  {L("密码 / 应用密码", "Password / App Password")}
                </Text>
                <Input
                  masked
                  value={webdavPassword()}
                  placeholder={L("仅存本机加密保险库", "Stored locally in encrypted vault")}
                  onChange={({ value }) => void saveWebDavPassword(value)}
                  style={inputBoxStyle()}
                />
              </View>
            </View>

            <View style={{ gap: 4 }}>
              <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textMuted }}>
                {L(
                  `远端目录（目标文件：${resolvedFilePreview()}）`,
                  `Remote path (target: ${resolvedFilePreview()})`,
                )}
              </Text>
              <Input
                value={cfg().remotePath}
                placeholder="/Halo"
                onChange={({ value }) => setWebDavConfig({ remotePath: value })}
                style={inputBoxStyle()}
              />
            </View>

            <View
              style={{
                borderTopWidth: 1,
                borderColor: theme().dividerSoft,
                paddingTop: 8,
                gap: 6,
              }}
            >
              {renderMiniToggleRow({
                title: L("启动与变更时自动同步", "Auto-sync on startup & changes"),
                subtitle: L(
                  "配置变动 10 秒后静默上传 · 启动时按版本自动双向对齐",
                  "Uploads 10s after changes · reconciles on launch",
                ),
                enabled: () => cfg().autoSync,
                onToggle: () => {
                  setWebDavConfig({ autoSync: !cfg().autoSync });
                  playSfx("confirm");
                },
              })}
              {renderMiniToggleRow({
                title: L("包含 API 密钥与 MCP 鉴权", "Include API keys & MCP auth"),
                subtitle: L(
                  "关闭后上传前自动脱敏 · 拉取时不覆盖本机密钥",
                  "Redacts secrets on upload when off · keeps local keys on pull",
                ),
                enabled: () => cfg().includeSecrets,
                onToggle: () => {
                  setWebDavConfig({ includeSecrets: !cfg().includeSecrets });
                  playSfx("confirm");
                },
              })}
              {renderMiniToggleRow({
                title: L("同步 MCP 服务器配置", "Sync MCP server config"),
                subtitle: L(
                  "同步 mcpServers 列表并在拉取后自动重连",
                  "Syncs mcpServers and reconnects after pull",
                ),
                enabled: () => cfg().syncMcp,
                onToggle: () => {
                  setWebDavConfig({ syncMcp: !cfg().syncMcp });
                  playSfx("confirm");
                },
              })}
              {renderMiniToggleRow({
                title: L("同步记忆与人格设定", "Sync memory & persona"),
                subtitle: L(
                  "可选 · 按更新时间非破坏性合并 SOUL 与记忆条目",
                  "Optional · non-destructively merges SOUL and memories",
                ),
                enabled: () => cfg().syncMemory,
                onToggle: () => {
                  setWebDavConfig({ syncMemory: !cfg().syncMemory });
                  playSfx("confirm");
                },
              })}
            </View>

            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingTop: 4,
              }}
            >
              <UIButton
                label={rt().status === "testing" ? L("测试中…", "Testing…") : L("测试连接", "Test")}
                variant="secondary"
                size="md"
                disabled={() => busy()}
                onPress={() => void onTest()}
              />
              <UIButton
                label={rt().status === "pushing" ? L("上传中…", "Pushing…") : L("上传到云端", "Push")}
                variant="primary"
                size="md"
                disabled={() => busy()}
                onPress={() => void onPush()}
              />
              <UIButton
                label={rt().status === "pulling" ? L("拉取中…", "Pulling…") : L("从云端拉取", "Pull")}
                variant="secondary"
                size="md"
                disabled={() => busy()}
                onPress={() => void onPull()}
              />
            </View>

            <If when={Boolean(rt().notice || cfg().lastSyncError)}>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 10.5,
                  color: busy()
                    ? theme().textMuted
                    : rt().notice
                      ? rt().notice?.ok
                        ? theme().emerald
                        : theme().rose
                      : theme().rose,
                }}
              >
                {rt().notice?.text ??
                  L(
                    `上次同步失败：${cfg().lastSyncError ?? ""}`,
                    `Last sync failed: ${cfg().lastSyncError ?? ""}`,
                  )}
              </Text>
            </If>
            <If when={!rt().notice && !cfg().lastSyncError && Boolean(cfg().lastSyncAt)}>
              <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                {L(
                  `上次同步：${formatSyncTime(cfg().lastSyncAt)} · 密码仅保存在本机加密保险库`,
                  `Last synced: ${formatSyncTime(cfg().lastSyncAt)} · password stored locally`,
                )}
              </Text>
            </If>
          </View>
        </If>
      </View>
    </View>
  );
}

function renderMiniToggleRow(opts: {
  title: string;
  subtitle: string;
  enabled: () => boolean;
  onToggle: () => void;
}) {
  return (
    <View
      style={{
        minHeight: 36,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 10,
      }}
    >
      <View style={{ flex: 1, gap: 1 }}>
        <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textPrimary }}>
          {opts.title}
        </Text>
        <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
          {opts.subtitle}
        </Text>
      </View>
      <PillToggle enabled={opts.enabled} onPress={opts.onToggle} />
    </View>
  );
}
