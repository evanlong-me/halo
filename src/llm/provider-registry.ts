/**
 * Declarative Single Source of Truth for all Halo LLM Providers, Subscription Gateways,
 * and Domestic Coding/Token Plans.
 *
 * Adding a new OpenAI-compatible subscription gateway takes ~12 lines via `defineGatewayProvider(...)`
 * and automatically wires into Settings UI, Role Model Picker, Model Sync, Thinking Patches, and
 * OpenRouter capability enrichment with zero changes to `client.ts` or `openrouter-catalog.ts`.
 */

import {
  DEFAULT_GITHUB_COPILOT_API_BASE,
  OPENAI_CODEX_RESPONSES_URL,
} from "./oauth";

export type ProtocolKind = "openai" | "openai-responses" | "anthropic" | "gemini" | "jev";
export type ProviderAuthKind = "api_key" | "oauth";
export type ProviderRegion = "overseas" | "domestic" | "custom";
export type ProviderGroup = "overseas" | "gateway" | "domestic";
export type ProtocolHeaderProfile = "github_copilot" | "opencode";
export type ThinkingDialect =
  | "openai"
  | "openai-responses"
  | "anthropic"
  | "gemini"
  | "qwen"
  | "deepseek"
  | "kimi"
  | "gateway"
  | "custom";

export interface ModelCapabilities {
  vision: boolean;
  tools: boolean;
  background: boolean;
  decision?: boolean;
  decisionVision?: boolean;
}

export interface ModelCatalogEntry {
  id: string;
  label?: string;
  note?: string;
  recommended?: boolean;
  /** Unix timestamp in milliseconds representing when the model was released. */
  releasedAt?: number;
  capabilities: ModelCapabilities;
  source?: "builtin" | "fetched";
}

export interface ProviderPlanOption {
  id: string;
  label: string;
  subtitle: string;
  authKind: ProviderAuthKind;
  baseUrl: string;
  protocol?: ProtocolKind;
  keyHint?: string;
  extraHeaders?: Record<string, string>;
  /** Plan exposes a public unauthenticated `/models` endpoint. */
  publicModelsEndpoint?: boolean;
  /** Once live `/models` is fetched for this plan, treat it as authoritative instead of merging all OpenRouter models. */
  authoritativeFetchedCatalog?: boolean;
}

export interface ProviderPreset {
  id: string;
  name: string;
  shortName: string;
  region: ProviderRegion;
  /** Minimalist UI grouping (`overseas` | `gateway` | `domestic`). */
  group: ProviderGroup;
  /** For `gateway` providers: shown by default before expanding `+N` more gateways. */
  featured?: boolean;
  /** Marks heterogeneous multi-vendor subscription/aggregator gateways. */
  isGateway?: boolean;
  /** Provider publishes an unauthenticated `/models` catalog usable before entering an API key. */
  publicModelsEndpoint?: boolean;
  /** Once live `/models` is fetched for this provider, treat it as authoritative (enriched with OpenRouter metadata). */
  authoritativeFetchedCatalog?: boolean;
  /** Declarative wire header hook (e.g. Copilot vision/initiator, OpenCode session/request). */
  headerProfile?: ProtocolHeaderProfile;
  /** Declarative reasoning/thinking parameter dialect (defaults cleanly from `isGateway` / `protocol`). */
  thinkingDialect?: ThinkingDialect;
  protocol: ProtocolKind;
  authKind?: ProviderAuthKind;
  planLabel?: string;
  plans?: ProviderPlanOption[];
  defaultBaseUrl: string;
  defaultModel: string;
  defaultBackgroundModel?: string;
  defaultDecisionModel?: string;
  models: string[];
  catalogModels: ModelCatalogEntry[];
  supportsVision: boolean;
  keyHint: string;
}

export const DEFAULT_CONTROL_MODEL_ID = "gpt-6.1-terra";
export const DEFAULT_BACKGROUND_MODEL_ID = "gpt-6-luna";

export function utcDateMs(year: number, month: number, day: number): number {
  return Date.UTC(year, month - 1, day);
}

interface ModelSeed {
  id: string;
  date: [number, number, number];
  label?: string;
  vision?: boolean;
  tools?: boolean;
  background?: boolean;
  decision?: boolean;
  decisionVision?: boolean;
}

function buildCatalog(seeds: readonly ModelSeed[]): ModelCatalogEntry[] {
  return seeds.map((s) => ({
    id: s.id,
    ...(s.label ? { label: s.label } : {}),
    releasedAt: utcDateMs(s.date[0], s.date[1], s.date[2]),
    capabilities: {
      vision: s.vision ?? true,
      tools: s.tools ?? true,
      background: s.background ?? true,
      ...(s.decision !== undefined ? { decision: s.decision } : {}),
      ...(s.decisionVision !== undefined ? { decisionVision: s.decisionVision } : {}),
    },
    source: "builtin" as const,
  }));
}

