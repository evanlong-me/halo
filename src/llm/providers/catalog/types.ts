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
