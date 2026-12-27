import {
  normalizeThinkingLevel,
  resolveThinkingDialect,
  type ProviderCredentials,
  type ProviderPreset,
  type ThinkingLevel,
} from "../providers";

const unsupportedThinkingCache = new Set<string>();
const downgradeMinimalThinkingCache = new Set<string>();
const unsupportedIncludeThoughtsCache = new Set<string>();
const unsupportedStreamOptionsCache = new Set<string>();
const unsupportedPromptCacheKeyCache = new Set<string>();
const unsupportedAnthropicCacheControl = new Set<string>();

export function resetThinkingCompatibilityCachesForTest(): void {
  unsupportedThinkingCache.clear();
  downgradeMinimalThinkingCache.clear();
  unsupportedIncludeThoughtsCache.clear();
  unsupportedStreamOptionsCache.clear();
  unsupportedPromptCacheKeyCache.clear();
  unsupportedAnthropicCacheControl.clear();
}

function thinkingCacheKey(providerId: string, baseUrl: string, model: string): string {
  return `${providerId}|${baseUrl}|${model.trim().toLowerCase()}`;
}

function isUnsupportedThinkingError(status: number, message: string): boolean {
  if (status !== 400 && status !== 422) return false;
  const low = message.toLowerCase();
  return (
    low.includes("reasoning_effort") ||
    low.includes("reasoning") ||
    low.includes("effort") ||
    low.includes("'minimal'") ||
    low.includes('"minimal"') ||
    low.includes("thinking") ||
    low.includes("thinking_budget") ||
    low.includes("enable_thinking") ||
    low.includes("budget_tokens") ||
    low.includes("thinkingconfig") ||
    low.includes("thinkinglevel") ||
    low.includes("thinkingbudget") ||
    low.includes("unknown field") ||
    low.includes("unrecognized") ||
    low.includes("extra_forbidden") ||
    low.includes("unsupported parameter") ||
    low.includes("unsupported_value") ||
    low.includes("invalid parameter") ||
    low.includes("不支持思考") ||
    low.includes("不支持推理") ||
    low.includes("不支持的参数") ||
    low.includes("不支持该参数") ||
    low.includes("无效参数")
  );
}

export function buildThinkingPatch(params: {
  protocol: ProviderPreset["protocol"];
  providerId: string;
  model: string;
  level: ThinkingLevel;
  downgradeMinimalToLow?: boolean;
  includeThoughts?: boolean;
}): Record<string, unknown> {
  const level = normalizeThinkingLevel(params.level);
  const effective: ThinkingLevel =
    level === "minimal" && params.downgradeMinimalToLow ? "low" : level;
  const lowModel = params.model.trim().toLowerCase();
  const dialect = resolveThinkingDialect(params.providerId, params.protocol);

  if (dialect === "gemini") {
    const streamThoughts = Boolean(params.includeThoughts && effective !== "minimal");
    if (lowModel.includes("2.5")) {
      const isPro = lowModel.includes("pro");
      const budget =
        effective === "minimal"
          ? isPro
            ? 1024
            : 0
          : effective === "low"
            ? 1024
            : effective === "medium"
              ? 8192
              : 24576;
      return {
        generationConfig: {
          thinkingConfig: {
            thinkingBudget: budget,
            ...(streamThoughts && budget > 0 ? { includeThoughts: true } : {}),
          },
        },
      };
    }
    const thinkingLevel =
      effective === "minimal"
        ? "MINIMAL"
        : effective === "low"
          ? "LOW"
          : effective === "medium"
            ? "MEDIUM"
            : "HIGH";
    return {
      generationConfig: {
        thinkingConfig: {
          thinkingLevel,
          ...(streamThoughts ? { includeThoughts: true } : {}),
        },
      },
    };
  }

  if (dialect === "anthropic") {
    if (effective === "minimal") {
      return { max_tokens: 4096 };
    }
    const budget = effective === "low" ? 1024 : effective === "medium" ? 4096 : 12000;
    return {
      max_tokens: budget + 4096,
      thinking: { type: "enabled", budget_tokens: budget },
    };
  }

  if (dialect === "openai-responses") {
    return {
      reasoning: {
        effort: effective === "minimal" ? "low" : effective,
      },
    };
  }

  if (dialect === "qwen") {
    if (effective === "minimal") {
      return { enable_thinking: false };
    }
    const budget = effective === "low" ? 1024 : effective === "medium" ? 4096 : 12000;
    return { enable_thinking: true, thinking_budget: budget };
  }

  if (dialect === "deepseek") {
    if (effective === "minimal") {
      return { thinking: { type: "disabled" } };
    }
    return {
      thinking: { type: "enabled" },
      reasoning_effort: effective,
    };
  }

  if (dialect === "kimi") {
    if (effective === "minimal") {
      return lowModel.includes("k3")
        ? { reasoning_effort: "low" }
        : { thinking: { type: "disabled" } };
    }
    return { reasoning_effort: effective === "medium" ? "medium" : effective };
  }

  if (dialect === "custom" && effective === "minimal") {
    return {
      reasoning_effort: effective,
      enable_thinking: false,
    };
  }

  if (dialect === "gateway" && effective === "minimal") {
    const isOpenAiReasoningModel = /(?:^|\/)(?:o1|o3|o4|gpt-5|gpt-6)/i.test(lowModel);
    if (!isOpenAiReasoningModel) {
      return {};
    }
  }

  return {
    reasoning_effort: effective,
  };
}

function stripThinkingFields(body: Record<string, unknown>): Record<string, unknown> {
  const next = { ...body };
  delete next.reasoning_effort;
  delete next.reasoning;
  delete next.thinking;
  delete next.enable_thinking;
  delete next.thinking_budget;
  delete next.generationConfig;
  return next;
}

export {
  unsupportedThinkingCache,
  downgradeMinimalThinkingCache,
  unsupportedIncludeThoughtsCache,
  unsupportedStreamOptionsCache,
  unsupportedPromptCacheKeyCache,
  unsupportedAnthropicCacheControl,
  thinkingCacheKey,
  isUnsupportedThinkingError,
  stripThinkingFields,
};

