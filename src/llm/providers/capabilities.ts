import { L } from "../../i18n";
import { evaluateDecisionModelEligibility, isDedicatedDecisionModel, MEDIA_OR_NON_DECISION_MODEL_RE } from "../decision/eligibility";
import { isDecisionOnlyModel } from "../decision/types";
import { lookupOpenRouterMetadata, openRouterCatalogState } from "./openrouter";
import { getProviderPreset, hasAuthoritativeFetchedCatalog, PROVIDERS, type ModelCapabilities, type ModelCatalogEntry, type ProviderPreset } from "./registry";
import { resolveEffectiveProtocol } from "./credentials";
import { catalogCacheKey, fetchedProviderModels, getFetchedModelsForProvider, inferModelReleaseTimestamp, isLocalModelName, isVisionModel, setFetchedProviderModels, sortCatalogByReleaseDate, TEXT_ONLY_MODELS } from "./model-metadata";
import { settings } from "./settings-store";
import type { ModelRoleId, ProviderCredentials } from "./types";

export * from "./model-metadata";

export function inferModelCapabilities(
  providerId: string,
  modelId: string,
  _supportedMethods?: string[],
  apiCreated?: number | string | null,
): ModelCatalogEntry {
  const clean = modelId.trim();
  const low = clean.toLowerCase();
  const liveMeta = lookupOpenRouterMetadata(clean, providerId);

  const isTextOnly =
    liveMeta !== null
      ? !liveMeta.vision
      : TEXT_ONLY_MODELS.has(clean) ||
        low.includes("deepseek-chat") ||
        low.includes("deepseek-reasoner") ||
        low.includes("deepseek-v4-pro") ||
        low.includes("text-01") ||
        low.includes("qwen-turbo") ||
        low.includes("glm-4-flash") ||
        (providerId === "zhipu" && low === "glm-4.6") ||
        (low.includes("-lite") && !low.includes("seed-2") && !low.includes("gemini-"));

  const isVision = !isTextOnly;
  const isTools = liveMeta ? liveMeta.tools : true;
  const isBackground =
    low.includes("mini") ||
    low.includes("flash") ||
    low.includes("lite") ||
    low.includes("haiku") ||
    low.includes("luna") ||
    low.includes("turbo") ||
    low.includes("chat") ||
    low.includes("hydrogen") ||
    low.includes("terra") ||
    low.includes("sol") ||
    low.includes("sonnet") ||
    !low.includes("vl-max");

  const decisionOnly = isDecisionOnlyModel(providerId, clean);
  const preset = PROVIDERS.find((p) => p.id === providerId);
  const effectiveProtocol = preset
    ? resolveEffectiveProtocol(preset, settings().providers[providerId])
    : "openai";
  const decEval = evaluateDecisionModelEligibility({
    providerId,
    protocol: effectiveProtocol,
    modelId: clean,
  });
  const isMediaOnly = MEDIA_OR_NON_DECISION_MODEL_RE.test(clean);
  const releasedAt =
    liveMeta && liveMeta.createdMs > 0
      ? liveMeta.createdMs
      : inferModelReleaseTimestamp(clean, apiCreated);
  return {
    id: clean,
    releasedAt,
    capabilities: {
      vision: decisionOnly || isMediaOnly ? false : isVision,
      tools: !decisionOnly && !isMediaOnly && isTools,
      background: decisionOnly || isMediaOnly ? false : isBackground,
      decision: decEval.supported,
      decisionVision: decisionOnly ? !low.includes("1.13") : !isMediaOnly && isVision,
    },
    source: "fetched",
  };
}

