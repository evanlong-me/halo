import { logEvent } from "../../agent/system/logger";
import { resolveRuntimeTarget, withOAuth401Retry } from "../auth/runtime-auth";
import {
  hasCredentialsAuth,
  isDecisionOnlyModel,
  isProviderUsingOAuth,
  normalizeThinkingLevel,
  resolveEffectiveProtocol,
  type ProviderCredentials,
  type ProviderPreset,
  type ThinkingLevel,
} from "../providers";
import { callAnthropic } from "./adapters/anthropic";
import { callGemini } from "./adapters/gemini";
import { callOpenAI } from "./adapters/openai-chat";
import { callOpenAIResponses } from "./adapters/openai-responses";
import { formatFriendlyError } from "./errors";
import { resolveAdaptiveFirstByteTimeoutMs } from "./sse";
import type { ChatMessage, ModelResponse, ProtocolCallParams, ToolCall, ToolSpec } from "./types";

export async function callModel(params: {
  preset: ProviderPreset;
  creds: ProviderCredentials;
  systemPrompt: string;
  /** Optional dynamic tail kept separate from the stable KV-cached prefix (Anthropic cache_control + OpenAI/Gemini prefix reuse). */
  systemPromptDynamic?: string;
  /** Optional stable session routing key for OpenAI / Responses API Prefix KV-Cache affinity. */
  promptCacheKey?: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  signal?: AbortSignal;
  thinkingLevelOverride?: ThinkingLevel;
  /** Optional first-byte stall timeout (ms); automatically triggers fast re-dial on hung cloud connections. */
  firstByteTimeoutMs?: number;
  /** Hints adaptive TTFT watchdog tightening for real-time voice/PTT interaction. */
  liveVoiceMode?: boolean;
  onFirstByteRetry?: (attempt: number, timeoutMs: number) => void;
  onTextDelta?: (delta: string) => void;
  onToolCallStart?: (toolName: string) => void;
  onToolCallDelta?: (toolName: string, partialArgsJson: string, index: number) => void;
  onToolCallReady?: (toolCall: ToolCall, index: number) => void;
}): Promise<ModelResponse> {
  const model = (params.creds.model || params.preset.defaultModel).trim();
  if (params.preset.protocol === "jev" || isDecisionOnlyModel(params.preset.id, model)) {
    throw new Error("该模型属于专用快速决策模型，请将其配置到「快速决策」槽位而非主力对话槽位");
  }
  const useOAuth = isProviderUsingOAuth(params.preset, params.creds);
  const thinkingLevel = normalizeThinkingLevel(
    params.thinkingLevelOverride ?? params.creds.thinkingLevel,
  );
  if (!model) {
    throw new Error("请先填写模型名称");
  }
  if (!hasCredentialsAuth(params.preset, params.creds)) {
    throw new Error(
      useOAuth
        ? `请先在 Agent 设置中登录 ${params.preset.shortName} 订阅账号`
        : `请先配置 ${params.preset.shortName} 的 API Key`,
    );
  }

  const allowImages = params.creds.visionEnabled !== false;
  const hasImages =
    allowImages &&
    params.messages.some(
      (m) => (m.role === "user" || m.role === "tool") && Boolean(m.images && m.images.length > 0),
    );
  const lastMsg = params.messages[params.messages.length - 1];
  const isContinuation = Boolean(lastMsg && lastMsg.role === "tool");

  let wasLocal = false;
  let res = await withOAuth401Retry(
    params.preset,
    params.creds,
    {
      model,
      hasImages,
      isContinuation,
      signal: params.signal,
    },
    async (target) => {
      wasLocal = target.isLocal;
      const effectiveFirstByteTimeoutMs =
        params.firstByteTimeoutMs ??
        resolveAdaptiveFirstByteTimeoutMs({
          liveVoiceMode: params.liveVoiceMode,
          thinkingLevel,
          isLocal: target.isLocal,
        });

      const callArgs: ProtocolCallParams = {
        target,
        model,
        allowImages,
        systemPrompt: params.systemPrompt,
        systemPromptDynamic: params.systemPromptDynamic,
        promptCacheKey: params.promptCacheKey,
        messages: params.messages,
        tools: params.tools,
        thinkingLevel,
        signal: params.signal,
        firstByteTimeoutMs: effectiveFirstByteTimeoutMs,
        onFirstByteRetry: params.onFirstByteRetry,
        onTextDelta: params.onTextDelta,
        onToolCallStart: params.onToolCallStart,
        onToolCallDelta: params.onToolCallDelta,
        onToolCallReady: params.onToolCallReady,
      };

      if (target.effectiveProtocol === "anthropic") return callAnthropic(callArgs);
      if (target.effectiveProtocol === "gemini") return callGemini(callArgs);
      if (target.effectiveProtocol === "openai-responses") return callOpenAIResponses(callArgs);
      return callOpenAI(callArgs);
    },
  );

  if (wasLocal && res.usage) {
    res = {
      ...res,
      usage: { ...res.usage, local: true },
    };
  }
  return res;
}
