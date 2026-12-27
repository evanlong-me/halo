export interface ToolSpec {
  name: string;
  description: string;
  parameters: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  /** Populated when the provider returned malformed JSON for tool arguments. */
  parseError?: string;
  /** Original Gemini functionCall.id when provided by newer Gemini models. */
  geminiCallId?: string;
  thoughtSignature?: string;
}

export interface ImageAttachment {
  base64: string;
  mimeType: string;
  label?: string;
}

export type ChatMessage =
  | {
      role: "user";
      text: string;
      images?: ImageAttachment[];
    }
  | {
      role: "assistant";
      text: string;
      toolCalls?: ToolCall[];
    }
  | {
      role: "tool";
      toolCallId: string;
      toolName: string;
      content: string;
      images?: ImageAttachment[];
    };

/** Detects actual image MIME from base64 magic prefix so APIs never reject mismatched headers. */

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cachedTokens?: number;
  estimated?: boolean;
  /** True when the call targeted a local / on-device model (excluded from cloud token totals). */
  local?: boolean;
}

export interface ModelResponse {
  text: string;
  toolCalls: ToolCall[];
  usage?: TokenUsage;
}


import type { ResolvedRuntimeTarget } from "../auth/runtime-auth";
import type { ThinkingLevel } from "../providers/types";


export interface ProtocolCallParams {
  target: ResolvedRuntimeTarget;
  model: string;
  allowImages: boolean;
  systemPrompt: string;
  systemPromptDynamic?: string;
  promptCacheKey?: string;
  messages: ChatMessage[];
  tools: ToolSpec[];
  thinkingLevel: ThinkingLevel;
  signal?: AbortSignal;
  firstByteTimeoutMs?: number;
  onFirstByteRetry?: (attempt: number, timeoutMs: number) => void;
  onTextDelta?: (delta: string) => void;
  onToolCallStart?: (toolName: string) => void;
  onToolCallDelta?: (toolName: string, partialArgsJson: string, index: number) => void;
  onToolCallReady?: (toolCall: ToolCall, index: number) => void;
}