function buildPreset(
  spec: Omit<ProviderPreset, "models" | "catalogModels"> & { seeds: readonly ModelSeed[] },
): ProviderPreset {
  const { seeds, ...rest } = spec;
  return {
    ...rest,
    models: seeds.map((s) => s.id),
    catalogModels: buildCatalog(seeds),
  };
}

/** Shared open-weight frontier seeds commonly served by OpenCode-tier subscription gateways. */
const SHARED_OPEN_GATEWAY_SEEDS: readonly ModelSeed[] = [
  { id: "deepseek-v4.1-flash", date: [2026, 12, 14], decision: true, decisionVision: true },
  { id: "minimax-m4", date: [2026, 12, 3] },
  { id: "glm-5.4", date: [2026, 12, 2] },
  { id: "qwen4-max", date: [2026, 11, 15] },
  { id: "kimi-k3.1-pro", date: [2026, 10, 23] },
  { id: "qwen3.8-flash", date: [2026, 8, 26], decision: true, decisionVision: true },
];

const SHARED_SLASH_GATEWAY_SEEDS: readonly ModelSeed[] = [
  { id: "deepseek/deepseek-v4.1-flash", date: [2026, 12, 14], decision: true, decisionVision: true },
  { id: "minimax/minimax-m4", date: [2026, 12, 3] },
  { id: "z-ai/glm-5.4", date: [2026, 12, 2] },
  { id: "qwen/qwen4-max", date: [2026, 11, 15] },
  { id: "moonshotai/kimi-k3.1-pro", date: [2026, 10, 23] },
  { id: "openai/gpt-6.2-sol", date: [2026, 9, 1] },
];

interface GatewaySpec {
  id: string;
  name: string;
  shortName: string;
  region?: ProviderRegion;
  group?: ProviderGroup;
  featured?: boolean;
  publicModelsEndpoint?: boolean;
  headerProfile?: ProtocolHeaderProfile;
  defaultBaseUrl: string;
  defaultModel?: string;
  defaultBackgroundModel?: string;
  defaultDecisionModel?: string;
  keyHint: string;
  planLabel?: string;
  plans?: ProviderPlanOption[];
  seeds?: readonly ModelSeed[];
}

/**
 * Concise declarative factory for OpenCode-tier subscription & multi-model gateways.
 * All gateways use standard OpenAI-compatible `/chat/completions` + live `/models` sync.
 */
function defineGatewayProvider(spec: GatewaySpec): ProviderPreset {
  const seeds = spec.seeds ?? SHARED_OPEN_GATEWAY_SEEDS;
  const fallbackModel = seeds[0]?.id ?? "glm-5.4";
  return buildPreset({
    id: spec.id,
    name: spec.name,
    shortName: spec.shortName,
    region: spec.region ?? "overseas",
    group: spec.group ?? "gateway",
    featured: spec.featured,
    isGateway: true,
    publicModelsEndpoint: spec.publicModelsEndpoint ?? true,
    authoritativeFetchedCatalog: true,
    headerProfile: spec.headerProfile,
    thinkingDialect: "gateway",
    protocol: "openai",
    planLabel: spec.planLabel,
    plans: spec.plans,
    defaultBaseUrl: spec.defaultBaseUrl,
    defaultModel: spec.defaultModel ?? fallbackModel,
    defaultBackgroundModel: spec.defaultBackgroundModel ?? fallbackModel,
    defaultDecisionModel: spec.defaultDecisionModel ?? fallbackModel,
    supportsVision: true,
    keyHint: spec.keyHint,
    seeds,
  });
}