export function getMergedCatalogForProvider(
  providerId: string,
  planId?: string,
): ModelCatalogEntry[] {
  const preset = PROVIDERS.find((p) => p.id === providerId);
  const activePlanId = planId ?? settings().providers[providerId]?.planId;
  const builtin = preset?.catalogModels ?? [];
  const fetched = getFetchedModelsForProvider(providerId, activePlanId);
  const liveOpenRouter = openRouterCatalogState().byProvider[providerId] ?? [];

  if (fetched.length === 0 && liveOpenRouter.length === 0) {
    return sortCatalogByReleaseDate(builtin);
  }

  // Authoritative plan/subscription/gateway catalog mode:
  // When a subscription (`openai:chatgpt_oauth`, `github_copilot`), coding plan, or gateway has
  // fetched its real live `/models` list, treat THAT list as authoritative (enriched with real
  // OpenRouter vision/tools/release metadata) so users never see API-only models that the active
  // subscription or plan will reject.
  if (fetched.length > 0 && hasAuthoritativeFetchedCatalog(preset, activePlanId)) {
    const orById = new Map<string, ModelCatalogEntry>();
    for (const orItem of liveOpenRouter) {
      orById.set(orItem.id.toLowerCase(), orItem);
    }
    const enriched = fetched.map((f) => {
      const orHit = orById.get(f.id.toLowerCase());
      const meta = lookupOpenRouterMetadata(f.id, providerId);
      if (!orHit && !meta) return f;
      return {
        ...f,
        label: f.label ?? orHit?.label,
        releasedAt:
          f.releasedAt && f.releasedAt > 0
            ? f.releasedAt
            : (orHit?.releasedAt ?? meta?.createdMs ?? f.releasedAt),
        capabilities: {
          ...f.capabilities,
          vision: f.capabilities.vision ?? orHit?.capabilities.vision ?? meta?.vision ?? true,
          tools: orHit?.capabilities.tools ?? meta?.tools ?? f.capabilities.tools,
          decisionVision:
            orHit?.capabilities.decisionVision ?? meta?.vision ?? f.capabilities.decisionVision,
        },
      };
    });
    return sortCatalogByReleaseDate(enriched);
  }

  // When OpenRouter's live registry has synced for this provider, treat live data (direct `/models`
  // enriched with OpenRouter metadata + OpenRouter mapped entries) as the dynamic source of truth,
  // while preserving dedicated native decision-only models (`gemini-decision-*`, `jev-*`) and
  // any built-in fallback IDs for providers whose direct APIs use custom date-pinned slugs (Doubao).
  if (liveOpenRouter.length > 0) {
    const byId = new Map<string, ModelCatalogEntry>();

    // 1. Base layer: live OpenRouter entries mapped safely to this provider
    for (const orItem of liveOpenRouter) {
      byId.set(orItem.id.toLowerCase(), orItem);
    }

    // 2. Direct provider `/models` (fetched with user's API key): authoritative IDs, enriched with
    //    real OpenRouter vision/tools/timestamp metadata where matched
    for (const f of fetched) {
      const key = f.id.toLowerCase();
      const existing = byId.get(key);
      if (existing) {
        byId.set(key, {
          ...f,
          label: f.label ?? existing.label,
          releasedAt:
            f.releasedAt && f.releasedAt > 0 ? f.releasedAt : existing.releasedAt,
          capabilities: {
            ...f.capabilities,
            vision: existing.capabilities.vision,
            tools: existing.capabilities.tools,
            decisionVision: existing.capabilities.decisionVision ?? f.capabilities.decisionVision,
          },
        });
      } else {
        byId.set(key, f);
      }
    }

    // 3. Preserve dedicated native decision-only models (`gemini-decision-*`, `typesafe/jev-latest`)
    //    and Ark date-pinned fallback slugs not present on OpenRouter's public chat list.
    for (const b of builtin) {
      const key = b.id.toLowerCase();
      if (byId.has(key)) continue;
      if (isDecisionOnlyModel(providerId, b.id) || providerId === "doubao") {
        byId.set(key, b);
      }
    }

    return sortCatalogByReleaseDate([...byId.values()]);
  }

  // Offline / pre-sync fallback: merge builtin + direct fetched
  const fetchedById = new Map<string, ModelCatalogEntry>();
  for (const item of fetched) {
    fetchedById.set(item.id.toLowerCase(), item);
  }

  const seen = new Set<string>();
  const merged: ModelCatalogEntry[] = [];
  for (const b of builtin) {
    const key = b.id.toLowerCase();
    seen.add(key);
    const f = fetchedById.get(key);
    merged.push({
      ...b,
      releasedAt:
        f?.releasedAt && f.releasedAt > 0
          ? f.releasedAt
          : (b.releasedAt ?? inferModelReleaseTimestamp(b.id)),
    });
  }
  for (const f of fetched) {
    const key = f.id.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      merged.push(f);
    }
  }
  return sortCatalogByReleaseDate(merged);
}

export function evaluateProviderForRole(
  preset: ProviderPreset,
  role: ModelRoleId,
): { supported: boolean; reason?: string } {
  if (preset.protocol === "jev" && role !== "decision") {
    return { supported: false, reason: L("仅用于快速决策", "Decision only") };
  }
  return { supported: true };
}

export function evaluateModelForRole(
  preset: ProviderPreset,
  entry: ModelCatalogEntry,
  role: ModelRoleId,
  creds?: Partial<ProviderCredentials>,
): { supported: boolean; reason?: string } {
  const effectiveProtocol = resolveEffectiveProtocol(
    preset,
    creds ?? settings().providers[preset.id],
  );
  if (role === "decision") {
    const evalRes = evaluateDecisionModelEligibility({
      providerId: preset.id,
      protocol: effectiveProtocol,
      modelId: entry.id,
    });
    if (!evalRes.supported) {
      return { supported: false, reason: evalRes.reason ?? L("不适合快速决策", "Not for decisions") };
    }
    if (entry.capabilities.decision === false) {
      return { supported: false, reason: L("不适合快速决策", "Not for decisions") };
    }
    return { supported: true };
  }

  if (preset.protocol === "jev" || isDecisionOnlyModel(preset.id, entry.id)) {
    return { supported: false, reason: L("仅用于快速决策", "Decision only") };
  }

  if (role === "control") {
    if (!entry.capabilities.vision) {
      return { supported: false, reason: L("无视觉能力", "No vision") };
    }
    if (!entry.capabilities.tools) {
      return { supported: false, reason: L("不支持工具调用", "No tool calling") };
    }
    return { supported: true };
  }

  // background
  if (!entry.capabilities.background) {
    return { supported: false, reason: L("不适合后台任务", "Not for background") };
  }
  return { supported: true };
}

