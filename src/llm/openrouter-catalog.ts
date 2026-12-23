/**
 * Unified Dynamic Model Catalog backed by OpenRouter's public `/api/v1/models` registry.
 *
 * Why OpenRouter as the single live source of truth:
 *  - Public & zero-auth: works immediately out-of-the-box before users enter any API key.
 *  - Real-time & authoritative: carries real `created` timestamps, `architecture.input_modalities`
 *    (true vision support), `architecture.output_modalities` (filters out image/audio/video
 *    generators), and `supported_parameters` (true tool-calling support).
 *  - Provider-safe mapping: maps OpenRouter slugs to each direct provider's exact official API
 *    model identifier (e.g. `anthropic/claude-sonnet-5.6` -> `claude-sonnet-5-6`,
 *    `deepseek/deepseek-v4.1-flash-1214` -> `deepseek-flash` with live V4.1 label,
 *    `minimax/minimax-m4` -> `MiniMax-M4`) while keeping verbatim slugs on `openrouter`.
 */

import { Storage, signal } from "nsh";
import {
  evaluateDecisionModelEligibility,
  MEDIA_OR_NON_DECISION_MODEL_RE,
} from "./decision-eligibility";
import { isDecisionOnlyModel } from "./decision-types";
import { haloFetch } from "./network";
import {
  PROVIDER_BY_ID,
  type ModelCatalogEntry,
  type ProtocolKind,
} from "./provider-registry";

export const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models";
const OPENROUTER_CACHE_STORAGE_KEY = "halo.openrouter.catalog.v1";
const OPENROUTER_CACHE_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours

export interface RawOpenRouterModel {
  id?: string;
  canonical_slug?: string;
  name?: string;
  created?: number;
  architecture?: {
    modality?: string;
    input_modalities?: string[];
    output_modalities?: string[];
  };
  supported_parameters?: string[];
}

export interface OpenRouterSlimModel {
  id: string;
  name?: string;
  createdMs: number;
  vision: boolean;
  tools: boolean;
}

interface PersistedOpenRouterCatalog {
  fetchedAt: number;
  models: OpenRouterSlimModel[];
}

export interface OpenRouterSyncState {
  fetchedAt: number;
  models: OpenRouterSlimModel[];
  byProvider: Record<string, ModelCatalogEntry[]>;
  /** Lookup map keyed by lowercase provider-local OR full OpenRouter ID for fast capability enrichment. */
  metaByProviderAndId: Record<string, OpenRouterSlimModel>;
  /** Lookup map keyed by lowercase OpenRouter full ID or stripped suffix for generic vision checks. */
  metaByNormalizedId: Record<string, OpenRouterSlimModel>;
}

const EMPTY_STATE: OpenRouterSyncState = {
  fetchedAt: 0,
  models: [],
  byProvider: {},
  metaByProviderAndId: {},
  metaByNormalizedId: {},
};

export const openRouterCatalogState = signal<OpenRouterSyncState>(EMPTY_STATE);

const OPENROUTER_VARIANT_SUFFIX_RE =
  /:(?:batch|tee|nitro|online|exacto|extended|floor|thinking|free)$/i;

const NON_CHAT_EXTRA_RE =
  /(?:^|\/)(?:auto|bodybuilder|free|switchpoint|router)$|embedding|rerank|whisper|tts(?:[-_.]|$)|asr(?:[-_.]|$)|imagen|veo(?:[-_.]|$)|lyria|chirp|nano-banana|dall-e|moderation|seedream|seedance|wanx|cogview|cogvideo|flux|midjourney|sora|audio-preview|transcribe|babbage|davinci|safeguard|guard|shieldgemma/i;

function resolveRegistryProtocol(providerId: string): ProtocolKind {
  return PROVIDER_BY_ID.get(providerId)?.protocol ?? "openai";
}

/**
 * Parses and filters the raw OpenRouter `/api/v1/models` JSON payload into clean,
 * chat-compatible `OpenRouterSlimModel` records carrying real vision/tool/release metadata.
 */
