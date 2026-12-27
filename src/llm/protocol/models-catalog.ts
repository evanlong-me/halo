import { haloFetch } from "../auth/network";
import { OPENAI_CODEX_CLIENT_VERSION, OPENAI_CODEX_MODELS_URL } from "../auth/oauth";
import { resolveRuntimeTarget, withOAuth401Retry } from "../auth/runtime-auth";
import {
  hasCredentialsAuth,
  hasPublicModelsEndpoint,
  inferModelCapabilities,
  isDecisionOnlyModel,
  isProviderUsingOAuth,
  resolveEffectiveBaseUrl,
  resolveEffectivePlanHeaders,
  resolveEffectiveProtocol,
  setFetchedProviderModels,
  syncOpenRouterCatalog,
  type ModelCatalogEntry,
  type ProviderCredentials,
  type ProviderPreset,
} from "../providers";
import { testDecisionConnection } from "../decision/client";
import { extractApiErrorMessage, formatFriendlyError, formatFriendlyHttpError } from "./errors";
import { callModel } from "./client";

const NON_CHAT_MODEL_RE =
  /(?:embedding|whisper|tts(?:[-_.]|$)|dall-e|moderation|imagen|veo(?:[-_.]|$)|babbage|davinci|\baqa\b|text-embedding|audio-preview|transcribe|nano-banana|image-gen|image-preview|(?:^|[-_/])image(?:[-_.]|$)|lyria|chirp|seedream|seedance|wanx|cogview|cogvideo|flux|midjourney|rerank)/i;

function isExcludedCatalogModel(modelId: string): boolean {
  return NON_CHAT_MODEL_RE.test(modelId);
}

/**
 * Fetches available models for a provider/plan and stores them under a plan-scoped catalog key
 * so switching plans (e.g. OpenAI API vs ChatGPT subscription, OpenCode Go vs Zen, Qwen PayG vs Coding)
 * never leaks stale or incompatible model lists across plans.
 */
