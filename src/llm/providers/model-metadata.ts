import { signal } from "nsh";
import { lookupOpenRouterMetadata } from "./openrouter";
import { getProviderPreset, utcDateMs, type ModelCatalogEntry } from "./registry";
import { settings } from "./settings-store";
import type { ThinkingLevel } from "./types";

export const fetchedProviderModels = signal<Record<string, ModelCatalogEntry[]>>({});

export function catalogCacheKey(providerId: string, planId?: string): string {
  const cleanPlan = planId?.trim();
  return cleanPlan ? `${providerId}:${cleanPlan}` : providerId;
}

export function setFetchedProviderModels(
  providerId: string,
  models: ModelCatalogEntry[],
  planId?: string,
): void {
  const key = catalogCacheKey(providerId, planId);
  fetchedProviderModels.update((prev) => ({
    ...prev,
    [key]: models,
    // Keep bare providerId mirrored when no planId is supplied for backward compatibility
    ...(!planId ? { [providerId]: models } : {}),
  }));
}

export function getFetchedModelsForProvider(
  providerId: string,
  planId?: string,
): ModelCatalogEntry[] {
  const map = fetchedProviderModels();
  const effectivePlan = planId ?? settings().providers[providerId]?.planId;
  if (effectivePlan && map[catalogCacheKey(providerId, effectivePlan)]) {
    return map[catalogCacheKey(providerId, effectivePlan)]!;
  }
  return map[providerId] ?? [];
}

export function normalizeThinkingLevel(raw: unknown): ThinkingLevel {
  if (raw === "low" || raw === "medium" || raw === "high" || raw === "minimal") {
    return raw;
  }
  return "minimal";
}

// CGEventFlags constants for preset combos

export const TEXT_ONLY_MODELS = new Set([
  "deepseek-v4-pro",
  "deepseek-v4-pro-0813",
  "deepseek-chat",
  "deepseek-reasoner",
  "deepseek/deepseek-v4-pro-0813",
  "deepseek/deepseek-v4-pro",
  "deepseek/deepseek-chat",
  "qwen-turbo",
  "qwen3.7-max",
  "qwen/qwen3.7-max",
  "glm-5.3",
  "glm-5.3-prime",
  "glm-5.2",
  "glm-5.1",
  "glm-5",
  "glm-4.7",
  "glm-4.7-flash",
  "glm-4.6",
  "glm-4-flash",
  "z-ai/glm-5.3",
  "z-ai/glm-5.3-prime",
  "z-ai/glm-5.2",
  "kimi-k2-turbo-preview",
  "doubao-1-5-lite",
  "MiniMax-M2.7",
  "MiniMax-M2.5",
  "MiniMax-Text-01",
  "minimax/minimax-m2.7",
  "minimax/minimax-m2.5",
]);

export function isVisionModel(model: string, providerId?: string): boolean {
  const clean = model.trim();
  if (!clean) return true;
  // 1. Prefer live authoritative OpenRouter `input_modalities` metadata when available
  const liveMeta = lookupOpenRouterMetadata(clean, providerId);
  if (liveMeta) return liveMeta.vision;
  // 2. Check provider-fetched catalog entry if available (plan-scoped first, then provider-level)
  if (providerId) {
    const planId = settings().providers[providerId]?.planId;
    const map = fetchedProviderModels();
    const fetched =
      (planId ? map[catalogCacheKey(providerId, planId)] : undefined) ?? map[providerId];
    const hit = fetched?.find((m) => m.id.toLowerCase() === clean.toLowerCase());
    if (hit) return hit.capabilities.vision;
  }
  return !TEXT_ONLY_MODELS.has(clean);
}

const LOCAL_MODEL_EXACT_RE =
  /^(?:system[-_]?one|qwen3-0\.6b-gguf|qwen3-(?:asr|tts)(?:-[a-z0-9._-]+)?|halo-qwen-(?:asr|tts)|local-whisper|whisper-local)$/i;
const LOCAL_MODEL_PREFIX_RE =
  /^(?:local|ollama|lmstudio|lm-studio|mlx|mlx-community|llamacpp|llama\.cpp|vllm-local)\//i;
const LOCAL_MODEL_WEIGHT_SUFFIX_RE =
  /(?:\.gguf|-gguf|-mlx|-4bit|-8bit|-q\d+_[a-z0-9_]+)$/i;
const OLLAMA_MODEL_TAG_RE =
  /^[a-z0-9][a-z0-9._-]*:(?:latest|\d+(?:\.\d+)?[bm](?:-[a-z0-9._-]+)?|q\d+_[a-z0-9_]+|fp16|bf16|f16|int4|int8)$/i;

/**
 * Returns true when `rawUrl` points to a local machine, loopback, mDNS `.local`,
 * or private LAN host (e.g. Ollama `127.0.0.1:11434`, LM Studio `localhost:1234`,
 * MLX / vLLM / llama.cpp on local or LAN hosts).
 */