export function parseRawOpenRouterModels(rawItems: readonly RawOpenRouterModel[]): OpenRouterSlimModel[] {
  const seen = new Set<string>();
  const out: OpenRouterSlimModel[] = [];

  for (const item of rawItems) {
    const id = String(item?.id ?? "").trim();
    if (!id || !id.includes("/") || id.startsWith("~")) continue;
    // Skip OpenRouter infrastructure routing suffixes (`:batch`, `:tee`, `:nitro`, etc.)
    if (OPENROUTER_VARIANT_SUFFIX_RE.test(id)) continue;
    if (NON_CHAT_EXTRA_RE.test(id) || MEDIA_OR_NON_DECISION_MODEL_RE.test(id)) continue;

    const inputMods = Array.isArray(item.architecture?.input_modalities)
      ? item.architecture!.input_modalities!.map((m) => String(m).toLowerCase())
      : [];
    const outputMods = Array.isArray(item.architecture?.output_modalities)
      ? item.architecture!.output_modalities!.map((m) => String(m).toLowerCase())
      : [];

    // Exclude non-text output generators (image/audio/video generation models such as nano-banana, omni video, lyria)
    if (
      outputMods.length > 0 &&
      (!outputMods.includes("text") ||
        outputMods.includes("image") ||
        outputMods.includes("audio") ||
        outputMods.includes("video"))
    ) {
      continue;
    }

    const lowKey = id.toLowerCase();
    if (seen.has(lowKey)) continue;
    seen.add(lowKey);

    const params = Array.isArray(item.supported_parameters)
      ? item.supported_parameters.map((p) => String(p).toLowerCase())
      : [];
    const createdRaw = typeof item.created === "number" && Number.isFinite(item.created) ? item.created : 0;
    const createdMs = createdRaw > 1e12 ? Math.trunc(createdRaw) : Math.trunc(createdRaw * 1000);
    const cleanName = typeof item.name === "string" ? item.name.trim() : undefined;

    out.push({
      id,
      ...(cleanName ? { name: cleanName } : {}),
      createdMs,
      vision: inputMods.includes("image"),
      tools: params.length === 0 ? true : params.includes("tools"),
    });
  }

  return out;
}

function formatShortDisplayLabel(rawName: string | undefined, modelId: string): string | undefined {
  if (!rawName) return undefined;
  // Strip redundant vendor prefix like "DeepSeek: DeepSeek V4.1 Flash (1214)" -> "DeepSeek V4.1 Flash (1214)"
  const stripped = rawName.replace(/^[^:]{2,28}:\s*/, "").trim();
  if (!stripped || stripped.toLowerCase() === modelId.toLowerCase()) return undefined;
  return stripped;
}

function capitalizeMiniMaxModelId(raw: string): string {
  // Official MiniMax direct API uses `MiniMax-M4`, `MiniMax-M3.1-Flash`, `MiniMax-M2.5`, `MiniMax-Text-01`
  const m = /^minimax-(.+)$/i.exec(raw);
  if (!m) return raw;
  const suffix = m[1]
    .split("-")
    .map((part) => {
      if (/^m\d/i.test(part)) return `M${part.slice(1)}`;
      if (/^[a-z]/i.test(part)) return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
      return part;
    })
    .join("-");
  return `MiniMax-${suffix}`;
}

export interface MappedDirectModel {
  providerId: string;
  modelId: string;
  label?: string;
}

/**
 * Maps an OpenRouter model slug (`vendor/model`) to the exact, API-compatible model identifier
 * accepted by Halo's corresponding direct provider endpoint, or `null` if the model does not
 * belong to a direct provider or has no compatible direct API equivalent.
 */
