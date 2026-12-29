import { isOAuthProviderConnected } from "../auth/oauth";
import { getProviderPreset, type ProtocolKind, type ProviderPlanOption, type ProviderPreset } from "./registry";
import { getProviderCreds } from "./slots";
import type { ProviderCredentials } from "./types";

export function getProviderPlan(
  preset: ProviderPreset,
  creds?: Partial<ProviderCredentials>,
): ProviderPlanOption | undefined {
  if (!preset.plans || preset.plans.length === 0) return undefined;
  const targetId = creds?.planId?.trim();
  if (targetId) {
    const found = preset.plans.find((p) => p.id === targetId);
    if (found) return found;
  }
  return preset.plans[0];
}

export function inferPlanIdFromBaseUrl(
  preset: ProviderPreset,
  rawBaseUrl: string | undefined,
): string | undefined {
  if (!preset.plans || preset.plans.length === 0) return undefined;
  const clean = (rawBaseUrl ?? "").trim().replace(/\/+$/, "").toLowerCase();
  if (clean) {
    const hit = preset.plans.find(
      (p) => p.baseUrl.trim().replace(/\/+$/, "").toLowerCase() === clean,
    );
    if (hit) return hit.id;
  }
  return preset.plans[0].id;
}

export function isProviderUsingOAuth(
  preset: ProviderPreset,
  creds?: Partial<ProviderCredentials>,
): boolean {
  if (preset.authKind === "oauth") return true;
  const plan = getProviderPlan(preset, creds);
  return plan?.authKind === "oauth";
}

export function resolveEffectiveProtocol(
  preset: ProviderPreset,
  creds?: Partial<ProviderCredentials>,
): ProtocolKind {
  const plan = getProviderPlan(preset, creds);
  return plan?.protocol ?? preset.protocol;
}

export function resolveEffectiveBaseUrl(
  preset: ProviderPreset,
  creds?: Partial<ProviderCredentials>,
): string {
  const plan = getProviderPlan(preset, creds);
  if (isProviderUsingOAuth(preset, creds)) {
    return (plan?.baseUrl || preset.defaultBaseUrl).trim().replace(/\/+$/, "");
  }
  const raw = (creds?.baseUrl ?? "").trim();
  return (raw || plan?.baseUrl || preset.defaultBaseUrl).trim().replace(/\/+$/, "");
}

export function resolveEffectiveKeyHint(
  preset: ProviderPreset,
  creds?: Partial<ProviderCredentials>,
): string {
  const plan = getProviderPlan(preset, creds);
  return plan?.keyHint ?? preset.keyHint;
}

export function resolveEffectivePlanHeaders(
  preset: ProviderPreset,
  creds?: Partial<ProviderCredentials>,
): Record<string, string> {
  const plan = getProviderPlan(preset, creds);
  return plan?.extraHeaders ? { ...plan.extraHeaders } : {};
}

export function hasCredentialsAuth(
  preset: ProviderPreset,
  creds?: Partial<ProviderCredentials>,
): boolean {
  if (preset.id === "custom") {
    const baseUrl = (creds?.baseUrl ?? "").trim();
    if (!baseUrl) return false;
    const low = baseUrl.toLowerCase();
    if (
      low.startsWith("http://127.0.0.1") ||
      low.startsWith("http://localhost") ||
      low.startsWith("http://[::1]")
    ) {
      return true;
    }
    return Boolean(creds?.apiKey?.trim() || creds?.model?.trim());
  }
  if (isProviderUsingOAuth(preset, creds)) {
    return isOAuthProviderConnected(preset.id);
  }
  return Boolean(creds?.apiKey?.trim());
}

export function hasProviderAuth(providerId: string): boolean {
  const { preset, creds } = getProviderCreds(providerId);
  return hasCredentialsAuth(preset, creds);
}