export async function fetchProviderModels(
  preset: ProviderPreset,
  creds: ProviderCredentials,
  signal?: AbortSignal,
  opts?: { forceOpenRouter?: boolean },
): Promise<ModelCatalogEntry[]> {
  const useOAuth = isProviderUsingOAuth(preset, creds);
  const authed = hasCredentialsAuth(preset, creds);
  const planId = creds.planId;
  const effectiveProtocol = resolveEffectiveProtocol(preset, creds);

  // ChatGPT OAuth (`openai-responses`): query live Codex subscription models endpoint first
  // via unified OAuth 401 retry, falling back cleanly to OpenRouter + built-in catalog.
  if (useOAuth && preset.id === "openai") {
    try {
      const raw = await withOAuth401Retry(
        preset,
        creds,
        { signal },
        async (target) => {
          const resp = await haloFetch(
            `${OPENAI_CODEX_MODELS_URL}?client_version=${encodeURIComponent(OPENAI_CODEX_CLIENT_VERSION)}`,
            {
              method: "GET",
              headers: {
                Accept: "application/json",
                Authorization: `Bearer ${target.apiKey}`,
                ...target.headers,
              },
              signal,
            },
          );
          if (resp.status === 401) {
            throw new Error("HTTP 401: Unauthorized");
          }
          if (!resp.ok) {
            return null;
          }
          return (await resp.json().catch(() => ({}))) as {
            models?: Array<{
              slug?: string;
              id?: string;
              display_name?: string;
              visibility?: string;
              supported_in_api?: boolean;
              input_modalities?: string[];
            }>;
          };
        },
      );
      if (raw?.models && raw.models.length > 0) {
        const parseCodexItems = (requireApiFlag: boolean): ModelCatalogEntry[] => {
          const list: ModelCatalogEntry[] = [];
          for (const item of raw.models ?? []) {
            const id = String(item?.slug ?? item?.id ?? "").trim();
            if (!id || isExcludedCatalogModel(id)) continue;
            if (item.visibility === "hide") continue;
            if (requireApiFlag && item.supported_in_api === false) continue;
            const entry = inferModelCapabilities(preset.id, id);
            if (
              typeof item.display_name === "string" &&
              item.display_name.trim() &&
              item.display_name.trim() !== id
            ) {
              entry.label = item.display_name.trim();
            }
            if (Array.isArray(item.input_modalities) && item.input_modalities.length > 0) {
              entry.capabilities.vision = item.input_modalities.includes("image");
            }
            list.push(entry);
          }
          return list;
        };
        let codexList = parseCodexItems(true);
        if (codexList.length === 0) {
          codexList = parseCodexItems(false);
        }
        if (codexList.length > 0) {
          setFetchedProviderModels(preset.id, codexList, planId);
          return codexList;
        }
      }
    } catch {
      // Fall through cleanly to OpenRouter / built-in OpenAI catalog
    }
    const synced = await syncOpenRouterCatalog({
      force: opts?.forceOpenRouter ?? true,
      signal,
    });
    return synced.byProvider.openai ?? preset.catalogModels;
  }

  const publicModels = hasPublicModelsEndpoint(preset, planId);

  // OpenRouter itself OR any built-in provider without auth yet (and without a public `/models` endpoint):
  if (
    preset.id === "openrouter" ||
    (!authed && !publicModels && preset.id !== "custom" && effectiveProtocol !== "jev")
  ) {
    const synced = await syncOpenRouterCatalog({
      force: opts?.forceOpenRouter ?? true,
      signal,
    });
    const list = synced.byProvider[preset.id] ?? preset.catalogModels;
    if (preset.id === "openrouter" && list.length > 0) {
      setFetchedProviderModels(preset.id, list, planId);
    }
    return list;
  }

  // Warm OpenRouter metadata in parallel (best-effort, non-blocking) so direct `/models` entries
  // immediately receive real vision/tools/timestamp metadata.
  void syncOpenRouterCatalog({ force: Boolean(opts?.forceOpenRouter) }).catch(() => undefined);

  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), 15_000);

  try {
    let baseUrl = resolveEffectiveBaseUrl(preset, creds);
    let apiKey = creds.apiKey.trim();
    let extraHeaders = resolveEffectivePlanHeaders(preset, creds);

    if (useOAuth) {
      const target = await resolveRuntimeTarget(preset, creds, { forceRefreshOAuth: false });
      baseUrl = target.baseUrl;
      apiKey = target.apiKey;
      extraHeaders = target.headers;
    }

    if (effectiveProtocol === "jev") {
      try {
        const resp = await haloFetch(`${baseUrl}/models`, {
          method: "GET",
          headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
          signal: ctrl.signal,
        });
        if (resp.ok) {
          const data = (await resp.json().catch(() => ({}))) as {
            data?: Array<{ id?: string; created?: number; created_at?: string }>;
          };
          const list: ModelCatalogEntry[] = [];
          for (const item of data.data ?? []) {
            const id = String(item.id ?? "").trim();
            if (!id) continue;
            list.push(
              inferModelCapabilities(preset.id, id, undefined, item.created ?? item.created_at),
            );
          }
          if (list.length > 0) {
            setFetchedProviderModels(preset.id, list, planId);
            return list;
          }
        }
      } catch {
        // Fall through to built-in Jev catalog when remote `/models` listing is unavailable.
      }
      return preset.catalogModels;
    }

    if (effectiveProtocol === "gemini") {
      const url = `${baseUrl}/models?key=${encodeURIComponent(apiKey)}&pageSize=200`;
      const resp = await haloFetch(url, { method: "GET", headers: extraHeaders, signal: ctrl.signal });
      const data = (await resp.json().catch(() => ({}))) as {
        models?: Array<{
          name?: string;
          displayName?: string;
          supportedGenerationMethods?: string[];
        }>;
        error?: { message?: string };
      };
      if (!resp.ok) {
        throw new Error(extractApiErrorMessage(data as Record<string, unknown>, resp.status));
      }
      const list: ModelCatalogEntry[] = [];
      for (const item of data.models ?? []) {
        const rawName = String(item.name ?? "").replace(/^models\//i, "").trim();
        if (!rawName || isExcludedCatalogModel(rawName)) continue;
        const entry = inferModelCapabilities(
          preset.id,
          rawName,
          item.supportedGenerationMethods,
        );
        if (item.displayName && item.displayName.trim() && item.displayName !== rawName) {
          entry.label = item.displayName.trim();
        }
        list.push(entry);
      }
      setFetchedProviderModels(preset.id, list, planId);
      return list;
    }

    if (effectiveProtocol === "anthropic") {
      const resp = await fetch(`${baseUrl}/models`, {
        method: "GET",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          ...extraHeaders,
        },
        signal: ctrl.signal,
      });
      const data = (await resp.json().catch(() => ({}))) as {
        data?: Array<{ id?: string; display_name?: string; created_at?: string }>;
        error?: { message?: string };
      };
      if (!resp.ok) {
        throw new Error(extractApiErrorMessage(data as Record<string, unknown>, resp.status));
      }
      const list: ModelCatalogEntry[] = [];
      for (const item of data.data ?? []) {
        const id = String(item.id ?? "").trim();
        if (!id || isExcludedCatalogModel(id)) continue;
        const entry = inferModelCapabilities(preset.id, id, undefined, item.created_at);
        list.push(entry);
      }
      setFetchedProviderModels(preset.id, list, planId);
      return list;
    }

    // OpenAI & OpenAI-compatible (including Copilot, OpenCode, Gateways, Coding/Token Plans)
    const doFetchOpenAiModels = async (token: string, urlBase: string, hdrs: Record<string, string>) => {
      const reqHeaders: Record<string, string> = { Accept: "application/json", ...hdrs };
      if (token) reqHeaders.Authorization = `Bearer ${token}`;
      return haloFetch(`${urlBase}/models`, {
        method: "GET",
        headers: reqHeaders,
        signal: ctrl.signal,
      });
    };

    let resp = await doFetchOpenAiModels(apiKey, baseUrl, extraHeaders);
    if (resp.status === 401 && useOAuth) {
      const refreshed = await resolveRuntimeTarget(preset, creds, { forceRefreshOAuth: true });
      baseUrl = refreshed.baseUrl;
      apiKey = refreshed.apiKey;
      extraHeaders = refreshed.headers;
      resp = await doFetchOpenAiModels(apiKey, baseUrl, extraHeaders);
    }
    const rawJson = (await resp.json().catch(() => ({}))) as unknown;
    const dataObj =
      rawJson && typeof rawJson === "object" && !Array.isArray(rawJson)
        ? (rawJson as {
            data?: Array<{
              id?: string;
              name?: string;
              display_name?: string;
              created?: number;
              created_at?: string;
              capabilities?: { supports?: { vision?: boolean; tool_calls?: boolean } };
            }>;
            models?: Array<{
              id?: string;
              name?: string;
              display_name?: string;
              created?: number;
              created_at?: string;
              capabilities?: { supports?: { vision?: boolean; tool_calls?: boolean } };
            }>;
            error?: { message?: string } | string;
            message?: string;
          })
        : {};
    if (!resp.ok) {
      throw new Error(extractApiErrorMessage(dataObj as Record<string, unknown>, resp.status));
    }
    const rawItems = Array.isArray(rawJson)
      ? (rawJson as Array<{
          id?: string;
          name?: string;
          display_name?: string;
          created?: number;
          created_at?: string;
          capabilities?: { supports?: { vision?: boolean; tool_calls?: boolean } };
        }>)
      : (dataObj.data ?? dataObj.models ?? []);
    const list: ModelCatalogEntry[] = [];
    for (const item of rawItems) {
      const id = String(item?.id ?? item?.name ?? "").trim();
      if (!id || isExcludedCatalogModel(id)) continue;
      const entry = inferModelCapabilities(preset.id, id, undefined, item.created ?? item.created_at);
      if (
        typeof item.display_name === "string" &&
        item.display_name.trim() &&
        item.display_name.trim() !== id
      ) {
        entry.label = item.display_name.trim();
      }
      if (typeof item.capabilities?.supports?.vision === "boolean") {
        entry.capabilities.vision = item.capabilities.supports.vision;
      }
      if (typeof item.capabilities?.supports?.tool_calls === "boolean") {
        entry.capabilities.tools = item.capabilities.supports.tool_calls;
      }
      list.push(entry);
    }
    setFetchedProviderModels(preset.id, list, planId);
    return list;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

export async function testConnection(
  preset: ProviderPreset,
  creds: ProviderCredentials,
  modelOverride?: string,
): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const effectiveModel =
    modelOverride?.trim() ||
    creds.model.trim() ||
    preset.defaultModel ||
    preset.catalogModels[0]?.id ||
    "";
  if (preset.protocol === "jev" || isDecisionOnlyModel(preset.id, effectiveModel)) {
    return testDecisionConnection(preset, creds, effectiveModel);
  }
  const start = Date.now();
  try {
    const res = await callModel({
      preset,
      creds: { ...creds, model: effectiveModel },
      systemPrompt: "Reply with OK only.",
      messages: [{ role: "user", text: "ping" }],
      tools: [],
      thinkingLevelOverride: "minimal",
    });
    const latencyMs = Date.now() - start;
    // Silently refresh provider model catalog on successful connection test
    void fetchProviderModels(preset, creds).catch(() => undefined);
    return {
      ok: true,
      latencyMs,
      message: res.text.trim().slice(0, 60) || "OK",
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: formatFriendlyError(err),
    };
  }
}