export function mapOpenRouterModelToDirectProvider(
  item: OpenRouterSlimModel,
): MappedDirectModel | null {
  const slashIdx = item.id.indexOf("/");
  if (slashIdx <= 0) return null;
  const vendor = item.id.slice(0, slashIdx).toLowerCase();
  const slug = item.id.slice(slashIdx + 1).trim();
  if (!slug || slug.includes(":")) return null;
  const lowSlug = slug.toLowerCase();

  if (vendor === "openai") {
    // Skip OpenAI web-only ChatGPT snapshots or non-API search/deep-research aliases
    if (/^(?:chatgpt-|gpt-4o-search|gpt-4o-mini-search)/i.test(lowSlug)) return null;
    return { providerId: "openai", modelId: slug };
  }

  if (vendor === "anthropic") {
    // OpenRouter uses dots (`claude-sonnet-5.6`, `claude-opus-5.5`, `claude-3.5-sonnet`),
    // while Anthropic's direct `/v1/messages` API uses hyphens (`claude-sonnet-5-6`, `claude-opus-5-5`).
    if (!lowSlug.startsWith("claude-")) return null;
    if (/^claude-(?:instant|2(?:\.|$)|3-opus|3-sonnet|3-haiku)/i.test(lowSlug)) return null;
    // Handle modern `claude-{family}-{major}.{minor}` -> `claude-{family}-{major}-{minor}`
    let directId = slug.replace(/^(claude-[a-z]+-\d+)\.(\d+)/i, "$1-$2");
    // Handle older `claude-3.5-sonnet` / `claude-3.7-sonnet` -> `claude-3-5-sonnet`
    directId = directId.replace(/^claude-(\d+)\.(\d+)-/i, "claude-$1-$2-");
    return { providerId: "anthropic", modelId: directId };
  }

  if (vendor === "google") {
    // Direct Google AI Studio endpoint supports `gemini-*` models (exclude open-weight `gemma-*`)
    if (!lowSlug.startsWith("gemini-")) return null;
    if (lowSlug.includes("omni") || lowSlug.includes("nano-banana")) return null;
    return { providerId: "gemini", modelId: slug };
  }

  if (vendor === "deepseek") {
    // Official DeepSeek direct API (`api.deepseek.com/v1`) routes latest V4.1 Flash through
    // `deepseek-flash` and V4 Pro through `deepseek-v4-pro` (plus legacy `deepseek-chat`/`deepseek-reasoner`).
    // Never emit dated OpenRouter snapshot IDs like `deepseek-v4.1-flash-1214` to `api.deepseek.com`!
    if (/^deepseek-v4(?:\.\d+)?-flash/i.test(lowSlug)) {
      const label = formatShortDisplayLabel(item.name, "deepseek-flash") ?? "DeepSeek V4.1 Flash";
      return { providerId: "deepseek", modelId: "deepseek-flash", label };
    }
    if (/^deepseek-v4(?:\.\d+)?-pro/i.test(lowSlug)) {
      const label = formatShortDisplayLabel(item.name, "deepseek-v4-pro") ?? "DeepSeek V4 Pro";
      return { providerId: "deepseek", modelId: "deepseek-v4-pro", label };
    }
    if (lowSlug === "deepseek-chat" || /^deepseek-v3(?:\.\d+)?$/i.test(lowSlug)) {
      return {
        providerId: "deepseek",
        modelId: "deepseek-chat",
        label: formatShortDisplayLabel(item.name, "deepseek-chat"),
      };
    }
    if (/^deepseek-r1\b|^deepseek-reasoner$/i.test(lowSlug)) {
      return {
        providerId: "deepseek",
        modelId: "deepseek-reasoner",
        label: formatShortDisplayLabel(item.name, "deepseek-reasoner"),
      };
    }
    return null;
  }

  if (vendor === "qwen") {
    // DashScope compatible-mode uses clean Qwen API identifiers (strip OpenRouter `-MMDD` snapshots)
    if (!lowSlug.startsWith("qwen")) return null;
    // Skip raw community/instruct/base HuggingFace quant tags that DashScope serverless doesn't serve
    if (/(?:instruct|coder-.*-instruct|-a\d+b-instruct|qwq-32b-preview|vl-.*-instruct)/i.test(lowSlug)) {
      return null;
    }
    const cleanId = slug.replace(/-(?:20\d{6}|\d{4})$/, "");
    return { providerId: "qwen", modelId: cleanId };
  }

  if (vendor === "z-ai" || vendor === "zhipu") {
    if (!lowSlug.startsWith("glm-")) return null;
    return { providerId: "zhipu", modelId: slug };
  }

  if (vendor === "moonshotai") {
    if (!lowSlug.startsWith("kimi-") && !lowSlug.startsWith("moonshot-")) return null;
    return { providerId: "kimi", modelId: slug };
  }

  if (vendor === "minimax") {
    if (!lowSlug.startsWith("minimax-")) return null;
    return { providerId: "minimax", modelId: capitalizeMiniMaxModelId(slug) };
  }

  if (vendor === "bytedance-seed") {
    // Volcano Ark prefixes Seed models with `doubao-` and uses hyphens instead of dots
    if (!lowSlug.startsWith("seed-")) return null;
    const directId = `doubao-${slug.replace(/\./g, "-")}`;
    return {
      providerId: "doubao",
      modelId: directId,
      label: formatShortDisplayLabel(item.name, directId),
    };
  }

  return null;
}

