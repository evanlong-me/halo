import type { ModelCapabilities, ModelCatalogEntry, ProviderPlanOption, ProviderPreset, ProviderRegion, ProviderGroup, ProtocolHeaderProfile, ProtocolKind } from "./types";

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

export function buildCatalog(seeds: readonly ModelSeed[]): ModelCatalogEntry[] {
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

export function buildPreset(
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
export function defineGatewayProvider(spec: GatewaySpec): ProviderPreset {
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


export { SHARED_OPEN_GATEWAY_SEEDS, SHARED_SLASH_GATEWAY_SEEDS, type ModelSeed };
