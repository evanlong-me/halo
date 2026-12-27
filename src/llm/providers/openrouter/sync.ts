import { signal, Storage } from "nsh";
import { haloFetch } from "../../auth/network";
import {
  buildOpenRouterSyncState,
  OPENROUTER_CACHE_STORAGE_KEY,
  OPENROUTER_CACHE_TTL_MS,
  OPENROUTER_MODELS_URL,
  parseRawOpenRouterModels,
  type OpenRouterSlimModel,
  type OpenRouterSyncState,
  type PersistedOpenRouterCatalog,
  type RawOpenRouterModel,
} from "./mapper";
import type { ModelCatalogEntry } from "../registry";

const EMPTY_STATE: OpenRouterSyncState = {
  fetchedAt: 0,
  models: [],
  byProvider: {},
  metaByProviderAndId: {},
  metaByNormalizedId: {},
};

export const openRouterCatalogState = signal<OpenRouterSyncState>(EMPTY_STATE);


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
