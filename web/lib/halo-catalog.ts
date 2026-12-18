export interface HaloProviderInfo {
  id: string;
  name: string;
  shortName: string;
  region: "global" | "china" | "local";
}

export const HALO_PROVIDERS: readonly HaloProviderInfo[] = [
  {
    id: "openai",
    name: "OpenAI",
    shortName: "OpenAI",
    region: "global",
  },
  {
    id: "anthropic",
    name: "Anthropic Claude",
    shortName: "Claude",
    region: "global",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    shortName: "Gemini",
    region: "global",
  },
  {
    id: "qwen",
    name: "通义千问 Qwen",
    shortName: "Qwen",
    region: "china",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    shortName: "DeepSeek",
    region: "china",
  },
  {
    id: "zhipu",
    name: "智谱 GLM",
    shortName: "GLM",
    region: "china",
  },
  {
    id: "kimi",
    name: "Kimi Moonshot",
    shortName: "Kimi",
    region: "china",
  },
  {
    id: "doubao",
    name: "豆包 Ark",
    shortName: "Doubao",
    region: "china",
  },
  {
    id: "minimax",
    name: "MiniMax",
    shortName: "MiniMax",
    region: "china",
  },
  {
    id: "custom",
    name: "Local / Custom",
    shortName: "Local",
    region: "local",
  },
] as const;
