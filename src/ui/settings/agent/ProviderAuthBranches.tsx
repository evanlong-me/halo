import { chevronDownIcon, cpuIcon } from "../../icons";
import { openUrl, Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { playSfx } from "../../../agent/voice/sfx";
import { fetchProviderModels, testConnection, warmUpProviderTls } from "../../../llm/protocol";
import {
  cancelOAuthLogin,
  codexLocalAuthAvailable,
  importCodexLocalAuth,
  loadOAuthSessions,
  oauthSessions,
  resolveOAuthRequestAuth,
  signOutOAuthProvider,
  startGitHubCopilotDeviceLogin,
  startOpenAiOAuthLogin,
  type OAuthProviderId,
} from "../../../llm/auth/oauth";
import {
  catalogCacheKey,
  evaluateDecisionModelEligibility,
  evaluateModelForRole,
  evaluateProviderForRole,
  getActiveProvider,
  getControlProvider,
  getDecisionProvider,
  getFetchedModelsForProvider,
  getMergedCatalogForProvider,
  getProviderCreds,
  getProviderForRole,
  getProviderPlan,
  hasCredentialsAuth,
  hasProviderAuth,
  hasPublicModelsEndpoint,
  inferModelReleaseTimestamp,
  isProviderUsingOAuth,
  PROVIDERS,
  resolveEffectiveKeyHint,
  resolveEffectiveProtocol,
  setActiveProviderId,
  setControlFastThinkingLevel,
  setDecisionSlotEnabled,
  setModelSlot,
  setModelSlotThinkingLevel,
  setProviderPlan,
  settings,
  syncOpenRouterCatalog,
  THINKING_LEVEL_OPTIONS,
  updateActiveCredentials,
  type ModelCatalogEntry,
  type ModelRoleId,
  type ProviderCredentials,
  type ProviderPreset,
  type ThinkingLevel,
} from "../../../llm/providers";
import { Native } from "../../../native";
import { DecisionSlotControls } from "./DecisionSlotControls";
import {
  KnowledgeAndProactiveSettingsSection,
  MemoryCompanionSettingsSection,
  SkillsAndMcpSettingsSection,
  WebSearchSettingsSection,
} from "../assistant";
import {
  ChoiceChip,
  footerBarStyle,
  PageHeader,
  PillToggle,
  SegmentedControl,
  settingsCardStyle,
  SettingsGroupHeader,
  SmoothTabTransition,
  StatusDot,
  SvgIcon,
  UIButton,
} from "../../primitives";
import { TEXT_BASE, THEME, theme, TRANSITION_FAST } from "../../theme";


export interface ProviderAuthBranchesProps {
  active: () => ReturnType<typeof getActiveProvider>;
  activePlan: () => ReturnType<typeof getProviderPlan>;
  activeUsesOAuth: () => boolean;
  activeOAuthSession: () => ReturnType<typeof oauthSessions>["openai"] | null;
  oauthBusy: { (): boolean; set: (v: boolean) => void };
  copiedDeviceCode: { (): boolean; set: (v: boolean) => void };
  fetchingCustomModels: { (): boolean; set: (v: boolean) => void };
  customFetchedModels: () => ReturnType<typeof getFetchedModelsForProvider>;
  testResult: { (): { ok: boolean; text: string } | null; set: (v: { ok: boolean; text: string } | null) => void };
  runOAuthSignIn: (id: OAuthProviderId) => Promise<void>;
  runImportCodexAuth: () => Promise<void>;
  runOAuthRefresh: (id: OAuthProviderId) => Promise<void>;
  runOAuthSignOut: (id: OAuthProviderId) => Promise<void>;
  copyAndOpenDeviceFlow: (code: string, url: string) => Promise<void>;
  fetchCustomModelsList: () => Promise<void>;
  clearAutoFetchForProvider: (id: string) => void;
  inlineInputStyle: () => Record<string, unknown>;
}

export function ProviderAuthBranches(p: ProviderAuthBranchesProps) {
  const { active, activePlan, activeUsesOAuth, activeOAuthSession, oauthBusy, copiedDeviceCode, fetchingCustomModels, customFetchedModels, testResult, runOAuthSignIn, runImportCodexAuth, runOAuthRefresh, runOAuthSignOut, copyAndOpenDeviceFlow, fetchCustomModelsList, clearAutoFetchForProvider, inlineInputStyle } = p;
  return (
    <View style={{ gap: 10 }}>
                  <If when={activeUsesOAuth()}>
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
                              {activeOAuthSession()?.accountLabel ?? "订阅已连接"}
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
                              label={oauthBusy() ? "刷新中…" : "刷新"}
                              variant="ghost"
                              size="sm"
                              disabled={() => oauthBusy()}
                              onPress={() =>
                                void runOAuthRefresh(active().preset.id as OAuthProviderId)
                              }
                            />
                            <UIButton
                              label="退出"
                              variant="ghost"
                              size="sm"
                              tone={() => "rose"}
                              disabled={() => oauthBusy()}
                              onPress={() =>
                                void runOAuthSignOut(active().preset.id as OAuthProviderId)
                              }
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
                                label={copiedDeviceCode() ? "已复制 · 打开" : "复制并打开"}
                                variant="primary"
                                size="sm"
                                onPress={() => {
                                  const df = activeOAuthSession()?.deviceFlow;
                                  if (df) void copyAndOpenDeviceFlow(df.userCode, df.verificationUri);
                                }}
                              />
                              <UIButton
                                label="取消"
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
                            在 GitHub 页面输入上方配对码，完成授权后会自动连接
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
                                ? "正在完成订阅授权…"
                                : active().preset.id === "openai"
                                  ? "请在浏览器中完成 ChatGPT 登录…"
                                  : "正在获取 GitHub 授权码…"}
                            </Text>
                          </View>
                          <UIButton
                            label="取消"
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
                                ? "直接登录现有 ChatGPT Plus / Pro / Team 订阅，无需额外购买 API"
                                : "通过 GitHub 设备授权连接现有 Copilot 订阅")}
                          </Text>
                          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
                            <If
                              when={
                                active().preset.id === "openai" && codexLocalAuthAvailable()
                              }
                            >
                              <UIButton
                                label="导入 Codex"
                                variant="secondary"
                                size="sm"
                                disabled={() => oauthBusy()}
                                onPress={() => void runImportCodexAuth()}
                              />
                            </If>
                            <UIButton
                              label={
                                active().preset.id === "openai"
                                  ? "登录 ChatGPT"
                                  : "登录 GitHub"
                              }
                              variant="primary"
                              size="sm"
                              disabled={() => oauthBusy()}
                              onPress={() =>
                                void runOAuthSignIn(active().preset.id as OAuthProviderId)
                              }
                            />
                          </View>
                        </View>
                      </If>
                    </View>
                  </If>

                  {/* Branch B: Dedicated Custom API Form (Relay / OneAPI / Local Ollama / LM Studio) */}
                  <If when={!activeUsesOAuth() && active().preset.id === "custom"}>
                    <View>
                      <View
                        style={{
                          minHeight: 38,
                          flexDirection: "row",
                          alignItems: "center",
                          paddingHorizontal: 14,
                          paddingVertical: 6,
                          gap: 10,
                          borderBottomWidth: 1,
                          borderColor: theme().dividerSoft,
                        }}
                      >
                        <Text
                          style={{
                            ...TEXT_BASE,
                            width: 68,
                            fontSize: 11,
                            color: theme().textMuted,
                            flexShrink: 0,
                          }}
                        >
                          常用预设
                        </Text>
                        <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                          <ChoiceChip
                            label="本地 Ollama"
                            selected={() =>
                              active().creds.baseUrl.trim() === "http://127.0.0.1:11434/v1"
                            }
                            onPress={() => {
                              updateActiveCredentials({
                                baseUrl: "http://127.0.0.1:11434/v1",
                                apiKey: active().creds.apiKey || "ollama",
                              });
                              playSfx("confirm");
                            }}
                          />
                          <ChoiceChip
                            label="LM Studio"
                            selected={() =>
                              active().creds.baseUrl.trim() === "http://127.0.0.1:1234/v1"
                            }
                            onPress={() => {
                              updateActiveCredentials({
                                baseUrl: "http://127.0.0.1:1234/v1",
                                apiKey: active().creds.apiKey || "lm-studio",
                              });
                              playSfx("confirm");
                            }}
                          />
                          <ChoiceChip
                            label="清空重填"
                            selected={() => false}
                            onPress={() => {
                              updateActiveCredentials({ baseUrl: "", apiKey: "", model: "" });
                              testResult.set(null);
                              playSfx("back");
                            }}
                          />
                        </View>
                      </View>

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
                          接口地址
                        </Text>
                        <Input
                          value={active().creds.baseUrl}
                          onChange={({ value }) => updateActiveCredentials({ baseUrl: value })}
                          placeholder="https://your-relay.com/v1（必填）"
                          style={{ ...inlineInputStyle(), fontSize: 11.5, color: theme().textSecondary }}
                        />
                      </View>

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
                          placeholder="sk-...（中转站必填，本地模型可留空）"
                          style={inlineInputStyle()}
                        />
                      </View>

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
                          模型名称
                        </Text>
                        <Input
                          value={active().creds.model}
                          onChange={({ value }) => {
                            updateActiveCredentials({ model: value });
                            if (settings().modelSlots.control.providerId === "custom" && value.trim()) {
                              setModelSlot("control", { providerId: "custom", model: value.trim() });
                            }
                          }}
                          placeholder="例如 gpt-4o / claude-sonnet-4 / qwen2.5"
                          style={inlineInputStyle()}
                        />
                        <UIButton
                          label={fetchingCustomModels() ? "拉取中…" : "拉取列表"}
                          variant="secondary"
                          size="sm"
                          disabled={() => fetchingCustomModels()}
                          onPress={() => void fetchCustomModelsList()}
                        />
                      </View>

                      <If when={customFetchedModels().length > 0}>
                        <View
                          style={{
                            paddingHorizontal: 14,
                            paddingBottom: 10,
                            paddingTop: 6,
                            gap: 6,
                            borderTopWidth: 0.5,
                            borderColor: theme().dividerSoft,
                          }}
                        >
                          <Text style={{ ...TEXT_BASE, fontSize: 10, color: theme().textFaint }}>
                            点选已拉取的模型（共 {customFetchedModels().length} 个）：
                          </Text>
                          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                            <Each of={customFetchedModels().slice(0, 12)} key={(m) => m.id}>
                              {(m) => (
                                <ChoiceChip
                                  label={m().id}
                                  selected={() => active().creds.model.trim() === m().id}
                                  onPress={() => {
                                    updateActiveCredentials({ model: m().id });
                                    if (settings().modelSlots.control.providerId === "custom") {
                                      setModelSlot("control", { providerId: "custom", model: m().id });
                                    }
                                    playSfx("confirm");
                                  }}
                                />
                              )}
                            </Each>
                          </View>
                        </View>
                      </If>
                    </View>
                  </If>

                  {/* Branch C: Standard API Key & Optional Custom Endpoint */}
                  <If when={!activeUsesOAuth() && active().preset.id !== "custom"}>
                    <View>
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
                          placeholder={resolveEffectiveKeyHint(active().preset, active().creds)}
                          style={inlineInputStyle()}
                        />
                      </View>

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
                          接口地址
                        </Text>
                        <Input
                          value={active().creds.baseUrl}
                          onChange={({ value }) => updateActiveCredentials({ baseUrl: value })}
                          placeholder={`${activePlan()?.baseUrl ?? active().preset.defaultBaseUrl}（留空用默认）`}
                          style={{ ...inlineInputStyle(), fontSize: 11.5, color: theme().textSecondary }}
                        />
                      </View>
                    </View>
                  </If>
    </View>
  );
}
