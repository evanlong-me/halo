import { Text, View } from "nsh";
import { L } from "../../../i18n";
import { playSfx } from "../../../agent/voice/sfx";
import {
  cancelOAuthLogin,
  codexLocalAuthAvailable,
  oauthSessions,
  type OAuthProviderId,
} from "../../../llm/auth/oauth";
import { getActiveProvider } from "../../../llm/providers";
import { StatusDot, UIButton } from "../../primitives";
import { TEXT_BASE, THEME, theme } from "../../theme";

export interface ProviderOAuthBranchProps {
  active: () => ReturnType<typeof getActiveProvider>;
  activeOAuthSession: () => ReturnType<typeof oauthSessions>["openai"] | null;
  oauthBusy: { (): boolean; set: (v: boolean) => void };
  copiedDeviceCode: { (): boolean; set: (v: boolean) => void };
  runOAuthSignIn: (id: OAuthProviderId) => Promise<void>;
  runImportCodexAuth: () => Promise<void>;
  runOAuthRefresh: (id: OAuthProviderId) => Promise<void>;
  runOAuthSignOut: (id: OAuthProviderId) => Promise<void>;
  copyAndOpenDeviceFlow: (code: string, url: string) => Promise<void>;
}

export function ProviderOAuthBranch(p: ProviderOAuthBranchProps) {
  const {
    active,
    activeOAuthSession,
    oauthBusy,
    copiedDeviceCode,
    runOAuthSignIn,
    runImportCodexAuth,
    runOAuthRefresh,
    runOAuthSignOut,
    copyAndOpenDeviceFlow,
  } = p;

  return (
    <View>
      <If when={Boolean(activeOAuthSession()?.connected)}>
        <View
          style={{
            minHeight: 46,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 8,
            gap: 10,
          }}
        >
          <View
            style={{
              flex: 1,
              minWidth: 0,
              flexDirection: "row",
              alignItems: "center",
              gap: 7,
            }}
          >
            <StatusDot color={theme().emerald} size={4} />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 12,
                fontWeight: "500",
                numberOfLines: 1,
                color: theme().textPrimary,
              }}
            >
              {activeOAuthSession()?.accountLabel ?? L("订阅已连接", "Subscription connected")}
            </Text>
            <If when={Boolean(activeOAuthSession()?.planLabel)}>
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 10,
                  color: theme().textMuted,
                  flexShrink: 0,
                }}
              >
                {activeOAuthSession()?.planLabel ?? ""}
              </Text>
            </If>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            <UIButton
              label={oauthBusy() ? L("刷新中…", "Refreshing…") : L("刷新", "Refresh")}
              variant="ghost"
              size="sm"
              disabled={() => oauthBusy()}
              onPress={() => void runOAuthRefresh(active().preset.id as OAuthProviderId)}
            />
            <UIButton
              label={L("退出", "Sign Out")}
              variant="ghost"
              size="sm"
              tone={() => "rose"}
              disabled={() => oauthBusy()}
              onPress={() => void runOAuthSignOut(active().preset.id as OAuthProviderId)}
            />
          </View>
        </View>
      </If>

      <If
        when={
          !activeOAuthSession()?.connected &&
          activeOAuthSession()?.status === "polling_device" &&
          Boolean(activeOAuthSession()?.deviceFlow)
        }
      >
        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 11,
            gap: 8,
            backgroundColor: theme().bgSubtleSurface,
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
            <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <StatusDot color={theme().amber} size={4} pulse />
              <View
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 4,
                  borderRadius: THEME.radiusControl,
                  borderCurve: "continuous",
                  backgroundColor: theme().bgKeycap,
                  borderWidth: 0.5,
                  borderColor: theme().divider,
                }}
              >
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 13,
                    fontWeight: "600",
                    letterSpacing: 1.4,
                    color: theme().textPrimary,
                  }}
                >
                  {activeOAuthSession()?.deviceFlow?.userCode ?? ""}
                </Text>
              </View>
            </View>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 5 }}>
              <UIButton
                label={copiedDeviceCode() ? L("已复制 · 打开", "Copied · Open") : L("复制并打开", "Copy & Open")}
                variant="primary"
                size="sm"
                onPress={() => {
                  const df = activeOAuthSession()?.deviceFlow;
                  if (df) void copyAndOpenDeviceFlow(df.userCode, df.verificationUri);
                }}
              />
              <UIButton
                label={L("取消", "Cancel")}
                variant="ghost"
                size="sm"
                onPress={() => {
                  cancelOAuthLogin(active().preset.id as OAuthProviderId);
                  playSfx("confirm");
                }}
              />
            </View>
          </View>
          <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textMuted }}>
            {L(
              "在 GitHub 页面输入上方配对码，完成授权后会自动连接",
              "Enter the pairing code on GitHub to finish connecting",
            )}
          </Text>
        </View>
      </If>

      <If
        when={
          !activeOAuthSession()?.connected &&
          (activeOAuthSession()?.status === "authorizing" ||
            activeOAuthSession()?.status === "exchanging")
        }
      >
        <View
          style={{
            minHeight: 46,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 8,
            gap: 10,
            backgroundColor: theme().bgSubtleSurface,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
            <StatusDot color={theme().amber} size={4} pulse />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: theme().textSecondary }}>
              {activeOAuthSession()?.status === "exchanging"
                ? L("正在完成订阅授权…", "Completing authorization…")
                : active().preset.id === "openai"
                  ? L("请在浏览器中完成 ChatGPT 登录…", "Finish signing in with ChatGPT in your browser…")
                  : L("正在获取 GitHub 授权码…", "Requesting GitHub device code…")}
            </Text>
          </View>
          <UIButton
            label={L("取消", "Cancel")}
            variant="ghost"
            size="sm"
            onPress={() => {
              cancelOAuthLogin(active().preset.id as OAuthProviderId);
              playSfx("confirm");
            }}
          />
        </View>
      </If>

      <If
        when={
          !activeOAuthSession()?.connected &&
          activeOAuthSession()?.status !== "authorizing" &&
          activeOAuthSession()?.status !== "polling_device" &&
          activeOAuthSession()?.status !== "exchanging"
        }
      >
        <View
          style={{
            minHeight: 48,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 14,
            paddingVertical: 9,
            gap: 10,
          }}
        >
          <Text
            style={{
              ...TEXT_BASE,
              flex: 1,
              minWidth: 0,
              fontSize: 11.5,
              numberOfLines: 2,
              color: activeOAuthSession()?.error ? theme().rose : theme().textMuted,
            }}
          >
            {activeOAuthSession()?.error ||
              (active().preset.id === "openai"
                ? L(
                    "直接登录现有 ChatGPT Plus / Pro / Team 订阅，无需额外购买 API",
                    "Sign in with your ChatGPT Plus / Pro / Team subscription — no separate API key needed",
                  )
                : L(
                    "通过 GitHub 设备授权连接现有 Copilot 订阅",
                    "Connect your existing Copilot subscription via GitHub device flow",
                  ))}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
            <If when={active().preset.id === "openai" && codexLocalAuthAvailable()}>
              <UIButton
                label={L("导入 Codex", "Import Codex")}
                variant="secondary"
                size="sm"
                disabled={() => oauthBusy()}
                onPress={() => void runImportCodexAuth()}
              />
            </If>
            <UIButton
              label={
                active().preset.id === "openai"
                  ? L("登录 ChatGPT", "Sign in to ChatGPT")
                  : L("登录 GitHub", "Sign in to GitHub")
              }
              variant="primary"
              size="sm"
              disabled={() => oauthBusy()}
              onPress={() => void runOAuthSignIn(active().preset.id as OAuthProviderId)}
            />
          </View>
        </View>
      </If>
    </View>
  );
}