function buildCatalogEntryFromOpenRouter(
  providerId: string,
  modelId: string,
  item: OpenRouterSlimModel,
  labelOverride?: string,
): ModelCatalogEntry {
  const protocol = resolveRegistryProtocol(providerId);
  const decisionOnly = isDecisionOnlyModel(providerId, modelId);
  const decEval = evaluateDecisionModelEligibility({
    providerId,
    protocol,
    modelId,
  });
  const low = modelId.toLowerCase();
  const isBackground = !decisionOnly && item.tools && !low.includes("vl-max") && !low.includes("ui-tars");

  return {
    id: modelId,
    ...(labelOverride ? { label: labelOverride } : {}),
    releasedAt: item.createdMs,
    capabilities: {
      vision: decisionOnly ? false : item.vision,
      tools: decisionOnly ? false : item.tools,
      background: isBackground,
      decision: decEval.supported,
      decisionVision: decisionOnly ? !low.includes("1.13") : item.vision,
    },
    source: "fetched",
  };
}

/**
 * Builds per-provider `ModelCatalogEntry[]` lists and fast metadata lookup tables from a parsed
 * OpenRouter model list. When multiple OpenRouter snapshots map to the same direct provider alias
 * (e.g. `deepseek-v4.1-flash-1214` and `deepseek-v4.1-flash-1017` -> `deepseek-flash`), keeps the
 * newest snapshot's release timestamp, capabilities, and label!
 */
export function buildOpenRouterSyncState(
  models: OpenRouterSlimModel[],
  fetchedAt = Date.now(),
): OpenRouterSyncState {
  // Sort newest first so first-seen alias wins cleanly
  const sorted = [...models].sort((a, b) => {
    if (b.createdMs !== a.createdMs) return b.createdMs - a.createdMs;
    return a.id.localeCompare(b.id);
  });

  const byProviderMap: Record<string, Map<string, ModelCatalogEntry>> = {
    openrouter: new Map(),
  };
  const metaByProviderAndId: Record<string, OpenRouterSlimModel> = {};
  const metaByNormalizedId: Record<string, OpenRouterSlimModel> = {};

  for (const item of sorted) {
    // 1. Always index into `openrouter` with exact verbatim OpenRouter ID
    const orEntry = buildCatalogEntryFromOpenRouter("openrouter", item.id, item);
    const orKey = item.id.toLowerCase();
    if (!byProviderMap.openrouter.has(orKey)) {
      byProviderMap.openrouter.set(orKey, orEntry);
    }
    metaByProviderAndId[`openrouter:${orKey}`] = item;
    if (!metaByNormalizedId[orKey]) {
      metaByNormalizedId[orKey] = item;
    }

    // 2. Map into the corresponding direct official provider with API-safe model ID
    const mapped = mapOpenRouterModelToDirectProvider(item);
    if (!mapped) continue;
    const pid = mapped.providerId;
    if (!byProviderMap[pid]) {
      byProviderMap[pid] = new Map();
    }
    const directKey = mapped.modelId.toLowerCase();
    if (!byProviderMap[pid].has(directKey)) {
      byProviderMap[pid].set(
        directKey,
        buildCatalogEntryFromOpenRouter(pid, mapped.modelId, item, mapped.label),
      );
      metaByProviderAndId[`${pid}:${directKey}`] = item;
      if (!metaByNormalizedId[directKey]) {
        metaByNormalizedId[directKey] = item;
      }
    }
  }

  const byProvider: Record<string, ModelCatalogEntry[]> = {};
  for (const [pid, map] of Object.entries(byProviderMap)) {
    byProvider[pid] = [...map.values()];
  }

  return {
    fetchedAt,
    models: sorted,
    byProvider,
    metaByProviderAndId,
    metaByNormalizedId,
  };
}

/**
 * Looks up real OpenRouter metadata (vision/tools/createdMs) for any `(providerId, modelId)` pair,
 * normalizing common multi-vendor gateway prefixes (`hf:`, `Pro/`, `vendor/`).
 */