export const PROVIDERS: ProviderPreset[] = [
  // ── Primary Overseas Providers ────────────────────────────────────────────
  buildPreset({
    id: "openai",
    name: "OpenAI",
    shortName: "OpenAI",
    region: "overseas",
    group: "overseas",
    protocol: "openai",
    planLabel: "接入方式",
    plans: [
      {
        id: "api",
        label: "官方 API",
        subtitle: "按量付费 API 密钥",
        authKind: "api_key",
        baseUrl: "https://api.openai.com/v1",
        protocol: "openai",
        keyHint: "sk-...",
      },
      {
        id: "chatgpt_oauth",
        label: "ChatGPT 订阅",
        subtitle: "Plus / Pro / Team 订阅",
        authKind: "oauth",
        baseUrl: OPENAI_CODEX_RESPONSES_URL,
        protocol: "openai-responses",
        authoritativeFetchedCatalog: true,
      },
    ],
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: DEFAULT_CONTROL_MODEL_ID,
    defaultBackgroundModel: DEFAULT_BACKGROUND_MODEL_ID,
    defaultDecisionModel: "gpt-6-luna",
    supportsVision: true,
    keyHint: "sk-...",
    seeds: [
      { id: "gpt-6.3-astra", date: [2026, 11, 1] },
      { id: "gpt-6.2-sol", date: [2026, 9, 1] },
      { id: DEFAULT_CONTROL_MODEL_ID, date: [2026, 7, 1] },
      { id: "gpt-6.1-sol", date: [2026, 7, 1] },
      { id: DEFAULT_BACKGROUND_MODEL_ID, date: [2026, 5, 1] },
      { id: "gpt-4.1-mini", date: [2025, 4, 14] },
    ],
  }),
  buildPreset({
    id: "github_copilot",
    name: "GitHub Copilot",
    shortName: "Copilot",
    region: "overseas",
    group: "overseas",
    isGateway: true,
    authoritativeFetchedCatalog: true,
    headerProfile: "github_copilot",
    thinkingDialect: "gateway",
    protocol: "openai",
    authKind: "oauth",
    defaultBaseUrl: DEFAULT_GITHUB_COPILOT_API_BASE,
    defaultModel: "gpt-6.2-sol",
    defaultBackgroundModel: "gpt-6-luna",
    defaultDecisionModel: "gpt-6-luna",
    supportsVision: true,
    keyHint: "",
    seeds: [
      { id: "gpt-6.3-astra", date: [2026, 11, 1] },
      { id: "gpt-6.2-sol", date: [2026, 9, 1] },
      { id: "gpt-6.1-terra", date: [2026, 7, 1] },
      { id: "gpt-6-luna", date: [2026, 5, 1], decision: true, decisionVision: true },
      { id: "gpt-4.1", date: [2025, 4, 14] },
      { id: "gpt-4.1-mini", date: [2025, 4, 14], decision: true, decisionVision: true },
    ],
  }),
  // Claude & Gemini: strictly API-key-only (no consumer OAuth subscriptions).
  buildPreset({
    id: "anthropic",
    name: "Anthropic (Claude)",
    shortName: "Claude",
    region: "overseas",
    group: "overseas",
    protocol: "anthropic",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-sonnet-5-6",
    defaultBackgroundModel: "claude-haiku-5-5",
    defaultDecisionModel: "claude-haiku-5-5",
    supportsVision: true,
    keyHint: "sk-ant-...",
    seeds: [
      { id: "claude-opus-5-6", date: [2026, 12, 21] },
      { id: "claude-sonnet-5-6", date: [2026, 12, 21] },
      { id: "claude-fable-5-2", date: [2026, 11, 9] },
      { id: "claude-haiku-5-5", date: [2026, 10, 7], decision: true, decisionVision: true },
      { id: "claude-sonnet-5-5", date: [2026, 9, 28] },
      { id: "claude-opus-5-5", date: [2026, 9, 21] },
    ],
  }),
  buildPreset({
    id: "gemini",
    name: "Google Gemini",
    shortName: "Gemini",
    region: "overseas",
    group: "overseas",
    protocol: "gemini",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    defaultModel: "gemini-helium",
    defaultBackgroundModel: "gemini-3.8-flash",
    defaultDecisionModel: "gemini-decision-2",
    supportsVision: true,
    keyHint: "AIza...",
    seeds: [
      { id: "gemini-helium", date: [2026, 12, 18] },
      { id: "gemini-4-neon", date: [2026, 11, 18] },
      { id: "gemini-4-hydrogen", date: [2026, 11, 12], decision: true, decisionVision: true },
      { id: "gemini-4-carbon", date: [2026, 11, 10] },
      {
        id: "gemini-decision-2",
        date: [2026, 10, 1],
        vision: false,
        tools: false,
        background: false,
        decision: true,
        decisionVision: true,
      },
      {
        id: "gemini-decision-1",
        date: [2026, 6, 1],
        vision: false,
        tools: false,
        background: false,
        decision: true,
        decisionVision: true,
      },
      { id: "gemini-3.8-flash", date: [2026, 9, 2], decision: true, decisionVision: true },
      { id: "gemini-2.5-flash-lite", date: [2025, 6, 17], decision: true, decisionVision: true },
    ],
  }),
  buildPreset({
    id: "openrouter",
    name: "OpenRouter",
    shortName: "OpenRouter",
    region: "overseas",
    group: "gateway",
    featured: true,
    isGateway: true,
    protocol: "openai",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "openai/gpt-6.3-astra",
    defaultBackgroundModel: "google/gemini-3.8-flash",
    defaultDecisionModel: "google/gemini-decision-2",
    supportsVision: true,
    keyHint: "sk-or-v1-...",
    seeds: [
      { id: "anthropic/claude-sonnet-5.6", date: [2026, 12, 21] },
      { id: "google/gemini-helium", date: [2026, 12, 18] },
      { id: "deepseek/deepseek-v4.1-flash-1214", date: [2026, 12, 14], decision: true, decisionVision: true },
      { id: "openai/gpt-6.3-astra", date: [2026, 12, 11] },
      { id: "minimax/minimax-m4", date: [2026, 12, 3] },
      { id: "z-ai/glm-5.4", date: [2026, 12, 2] },
      { id: "qwen/qwen4-max", date: [2026, 11, 15] },
      { id: "moonshotai/kimi-k3.1-pro", date: [2026, 10, 23] },
      {
        id: "google/gemini-decision-2",
        date: [2026, 10, 1],
        vision: false,
        tools: false,
        background: false,
        decision: true,
        decisionVision: true,
      },
      {
        id: "typesafe/jev-latest",
        date: [2026, 10, 15],
        vision: false,
        tools: false,
        background: false,
        decision: true,
        decisionVision: true,
      },
      { id: "openai/gpt-6-luna", date: [2026, 9, 22], decision: true, decisionVision: true },
      { id: "google/gemini-3.8-flash", date: [2026, 9, 2], decision: true, decisionVision: true },
    ],
  }),
  buildPreset({
    id: "typesafe",
    name: "TypeSafe AI（决策专用）",
    shortName: "Jev",
    region: "overseas",
    group: "overseas",
    protocol: "jev",
    defaultBaseUrl: "https://api.typesafe.ai/v1",
    defaultModel: "jev-latest",
    defaultDecisionModel: "jev-latest",
    supportsVision: true,
    keyHint: "ts_...",
    seeds: [
      { id: "jev-latest", date: [2026, 11, 1], vision: false, tools: false, background: false, decision: true, decisionVision: true },
      { id: "jev-1.16.0", date: [2026, 10, 15], vision: false, tools: false, background: false, decision: true, decisionVision: true },
      { id: "jev-1.14.0", date: [2026, 9, 15], vision: false, tools: false, background: false, decision: true, decisionVision: true },
    ],
  }),

  // ── OpenCode-Tier Subscription & Multi-Model Gateways ─────────────────────
  defineGatewayProvider({
    id: "opencode",
    name: "OpenCode",
    shortName: "OpenCode",
    featured: true,
    headerProfile: "opencode",
    planLabel: "套餐线路",
    plans: [
      {
        id: "go",
        label: "Go 订阅",
        subtitle: "OpenCode Go 包月",
        authKind: "api_key",
        baseUrl: "https://opencode.ai/zen/go/v1",
        keyHint: "sk-...（OpenCode 密钥）",
      },
      {
        id: "zen",
        label: "Zen 按量",
        subtitle: "OpenCode Console 余额",
        authKind: "api_key",
        baseUrl: "https://opencode.ai/inference/openai/v1",
        keyHint: "sk-...（OpenCode 密钥）",
      },
    ],
    defaultBaseUrl: "https://opencode.ai/zen/go/v1",
    defaultModel: "deepseek-v4.1-flash",
    defaultBackgroundModel: "deepseek-v4.1-flash",
    defaultDecisionModel: "deepseek-v4.1-flash",
    keyHint: "sk-...（OpenCode 密钥）",
    seeds: [
      { id: "deepseek-v4.1-flash", date: [2026, 12, 14], decision: true, decisionVision: true },
      { id: "glm-5.3", date: [2026, 9, 1] },
      { id: "glm-5.3-flash", date: [2026, 8, 26], decision: true, decisionVision: true },
      { id: "qwen3.8-max", date: [2026, 8, 26] },
      { id: "minimax-m3", date: [2026, 5, 31] },
      { id: "kimi-k3", date: [2026, 7, 15] },
      { id: "gpt-6-luna", date: [2026, 5, 1], decision: true, decisionVision: true },
    ],
  }),
  defineGatewayProvider({
    id: "kilo",
    name: "Kilo AI (Kilo Pass)",
    shortName: "Kilo",
    featured: true,
    defaultBaseUrl: "https://ai-gateway.kilo.ai/api/v1",
    defaultModel: "z-ai/glm-5.4",
    defaultBackgroundModel: "deepseek/deepseek-v4.1-flash-1214",
    defaultDecisionModel: "deepseek/deepseek-v4.1-flash-1214",
    keyHint: "Kilo Gateway / Pass 密钥",
    seeds: [
      { id: "deepseek/deepseek-v4.1-flash-1214", date: [2026, 12, 14], decision: true, decisionVision: true },
      { id: "minimax/minimax-m4", date: [2026, 12, 3] },
      { id: "z-ai/glm-5.4", date: [2026, 12, 2] },
      { id: "qwen/qwen4-max", date: [2026, 11, 15] },
      { id: "openai/gpt-6.3-astra", date: [2026, 11, 1] },
      { id: "openai/gpt-6.2-sol", date: [2026, 9, 1] },
    ],
  }),
  defineGatewayProvider({
    id: "synthetic",
    name: "Synthetic",
    shortName: "Synthetic",
    featured: true,
    defaultBaseUrl: "https://api.synthetic.new/openai/v1",
    defaultModel: "hf:zai-org/GLM-5.3",
    defaultBackgroundModel: "hf:deepseek-ai/DeepSeek-V4.1-Flash-1214",
    defaultDecisionModel: "hf:deepseek-ai/DeepSeek-V4.1-Flash-1214",
    keyHint: "syn_...（Synthetic 订阅密钥）",
    seeds: [
      { id: "hf:deepseek-ai/DeepSeek-V4.1-Flash-1214", date: [2026, 12, 14], decision: true, decisionVision: true },
      { id: "hf:zai-org/GLM-5.3", date: [2026, 9, 1] },
      { id: "hf:moonshotai/Kimi-K3.1-Pro", date: [2026, 10, 23] },
      { id: "hf:Qwen/Qwen3.8-27B", date: [2026, 8, 26] },
      { id: "syn:large:vision", date: [2026, 12, 1] },
      { id: "syn:small:vision", date: [2026, 12, 1], decision: true, decisionVision: true },
    ],
  }),
  defineGatewayProvider({
    id: "nanogpt",
    name: "NanoGPT",
    shortName: "NanoGPT",
    featured: true,
    planLabel: "套餐线路",
    plans: [
      {
        id: "subscription",
        label: "包月订阅",
        subtitle: "NanoGPT 订阅专属线路",
        authKind: "api_key",
        baseUrl: "https://api.nano-gpt.com/api/subscription/v1",
        keyHint: "sk-nano-...（订阅密钥）",
      },
      {
        id: "payg",
        label: "按量余额",
        subtitle: "NanoGPT 通用按量网关",
        authKind: "api_key",
        baseUrl: "https://api.nano-gpt.com/api/v1",
        keyHint: "sk-nano-...",
      },
    ],
    defaultBaseUrl: "https://api.nano-gpt.com/api/subscription/v1",
    defaultModel: "z-ai/glm-5.4",
    defaultBackgroundModel: "deepseek/deepseek-v4.1-flash",
    defaultDecisionModel: "deepseek/deepseek-v4.1-flash",
    keyHint: "sk-nano-...（订阅密钥）",
    seeds: SHARED_SLASH_GATEWAY_SEEDS,
  }),
  defineGatewayProvider({
    id: "chutes",
    name: "Chutes",
    shortName: "Chutes",
    featured: false,
    defaultBaseUrl: "https://llm.chutes.ai/v1",
    defaultModel: "zai-org/GLM-5.3",
    defaultBackgroundModel: "deepseek-ai/DeepSeek-V4.1-Flash-1214-TEE",
    defaultDecisionModel: "deepseek-ai/DeepSeek-V4.1-Flash-1214-TEE",
    keyHint: "cpk_...（Chutes 订阅密钥）",
    seeds: [
      { id: "deepseek-ai/DeepSeek-V4.1-Flash-1214-TEE", date: [2026, 12, 14], decision: true, decisionVision: true },
      { id: "zai-org/GLM-5.3", date: [2026, 9, 1] },
      { id: "Qwen/Qwen4-35B-A3B-TEE", date: [2026, 11, 15] },
      { id: "moonshotai/Kimi-K3-TEE", date: [2026, 7, 15] },
    ],
  }),
  defineGatewayProvider({
    id: "ollama_cloud",
    name: "Ollama Cloud",
    shortName: "Ollama Cloud",
    featured: false,
    defaultBaseUrl: "https://ollama.com/v1",
    defaultModel: "glm-5.4",
    defaultBackgroundModel: "deepseek-v4.1-flash",
    defaultDecisionModel: "deepseek-v4.1-flash",
    keyHint: "Ollama Cloud API Key",
    seeds: [
      { id: "deepseek-v4.1-flash", date: [2026, 12, 14], decision: true, decisionVision: true },
      { id: "glm-5.4", date: [2026, 12, 2] },
      { id: "glm-5.3", date: [2026, 9, 1] },
      { id: "glm-5.3-flash", date: [2026, 8, 26], decision: true, decisionVision: true },
      { id: "minimax-m3.1-flash", date: [2026, 10, 19], decision: true, decisionVision: true },
      { id: "kimi-k2.7-code", date: [2026, 6, 1] },
    ],
  }),
  defineGatewayProvider({
    id: "requesty",
    name: "Requesty",
    shortName: "Requesty",
    featured: false,
    defaultBaseUrl: "https://router.requesty.ai/v1",
    defaultModel: "openai/gpt-6.2-sol",
    defaultBackgroundModel: "deepseek/deepseek-v4.1-flash-1214",
    defaultDecisionModel: "deepseek/deepseek-v4.1-flash-1214",
    keyHint: "rq-...（Requesty 密钥）",
    seeds: [
      { id: "deepseek/deepseek-v4.1-flash-1214", date: [2026, 12, 14], decision: true, decisionVision: true },
      { id: "openai/gpt-6.3-astra", date: [2026, 11, 1] },
      { id: "openai/gpt-6.2-sol", date: [2026, 9, 1] },
      { id: "zai/glm-5.4", date: [2026, 12, 2] },
    ],
  }),
  defineGatewayProvider({
    id: "vercel_ai",
    name: "Vercel AI Gateway",
    shortName: "Vercel",
    featured: false,
    defaultBaseUrl: "https://ai-gateway.vercel.sh/v1",
    defaultModel: "openai/gpt-6.2-sol",
    defaultBackgroundModel: "deepseek/deepseek-v4.1-flash",
    defaultDecisionModel: "deepseek/deepseek-v4.1-flash",
    keyHint: "vck_...（Vercel AI 密钥）",
    seeds: [
      { id: "deepseek/deepseek-v4.1-flash", date: [2026, 12, 14], decision: true, decisionVision: true },
      { id: "openai/gpt-6.3-astra", date: [2026, 11, 1] },
      { id: "openai/gpt-6.2-sol", date: [2026, 9, 1] },
      { id: "alibaba/qwen4-max", date: [2026, 11, 15] },
      { id: "zai/glm-5.4", date: [2026, 12, 2] },
    ],
  }),

  // ── Domestic Providers (with Coding / Token Plans) & Custom ───────────────
  buildPreset({
    id: "qwen",
    name: "通义千问 (Qwen)",
    shortName: "千问",
    region: "domestic",
    group: "domestic",
    thinkingDialect: "qwen",
    protocol: "openai",
    planLabel: "套餐线路",
    plans: [
      {
        id: "payg",
        label: "按量",
        subtitle: "百炼按量付费",
        authKind: "api_key",
        baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
        keyHint: "sk-...",
      },
      {
        id: "coding_cn",
        label: "Coding 国内",
        subtitle: "百炼 Coding Plan 国内",
        authKind: "api_key",
        baseUrl: "https://coding.dashscope.aliyuncs.com/v1",
        keyHint: "sk-sp-...（Coding Plan 密钥）",
        publicModelsEndpoint: true,
        authoritativeFetchedCatalog: true,
      },
      {
        id: "coding_intl",
        label: "Coding 国际",
        subtitle: "百炼 Coding Plan 国际",
        authKind: "api_key",
        baseUrl: "https://coding-intl.dashscope.aliyuncs.com/v1",
        keyHint: "sk-sp-...（Coding Plan 密钥）",
        publicModelsEndpoint: true,
        authoritativeFetchedCatalog: true,
      },
      {
        id: "token_plan",
        label: "Token Plan",
        subtitle: "百炼 Token Plan",
        authKind: "api_key",
        baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
        keyHint: "sk-sp-...（Token Plan 密钥）",
        authoritativeFetchedCatalog: true,
      },
    ],
    defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    defaultModel: "qwen4-max",
    defaultBackgroundModel: "qwen3.8-flash",
    defaultDecisionModel: "qwen3.8-flash",
    supportsVision: true,
    keyHint: "sk-...",
    seeds: [
      { id: "qwen4-max", date: [2026, 11, 15] },
      { id: "qwen3.8-flash", date: [2026, 8, 26], decision: true, decisionVision: true },
      { id: "qwen3.7-plus", date: [2026, 6, 2] },
      { id: "qwen3.6-plus", date: [2026, 6, 1] },
      { id: "qwen3.5-plus", date: [2026, 2, 1] },
      { id: "qwen-turbo", date: [2024, 9, 1], vision: false, decision: true, decisionVision: false },
    ],
  }),
  buildPreset({
    id: "deepseek",
    name: "DeepSeek",
    shortName: "DeepSeek",
    region: "domestic",
    group: "domestic",
    thinkingDialect: "deepseek",
    protocol: "openai",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    defaultModel: "deepseek-flash",
    defaultBackgroundModel: "deepseek-flash",
    defaultDecisionModel: "deepseek-flash",
    supportsVision: true,
    keyHint: "sk-...",
    seeds: [
      { id: "deepseek-flash", label: "DeepSeek V4.1 Flash", date: [2026, 12, 14], decision: true, decisionVision: true },
      { id: "deepseek-v4-pro", label: "DeepSeek V4 Pro", date: [2026, 8, 13], vision: false },
      { id: "deepseek-chat", date: [2024, 12, 26], vision: false, decision: true, decisionVision: false },
    ],
  }),
  buildPreset({
    id: "zhipu",
    name: "智谱 GLM",
    shortName: "智谱 GLM",
    region: "domestic",
    group: "domestic",
    thinkingDialect: "deepseek",
    protocol: "openai",
    planLabel: "套餐线路",
    plans: [
      {
        id: "payg",
        label: "按量",
        subtitle: "智谱按量付费",
        authKind: "api_key",
        baseUrl: "https://open.bigmodel.cn/api/paas/v4",
        keyHint: "id.secret",
      },
      {
        id: "coding_cn",
        label: "Coding 国内",
        subtitle: "GLM Coding Plan 国内",
        authKind: "api_key",
        baseUrl: "https://open.bigmodel.cn/api/coding/paas/v4",
        keyHint: "Coding Plan 密钥",
        authoritativeFetchedCatalog: true,
      },
      {
        id: "coding_intl",
        label: "Coding 海外",
        subtitle: "Z.ai Coding Plan",
        authKind: "api_key",
        baseUrl: "https://api.z.ai/api/coding/paas/v4",
        keyHint: "Z.ai Coding Plan 密钥",
        authoritativeFetchedCatalog: true,
      },
    ],
    defaultBaseUrl: "https://open.bigmodel.cn/api/paas/v4",
    defaultModel: "glm-5.4",
    defaultBackgroundModel: "glm-5.3-flash",
    defaultDecisionModel: "glm-5.3-flash",
    supportsVision: true,
    keyHint: "id.secret",
    seeds: [
      { id: "glm-5.4", date: [2026, 12, 2] },
      { id: "glm-5.3-flashx", date: [2026, 9, 18], decision: true, decisionVision: true },
      { id: "glm-5.3-flash", date: [2026, 8, 26], decision: true, decisionVision: true },
      { id: "glm-5v-turbo", date: [2026, 4, 1], decision: true, decisionVision: true },
      { id: "glm-4.6v", date: [2025, 12, 8], background: false },
      { id: "glm-4-flash", date: [2024, 8, 29], vision: false, decision: true, decisionVision: false },
    ],
  }),
  buildPreset({
    id: "kimi",
    name: "Kimi (Moonshot)",
    shortName: "Kimi",
    region: "domestic",
    group: "domestic",
    thinkingDialect: "kimi",
    protocol: "openai",
    planLabel: "套餐线路",
    plans: [
      {
        id: "payg",
        label: "按量",
        subtitle: "Moonshot 按量付费",
        authKind: "api_key",
        baseUrl: "https://api.moonshot.cn/v1",
        keyHint: "sk-...",
      },
      {
        id: "coding_cn",
        label: "Coding 国内",
        subtitle: "Kimi Code 订阅",
        authKind: "api_key",
        baseUrl: "https://api.kimi.com/coding/v1",
        keyHint: "sk-kimi-...（Kimi Code 密钥）",
        authoritativeFetchedCatalog: true,
        extraHeaders: {
          "User-Agent": "claude-code/1.0",
          "X-Client-Name": "claude-code",
        },
      },
      {
        id: "coding_intl",
        label: "Coding 海外",
        subtitle: "Kimi Code 国际",
        authKind: "api_key",
        baseUrl: "https://api.kimi.ai/coding/v1",
        keyHint: "sk-kimi-...（Kimi Code 密钥）",
        authoritativeFetchedCatalog: true,
        extraHeaders: {
          "User-Agent": "claude-code/1.0",
          "X-Client-Name": "claude-code",
        },
      },
    ],
    defaultBaseUrl: "https://api.moonshot.cn/v1",
    defaultModel: "kimi-k3.1-pro",
    defaultBackgroundModel: "kimi-k3",
    defaultDecisionModel: "kimi-k2-turbo-preview",
    supportsVision: true,
    keyHint: "sk-...",
    seeds: [
      { id: "kimi-k3.2-flash", date: [2026, 11, 20], decision: true, decisionVision: true },
      { id: "kimi-k3.1-pro", date: [2026, 10, 23] },
      { id: "kimi-k3.1-pro-highspeed", date: [2026, 10, 23] },
      { id: "kimi-k3", date: [2026, 7, 15] },
      { id: "kimi-k2.5", date: [2026, 1, 27] },
      { id: "kimi-k2-turbo-preview", date: [2025, 7, 11], vision: false, decision: true, decisionVision: false },
    ],
  }),
  buildPreset({
    id: "doubao",
    name: "豆包 (火山引擎 Ark)",
    shortName: "豆包",
    region: "domestic",
    group: "domestic",
    thinkingDialect: "deepseek",
    protocol: "openai",
    planLabel: "套餐线路",
    plans: [
      {
        id: "payg",
        label: "按量",
        subtitle: "火山方舟按量付费",
        authKind: "api_key",
        baseUrl: "https://ark.cn-beijing.volces.com/api/v3",
        keyHint: "Ark API Key",
      },
      {
        id: "coding",
        label: "Coding Plan",
        subtitle: "火山方舟 Coding Plan",
        authKind: "api_key",
        baseUrl: "https://ark.cn-beijing.volces.com/api/coding/v3",
        keyHint: "Coding Plan API Key",
        authoritativeFetchedCatalog: true,
      },
    ],
    defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    defaultModel: "doubao-seed-2-1-pro-260915",
    defaultBackgroundModel: "doubao-seed-2-1-lite-260915",
    defaultDecisionModel: "doubao-seed-2-1-lite-260915",
    supportsVision: true,
    keyHint: "Ark API Key",
    seeds: [
      { id: "doubao-seed-2-1-pro-260915", date: [2026, 9, 15] },
      { id: "doubao-seed-2-1-lite-260915", date: [2026, 9, 15], decision: true, decisionVision: true },
      { id: "doubao-seed-2-1-turbo-260628", date: [2026, 6, 28], decision: true, decisionVision: true },
      { id: "doubao-1-5-vision-pro", date: [2025, 1, 22] },
    ],
  }),
  buildPreset({
    id: "minimax",
    name: "MiniMax",
    shortName: "MiniMax",
    region: "domestic",
    group: "domestic",
    thinkingDialect: "gateway",
    protocol: "openai",
    planLabel: "服务区域",
    plans: [
      {
        id: "cn",
        label: "国内版",
        subtitle: "按量 / Token Plan 国内",
        authKind: "api_key",
        baseUrl: "https://api.minimaxi.com/v1",
        keyHint: "eyJ... / sk-...",
      },
      {
        id: "intl",
        label: "国际版",
        subtitle: "按量 / Coding Plan 国际",
        authKind: "api_key",
        baseUrl: "https://api.minimax.io/v1",
        keyHint: "eyJ... / sk-...",
      },
    ],
    defaultBaseUrl: "https://api.minimaxi.com/v1",
    defaultModel: "MiniMax-M4",
    defaultBackgroundModel: "MiniMax-M3.1-Flash",
    defaultDecisionModel: "MiniMax-M3.1-Flash",
    supportsVision: true,
    keyHint: "eyJ...",
    seeds: [
      { id: "MiniMax-M4", date: [2026, 12, 3] },
      { id: "MiniMax-M3.1-Flash", date: [2026, 10, 19], decision: true, decisionVision: true },
      { id: "MiniMax-M3", date: [2026, 5, 31] },
      { id: "MiniMax-M2.5", date: [2026, 2, 12], vision: false },
    ],
  }),
  defineGatewayProvider({
    id: "siliconflow",
    name: "硅基流动 (SiliconFlow)",
    shortName: "硅基流动",
    region: "domestic",
    group: "gateway",
    featured: true,
    publicModelsEndpoint: false,
    planLabel: "服务区域",
    plans: [
      {
        id: "cn",
        label: "国内版",
        subtitle: "SiliconFlow 国内加速",
        authKind: "api_key",
        baseUrl: "https://api.siliconflow.cn/v1",
        keyHint: "sk-...",
      },
      {
        id: "intl",
        label: "国际版",
        subtitle: "SiliconFlow Global",
        authKind: "api_key",
        baseUrl: "https://api.siliconflow.com/v1",
        keyHint: "sk-...",
      },
    ],
    defaultBaseUrl: "https://api.siliconflow.cn/v1",
    defaultModel: "Pro/zai-org/GLM-5.4",
    defaultBackgroundModel: "deepseek-ai/DeepSeek-V4.1-Flash",
    defaultDecisionModel: "deepseek-ai/DeepSeek-V4.1-Flash",
    keyHint: "sk-...",
    seeds: [
      { id: "deepseek-ai/DeepSeek-V4.1-Flash", date: [2026, 12, 14], decision: true, decisionVision: true },
      { id: "Pro/zai-org/GLM-5.4", date: [2026, 12, 2] },
      { id: "Qwen/Qwen4-Max", date: [2026, 11, 15] },
      { id: "Pro/moonshotai/Kimi-K3.1-Pro", date: [2026, 10, 23] },
    ],
  }),
  buildPreset({
    id: "custom",
    name: "自定义接口（中转站 / 本地）",
    shortName: "自定义接口",
    region: "custom",
    group: "domestic",
    thinkingDialect: "custom",
    authoritativeFetchedCatalog: true,
    protocol: "openai",
    defaultBaseUrl: "",
    defaultModel: "",
    supportsVision: true,
    keyHint: "sk-...（中转站密钥，本地模型可留空）",
    seeds: [],
  }),
];

