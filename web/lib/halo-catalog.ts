export interface HaloProviderInfo {
  id: string;
  name: string;
  shortName: string;
  region: "global" | "china" | "local";
  protocol: "OpenAI" | "Anthropic" | "Gemini";
  supportsRealtime?: boolean;
  endpointHost: string;
}

export const HALO_PROVIDERS: readonly HaloProviderInfo[] = [
  {
    id: "openai",
    name: "OpenAI",
    shortName: "OpenAI",
    region: "global",
    protocol: "OpenAI",
    supportsRealtime: true,
    endpointHost: "api.openai.com/v1",
  },
  {
    id: "anthropic",
    name: "Anthropic Claude",
    shortName: "Claude",
    region: "global",
    protocol: "Anthropic",
    endpointHost: "api.anthropic.com/v1",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    shortName: "Gemini",
    region: "global",
    protocol: "Gemini",
    supportsRealtime: true,
    endpointHost: "generativelanguage.googleapis.com",
  },
  {
    id: "qwen",
    name: "通义千问 Qwen",
    shortName: "Qwen",
    region: "china",
    protocol: "OpenAI",
    supportsRealtime: true,
    endpointHost: "dashscope.aliyuncs.com",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    shortName: "DeepSeek",
    region: "china",
    protocol: "OpenAI",
    endpointHost: "api.deepseek.com/v1",
  },
  {
    id: "zhipu",
    name: "智谱 GLM",
    shortName: "GLM",
    region: "china",
    protocol: "OpenAI",
    endpointHost: "open.bigmodel.cn",
  },
  {
    id: "kimi",
    name: "Kimi Moonshot",
    shortName: "Kimi",
    region: "china",
    protocol: "OpenAI",
    endpointHost: "api.moonshot.cn/v1",
  },
  {
    id: "doubao",
    name: "豆包 Ark",
    shortName: "Doubao",
    region: "china",
    protocol: "OpenAI",
    endpointHost: "ark.cn-beijing.volces.com",
  },
  {
    id: "minimax",
    name: "MiniMax",
    shortName: "MiniMax",
    region: "china",
    protocol: "OpenAI",
    endpointHost: "api.minimaxi.com/v1",
  },
  {
    id: "custom",
    name: "Ollama / Custom",
    shortName: "Local",
    region: "local",
    protocol: "OpenAI",
    endpointHost: "127.0.0.1:11434/v1",
  },
] as const;