export function lookupOpenRouterMetadata(
  modelId: string,
  providerId?: string,
): OpenRouterSlimModel | null {
  const clean = modelId.trim().toLowerCase();
  if (!clean) return null;
  const st = openRouterCatalogState();
  if (providerId) {
    const exact = st.metaByProviderAndId[`${providerId.toLowerCase()}:${clean}`];
    if (exact) return exact;
  }
  const direct = st.metaByNormalizedId[clean];
  if (direct) return direct;
  // Strip common gateway routing prefixes (e.g. `hf:zai-org/glm-5.4`, `pro/zai-org/glm-5.4`)
  const strippedPrefix = clean.replace(/^(?:hf:|pro\/)/i, "");
  if (strippedPrefix !== clean && st.metaByNormalizedId[strippedPrefix]) {
    return st.metaByNormalizedId[strippedPrefix];
  }
  const lastSlash = strippedPrefix.lastIndexOf("/");
  if (lastSlash >= 0) {
    const tail = strippedPrefix.slice(lastSlash + 1);
    if (tail && st.metaByNormalizedId[tail]) {
      return st.metaByNormalizedId[tail];
    }
  }
  return null;
}

/**
 * Loads any previously cached OpenRouter catalog from persistent Storage so cold-starts
 * immediately display fresh models without waiting for the network.
 */
export async function hydrateOpenRouterCatalogCache(): Promise<void> {
  try {
    const raw = await Storage.getItem(OPENROUTER_CACHE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as PersistedOpenRouterCatalog;
    if (
      parsed &&
      typeof parsed.fetchedAt === "number" &&
      Array.isArray(parsed.models) &&
      parsed.models.length > 0
    ) {
      openRouterCatalogState.set(buildOpenRouterSyncState(parsed.models, parsed.fetchedAt));
    }
  } catch {
    // Ignore corrupt cache and re-sync cleanly from OpenRouter
  }
}

let inFlightSync: Promise<OpenRouterSyncState> | null = null;

/**
 * Syncs the unified public OpenRouter `/api/v1/models` catalog (zero API key required).
 * Deduplicates concurrent calls and caches results for 6 hours unless `force: true`.
 */
export async function syncOpenRouterCatalog(opts?: {
  force?: boolean;
  signal?: AbortSignal;
}): Promise<OpenRouterSyncState> {
  const cur = openRouterCatalogState();
  const isFresh =
    !opts?.force &&
    cur.models.length > 0 &&
    Date.now() - cur.fetchedAt < OPENROUTER_CACHE_TTL_MS;
  if (isFresh) return cur;

  if (inFlightSync && !opts?.force) {
    return inFlightSync;
  }

  const run = (async () => {
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    opts?.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => ctrl.abort(), 15_000);
    try {
      const resp = await haloFetch(OPENROUTER_MODELS_URL, {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: ctrl.signal,
      });
      if (!resp.ok) {
        throw new Error(`OpenRouter 模型列表拉取失败 (HTTP ${resp.status})`);
      }
      const data = (await resp.json().catch(() => ({}))) as {
        data?: RawOpenRouterModel[];
      };
      const parsed = parseRawOpenRouterModels(data.data ?? []);
      if (parsed.length === 0) {
        throw new Error("OpenRouter 返回的模型列表为空");
      }
      const nextState = buildOpenRouterSyncState(parsed, Date.now());
      openRouterCatalogState.set(nextState);
      const persisted: PersistedOpenRouterCatalog = {
        fetchedAt: nextState.fetchedAt,
        models: nextState.models,
      };
      void Storage.setItem(OPENROUTER_CACHE_STORAGE_KEY, JSON.stringify(persisted)).catch(
        () => undefined,
      );
      return nextState;
    } finally {
      clearTimeout(timer);
      opts?.signal?.removeEventListener("abort", onAbort);
    }
  })();

  inFlightSync = run;
  try {
    return await run;
  } finally {
    if (inFlightSync === run) {
      inFlightSync = null;
    }
  }
}

export function resetOpenRouterCatalogForTest(): void {
  openRouterCatalogState.set(EMPTY_STATE);
  inFlightSync = null;
}