export const PROVIDER_BY_ID: ReadonlyMap<string, ProviderPreset> = new Map(
  PROVIDERS.map((p) => [p.id, p]),
);

export function getProviderPreset(id: string): ProviderPreset | undefined {
  return PROVIDER_BY_ID.get(id);
}

export function resolveHeaderProfile(preset: ProviderPreset | undefined): ProtocolHeaderProfile | undefined {
  return preset?.headerProfile;
}

export function resolveThinkingDialect(
  providerId: string,
  protocol: ProtocolKind,
): ThinkingDialect {
  if (protocol === "gemini") return "gemini";
  if (protocol === "anthropic") return "anthropic";
  if (protocol === "openai-responses") return "openai-responses";
  const preset = PROVIDER_BY_ID.get(providerId);
  if (preset?.thinkingDialect) return preset.thinkingDialect;
  if (preset?.isGateway) return "gateway";
  if (providerId === "custom") return "custom";
  return "openai";
}

export function hasPublicModelsEndpoint(
  preset: ProviderPreset,
  planId?: string,
): boolean {
  const plan =
    preset.plans && preset.plans.length > 0
      ? (preset.plans.find((p) => p.id === planId?.trim()) ?? preset.plans[0])
      : undefined;
  if (typeof plan?.publicModelsEndpoint === "boolean") {
    return plan.publicModelsEndpoint;
  }
  return Boolean(preset.publicModelsEndpoint);
}

export function hasAuthoritativeFetchedCatalog(
  preset: ProviderPreset | undefined,
  planId?: string,
): boolean {
  if (!preset) return false;
  const plan =
    preset.plans && preset.plans.length > 0
      ? (preset.plans.find((p) => p.id === planId?.trim()) ?? preset.plans[0])
      : undefined;
  if (typeof plan?.authoritativeFetchedCatalog === "boolean") {
    return plan.authoritativeFetchedCatalog;
  }
  return Boolean(preset.authoritativeFetchedCatalog);
}
