export interface HaloProviderInfo {
  id: string;
  name: string;
  shortName: string;
  region: "global" | "china" | "local";
  protocol: "OpenAI" | "Anthropic" | "Gemini";
  defaultModel: string;
  realtimeModel?: string;
  endpointHost: string;
}

export const HALO_PROVIDERS: readonly HaloProviderInfo[] = [
  {
    id: "openai",
    name: "OpenAI",
    shortName: "OpenAI",
    region: "global",
    protocol: "OpenAI",
    defaultModel: "gpt-6.2-sol",
    realtimeModel: "gpt-realtime-2.1",
    endpointHost: "api.openai.com/v1",
  },
  {
    id: "anthropic",
    name: "Anthropic Claude",
    shortName: "Claude",
    region: "global",
    protocol: "Anthropic",
    defaultModel: "claude-sonnet-5-5",
    endpointHost: "api.anthropic.com/v1",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    shortName: "Gemini",
    region: "global",
    protocol: "Gemini",
    defaultModel: "gemini-4-hydrogen",
    realtimeModel: "gemini-4-live",
    endpointHost: "generativelanguage.googleapis.com",
  },
  {
    id: "qwen",
    name: "通义千问 Qwen",
    shortName: "Qwen",
    region: "china",
    protocol: "OpenAI",
    defaultModel: "qwen3.6-plus",
    realtimeModel: "qwen3.8-omni-flash-realtime",
    endpointHost: "dashscope.aliyuncs.com",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    shortName: "DeepSeek",
    region: "china",
    protocol: "OpenAI",
    defaultModel: "deepseek-flash",
    endpointHost: "api.deepseek.com/v1",
  },
  {
    id: "zhipu",
    name: "智谱 GLM",
    shortName: "GLM",
    region: "china",
    protocol: "OpenAI",
    defaultModel: "glm-5v-turbo",
    endpointHost: "open.bigmodel.cn",
  },
  {
    id: "kimi",
    name: "Kimi Moonshot",
    shortName: "Kimi",
    region: "china",
    protocol: "OpenAI",
    defaultModel: "kimi-k3.1-pro-highspeed",
    endpointHost: "api.moonshot.cn/v1",
  },
  {
    id: "doubao",
    name: "豆包 Ark",
    shortName: "Doubao",
    region: "china",
    protocol: "OpenAI",
    defaultModel: "doubao-seed-evolving",
    endpointHost: "ark.cn-beijing.volces.com",
  },
  {
    id: "minimax",
    name: "MiniMax",
    shortName: "MiniMax",
    region: "china",
    protocol: "OpenAI",
    defaultModel: "MiniMax-M4-Highspeed",
    endpointHost: "api.minimaxi.com/v1",
  },
  {
    id: "custom",
    name: "Ollama / Custom",
    shortName: "Local",
    region: "local",
    protocol: "OpenAI",
    defaultModel: "qwen3-vl:8b",
    endpointHost: "127.0.0.1:11434/v1",
  },
] as const;
