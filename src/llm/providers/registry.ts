import { DOMESTIC_PROVIDERS } from "./catalog/domestic";
import { GATEWAY_PROVIDERS } from "./catalog/gateways";
import { GLOBAL_PROVIDERS } from "./catalog/global";
import type { ProtocolHeaderProfile, ProtocolKind, ProviderPreset, ThinkingDialect } from "./catalog/types";

export * from "./catalog/types";
export { DEFAULT_BACKGROUND_MODEL_ID, DEFAULT_CONTROL_MODEL_ID, utcDateMs } from "./catalog/helpers";

export const PROVIDERS: ProviderPreset[] = [
  ...GLOBAL_PROVIDERS,
  ...GATEWAY_PROVIDERS,
  ...DOMESTIC_PROVIDERS,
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
