import { ProviderOAuthBranch } from "./ProviderOAuthBranch";
import { chevronDownIcon, cpuIcon } from "../../icons";
import { openUrl, Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import { L, localizeLabel } from "../../../i18n";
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
                    <ProviderOAuthBranch
                      active={active}
                      activeOAuthSession={activeOAuthSession}
                      oauthBusy={oauthBusy}
                      copiedDeviceCode={copiedDeviceCode}
                      runOAuthSignIn={runOAuthSignIn}
                      runImportCodexAuth={runImportCodexAuth}
                      runOAuthRefresh={runOAuthRefresh}
                      runOAuthSignOut={runOAuthSignOut}
                      copyAndOpenDeviceFlow={copyAndOpenDeviceFlow}
                    />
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
                          {L("常用预设", "Presets")}
                        </Text>
                        <View style={{ flex: 1, flexDirection: "row", flexWrap: "wrap", gap: 5 }}>
                          <ChoiceChip
                            label={L("本地 Ollama", "Local Ollama")}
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
                            label={L("清空重填", "Clear")}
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
                          {L("接口地址", "Base URL")}
                        </Text>
                        <Input
                          value={active().creds.baseUrl}
                          onChange={({ value }) => updateActiveCredentials({ baseUrl: value })}
                          placeholder={L("https://your-relay.com/v1（必填）", "https://your-relay.com/v1 (required)")}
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
                          {L("API 密钥", "API Key")}
                        </Text>
                        <Input
                          masked
                          value={active().creds.apiKey}
                          onChange={({ value }) => updateActiveCredentials({ apiKey: value })}
                          placeholder={L(
                            "sk-...（中转站必填，本地模型可留空）",
                            "sk-... (optional for local models)",
                          )}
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
                          {L("模型名称", "Model")}
                        </Text>
                        <Input
                          value={active().creds.model}
                          onChange={({ value }) => {
                            updateActiveCredentials({ model: value });
                            if (settings().modelSlots.control.providerId === "custom" && value.trim()) {
                              setModelSlot("control", { providerId: "custom", model: value.trim() });
                            }
                          }}
                          placeholder={L(
                            "例如 gpt-4o / claude-sonnet-4 / qwen2.5",
                            "e.g. gpt-4o / claude-sonnet-4 / qwen2.5",
                          )}
                          style={inlineInputStyle()}
                        />
                        <UIButton
                          label={fetchingCustomModels() ? L("拉取中…", "Fetching…") : L("拉取列表", "Fetch Models")}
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
                            {L(
                              `点选已拉取的模型（共 ${customFetchedModels().length} 个）：`,
                              `Select a fetched model (${customFetchedModels().length}):`,
                            )}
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
                          {L("API 密钥", "API Key")}
                        </Text>
                        <Input
                          masked
                          value={active().creds.apiKey}
                          onChange={({ value }) => updateActiveCredentials({ apiKey: value })}
                          placeholder={localizeLabel(resolveEffectiveKeyHint(active().preset, active().creds))}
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
                          {L("接口地址", "Base URL")}
                        </Text>
                        <Input
                          value={active().creds.baseUrl}
                          onChange={({ value }) => updateActiveCredentials({ baseUrl: value })}
                          placeholder={L(
                            `${activePlan()?.baseUrl ?? active().preset.defaultBaseUrl}（留空用默认）`,
                            `${activePlan()?.baseUrl ?? active().preset.defaultBaseUrl} (leave blank for default)`,
                          )}
                          style={{ ...inlineInputStyle(), fontSize: 11.5, color: theme().textSecondary }}
                        />
                      </View>
                    </View>
                  </If>
    </View>
  );
}