export function isLocalBaseUrl(rawUrl: string | undefined | null): boolean {
  const trimmed = (rawUrl ?? "").trim();
  if (!trimmed) return false;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  if (parsed.protocol === "file:" || parsed.protocol === "unix:") return true;
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return false;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host.endsWith(".local") ||
    host.endsWith(".lan") ||
    host.endsWith(".home.arpa")
  ) {
    return true;
  }
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (/^169\.254\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  if (m172) {
    const second = Number(m172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  if (/^(?:fc|fd)[0-9a-f]{2}:/i.test(host) || /^fe[89ab][0-9a-f]:/i.test(host)) {
    return true;
  }
  return false;
}

/**
 * Returns true when a model identifier unmistakably refers to an on-device / local
 * runtime model (built-in System One / ASR / TTS, Ollama tags, GGUF / MLX weights).
 * Cloud API models such as `qwen3.6-plus` or `deepseek-v4` return false.
 */
export function isLocalModelName(rawModel: string | undefined | null): boolean {
  const clean = (rawModel ?? "").trim();
  if (!clean) return false;
  return (
    LOCAL_MODEL_EXACT_RE.test(clean) ||
    LOCAL_MODEL_PREFIX_RE.test(clean) ||
    LOCAL_MODEL_WEIGHT_SUFFIX_RE.test(clean) ||
    OLLAMA_MODEL_TAG_RE.test(clean)
  );
}

/**
 * Unified check for whether an LLM call targets a local / on-device model rather than
 * a metered cloud API, used to keep task token statistics strictly cloud-only.
 */
export function isLocalModelEndpoint(params: {
  baseUrl?: string | null;
  defaultBaseUrl?: string | null;
  model?: string | null;
  providerId?: string | null;
}): boolean {
  const effectiveUrl = (params.baseUrl ?? "").trim() || (params.defaultBaseUrl ?? "").trim();
  if (effectiveUrl && isLocalBaseUrl(effectiveUrl)) {
    return true;
  }
  return isLocalModelName(params.model);
}

/**
 * Normalizes an API-supplied model creation timestamp or infers an approximate
 * release timestamp (Unix ms) from a model identifier so model pickers can sort
 * consistently from newest to oldest.
 */
export function inferModelReleaseTimestamp(
  modelId: string,
  apiCreated?: number | string | null,
): number {
  if (typeof apiCreated === "number" && Number.isFinite(apiCreated) && apiCreated > 0) {
    // OpenAI-compatible `/v1/models` returns Unix seconds; handle ms defensively.
    return apiCreated > 1e12 ? Math.trunc(apiCreated) : Math.trunc(apiCreated * 1000);
  }
  if (typeof apiCreated === "string" && apiCreated.trim()) {
    const parsed = Date.parse(apiCreated.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }

  const clean = modelId.trim().toLowerCase();
  if (!clean) return 0;

  // 1. Explicit full date in model id: YYYY-MM-DD or YYYYMMDD (2020..2035)
  const dashDate = /(?:^|[^0-9])(20[23]\d)-([01]\d)-([0-3]\d)(?:[^0-9]|$)/.exec(clean);
  if (dashDate) {
    const y = Number(dashDate[1]);
    const m = Number(dashDate[2]);
    const d = Number(dashDate[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return utcDateMs(y, m, d);
  }
  const compactDate = /(?:^|[^0-9])(20[23]\d)([01]\d)([0-3]\d)(?:[^0-9]|$)/.exec(clean);
  if (compactDate) {
    const y = Number(compactDate[1]);
    const m = Number(compactDate[2]);
    const d = Number(compactDate[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) return utcDateMs(y, m, d);
  }
  const yearMonth = /(?:^|[^0-9])(20[23]\d)-([01]\d)(?:[^0-9]|$)/.exec(clean);
  if (yearMonth) {
    const y = Number(yearMonth[1]);
    const m = Number(yearMonth[2]);
    if (m >= 1 && m <= 12) return utcDateMs(y, m, 1);
  }

  // 2. Known model families & version heuristics (newest -> oldest)
  const familyRules: Array<[RegExp, number]> = [
    // OpenAI
    [/^gpt-6\.3\b/, utcDateMs(2026, 11, 1)],
    [/^gpt-6\.2\b/, utcDateMs(2026, 9, 1)],
    [/^gpt-6\.1\b/, utcDateMs(2026, 7, 1)],
    [/^gpt-6(?:\b|-)/, utcDateMs(2026, 5, 1)],
    [/^gpt-5\.4\b/, utcDateMs(2026, 3, 1)],
    [/^gpt-5\.3\b/, utcDateMs(2026, 1, 15)],
    [/^gpt-5\.2\b/, utcDateMs(2025, 12, 1)],
    [/^gpt-5\.1\b/, utcDateMs(2025, 10, 1)],
    [/^gpt-5(?:\b|-)/, utcDateMs(2025, 8, 7)],
    [/^o4(?:\b|-)/, utcDateMs(2025, 4, 16)],
    [/^gpt-4\.1(?:\b|-)/, utcDateMs(2025, 4, 14)],
    [/^o3(?:\b|-)/, utcDateMs(2025, 4, 16)],
    [/^gpt-4\.5\b/, utcDateMs(2025, 2, 27)],
    [/^o1(?:\b|-)/, utcDateMs(2024, 12, 5)],
    [/^gpt-4o-mini\b/, utcDateMs(2024, 7, 18)],
    [/^gpt-4o\b/, utcDateMs(2024, 5, 13)],
    [/^gpt-4-turbo\b/, utcDateMs(2024, 4, 9)],
    [/^gpt-4\b/, utcDateMs(2023, 3, 14)],
    [/^gpt-3\.5\b/, utcDateMs(2023, 3, 1)],

    // Anthropic Claude
    [/^claude-opus-5[.-]6\b/, utcDateMs(2026, 12, 21)],
    [/^claude-sonnet-5[.-]6\b/, utcDateMs(2026, 12, 21)],
    [/^claude-fable-5[.-]2\b/, utcDateMs(2026, 11, 9)],
    [/^claude-mythos-5[.-]2\b/, utcDateMs(2026, 11, 9)],
    [/^claude-opus-5[.-]5\b/, utcDateMs(2026, 10, 15)],
    [/^claude-sonnet-5[.-]5\b/, utcDateMs(2026, 10, 10)],
    [/^claude-haiku-5[.-]5\b/, utcDateMs(2026, 10, 7)],
    [/^claude-.*5[.-]6\b/, utcDateMs(2026, 12, 21)],
    [/^claude-.*5[.-]5\b/, utcDateMs(2026, 10, 1)],
    [/^claude-.*5[.-]2\b/, utcDateMs(2026, 6, 1)],
    [/^claude-.*5(?:\b|-)/, utcDateMs(2026, 4, 1)],
    [/^claude-.*4[.-]8\b/, utcDateMs(2026, 5, 28)],
    [/^claude-.*4[.-]6\b/, utcDateMs(2026, 2, 1)],
    [/^claude-.*4[.-]5\b/, utcDateMs(2025, 10, 1)],
    [/^claude-.*4[.-]1\b/, utcDateMs(2025, 8, 5)],
    [/^claude-.*4(?:\b|-)/, utcDateMs(2025, 5, 22)],
    [/^claude-3[.-]7\b/, utcDateMs(2025, 2, 24)],
    [/^claude-3[.-]5-haiku\b/, utcDateMs(2024, 10, 22)],
    [/^claude-3[.-]5-sonnet\b/, utcDateMs(2024, 10, 22)],
    [/^claude-3-/, utcDateMs(2024, 3, 4)],

    // Google Gemini
    [/^gemini-(?:4-)?helium\b/, utcDateMs(2026, 12, 18)],
    [/^gemini-4-neon\b/, utcDateMs(2026, 11, 18)],
    [/^gemini-4-hydrogen\b/, utcDateMs(2026, 11, 12)],
    [/^gemini-4-carbon\b/, utcDateMs(2026, 11, 10)],
    [/^gemini-4-argon\b/, utcDateMs(2026, 10, 13)],
    [/^gemini-4(?:\b|-)/, utcDateMs(2026, 9, 1)],
    [/^gemini-3\.8\b/, utcDateMs(2026, 9, 2)],
    [/^gemini-3\.7\b/, utcDateMs(2026, 8, 13)],
    [/^gemini-3\.6\b/, utcDateMs(2026, 7, 21)],
    [/^gemini-3\.5\b/, utcDateMs(2026, 3, 1)],
    [/^gemini-3(?:\b|-|\.)/, utcDateMs(2025, 11, 18)],
    [/^gemini-2\.5-flash-lite\b/, utcDateMs(2025, 6, 17)],
    [/^gemini-2\.5\b/, utcDateMs(2025, 5, 1)],
    [/^gemini-2\.0\b/, utcDateMs(2025, 2, 5)],
    [/^gemini-1\.5\b/, utcDateMs(2024, 5, 14)],

    // Qwen
    [/^qwen4-35b\b/, utcDateMs(2026, 12, 3)],
    [/^qwen4(?:\b|-|\.)/, utcDateMs(2026, 11, 15)],
    [/^qwen3\.8\b/, utcDateMs(2026, 9, 23)],
    [/^qwen3\.7\b/, utcDateMs(2026, 7, 27)],
    [/^qwen3\.6\b/, utcDateMs(2026, 6, 1)],
    [/^qwen3\.5\b/, utcDateMs(2026, 2, 1)],
    [/^qwen3-vl\b/, utcDateMs(2025, 10, 1)],
    [/^qwen3(?:\b|-|\.)/, utcDateMs(2025, 4, 29)],
    [/^qwen2\.5\b/, utcDateMs(2024, 9, 19)],
    [/^qwen-max\b/, utcDateMs(2025, 1, 28)],
    [/^qwen-plus\b/, utcDateMs(2025, 1, 25)],
    [/^qwen-turbo\b/, utcDateMs(2024, 9, 1)],

    // DeepSeek
    [/^deepseek-v4\.1-flash-1214\b/, utcDateMs(2026, 12, 14)],
    [/^deepseek-v4\.1-flash\b|^deepseek-flash\b/, utcDateMs(2026, 12, 14)],
    [/^deepseek-v4-pro\b/, utcDateMs(2026, 8, 13)],
    [/^deepseek-v4\b/, utcDateMs(2026, 8, 1)],
    [/^deepseek-v3\.2\b/, utcDateMs(2025, 12, 1)],
    [/^deepseek-v3\.1\b/, utcDateMs(2025, 8, 21)],
    [/^deepseek-r1\b/, utcDateMs(2025, 1, 20)],
    [/^deepseek-reasoner\b/, utcDateMs(2025, 1, 20)],
    [/^deepseek-v3\b/, utcDateMs(2024, 12, 26)],
    [/^deepseek-chat\b/, utcDateMs(2024, 12, 26)],

    // Zhipu GLM
    [/^glm-5\.4\b/, utcDateMs(2026, 12, 2)],
    [/^glm-5\.3\b/, utcDateMs(2026, 9, 21)],
    [/^glm-5\.2\b/, utcDateMs(2026, 6, 16)],
    [/^glm-5(?:\b|-|\.)/, utcDateMs(2026, 4, 1)],
    [/^glm-4\.7\b/, utcDateMs(2026, 1, 19)],
    [/^glm-4\.6v\b/, utcDateMs(2025, 12, 8)],
    [/^glm-4\.6\b/, utcDateMs(2025, 9, 30)],
    [/^glm-4\.5\b/, utcDateMs(2025, 7, 28)],
    [/^glm-4-flash\b/, utcDateMs(2024, 8, 29)],
    [/^glm-4\b/, utcDateMs(2024, 6, 5)],

    // Kimi
    [/^kimi-k3\.1\b/, utcDateMs(2026, 10, 23)],
    [/^kimi-k3\b/, utcDateMs(2026, 7, 15)],
    [/^kimi-k2\.7\b/, utcDateMs(2026, 6, 12)],
    [/^kimi-k2\.6\b/, utcDateMs(2026, 4, 20)],
    [/^kimi-k2\.5\b/, utcDateMs(2026, 1, 27)],
    [/^kimi-k2\b/, utcDateMs(2025, 7, 11)],

    // Doubao
    [/^doubao-seed-2-2\b/, utcDateMs(2026, 12, 15)],
    [/^doubao-seed-2-1\b|^seed-2-1\b/, utcDateMs(2026, 9, 15)],
    [/^doubao-seed-2-0\b|^seed-2\.0\b/, utcDateMs(2026, 3, 9)],
    [/^doubao-1-5-ui-tars\b/, utcDateMs(2025, 4, 15)],
    [/^doubao-1-5-vision-pro\b/, utcDateMs(2025, 1, 22)],
    [/^doubao-1-5-lite\b/, utcDateMs(2025, 1, 15)],

    // MiniMax
    [/^minimax-m4\b/, utcDateMs(2026, 12, 3)],
    [/^minimax-m3\.1\b/, utcDateMs(2026, 10, 19)],
    [/^minimax-m3\b/, utcDateMs(2026, 5, 31)],
    [/^minimax-m2\.7\b/, utcDateMs(2026, 3, 18)],
    [/^minimax-m2\.5\b/, utcDateMs(2026, 2, 12)],
    [/^minimax-m2\b/, utcDateMs(2025, 10, 27)],
    [/^minimax-m1\b/, utcDateMs(2025, 6, 16)],
    [/^minimax-text-01\b/, utcDateMs(2025, 1, 15)],
  ];

  for (const [re, ts] of familyRules) {
    if (re.test(clean)) return ts;
  }

  return 0;
}

export function sortCatalogByReleaseDate<T extends { id: string; releasedAt?: number }>(
  items: readonly T[],
): T[] {
  return [...items].sort((a, b) => {
    const ta = a.releasedAt ?? inferModelReleaseTimestamp(a.id);
    const tb = b.releasedAt ?? inferModelReleaseTimestamp(b.id);
    if (tb !== ta) return tb - ta;
    return a.id.localeCompare(b.id);
  });
}


