import { computed, locale, localeSettings, signal } from "nsh";
import { setLocale } from "nsh/i18n";

export type AppLanguage = "system" | "zh-CN" | "en";
export type ResolvedLanguage = "zh-CN" | "en";

const languageSetting = signal<AppLanguage>("system");

export function normalizeAppLanguage(value: unknown): AppLanguage {
  if (typeof value !== "string") return "system";
  const clean = value.trim().toLowerCase();
  if (clean === "zh-cn" || clean === "zh" || clean.startsWith("zh-hans")) return "zh-CN";
  if (clean === "en" || clean === "en-us" || clean.startsWith("en-")) return "en";
  return "system";
}

export function detectSystemLanguage(): ResolvedLanguage {
  try {
    const tag = localeSettings()?.languages?.[0] || locale() || "";
    if (!tag) return "zh-CN";
    return /^zh\b/i.test(tag) ? "zh-CN" : "en";
  } catch {
    return "zh-CN";
  }
}

export const appLanguage = (): AppLanguage => languageSetting();

export const resolvedLanguage = computed<ResolvedLanguage>(() => {
  const pref = languageSetting();
  if (pref === "zh-CN" || pref === "en") return pref;
  return detectSystemLanguage();
});

export const isEnglish = (): boolean => resolvedLanguage() === "en";

export function syncAppLanguageSignal(lang: AppLanguage): void {
  const next = normalizeAppLanguage(lang);
  languageSetting.set(next);
  try {
    setLocale(next === "system" ? null : next);
  } catch {
    // Ignore environments where native locale override is unavailable.
  }
}

export function L(zh: string, en: string): string {
  return resolvedLanguage() === "en" ? en : zh;
}

const KNOWN_EN_LABELS: Record<string, string> = {
  // Providers & short names
  "通义千问 (Qwen)": "Qwen",
  "千问": "Qwen",
  "智谱 GLM": "Zhipu GLM",
  "智谱": "Zhipu",
  "豆包 (火山引擎 Ark)": "Doubao (Volcengine Ark)",
  "豆包": "Doubao",
  "硅基流动 (SiliconFlow)": "SiliconFlow",
  "硅基流动": "SiliconFlow",
  "自定义接口（中转站 / 本地）": "Custom API (Relay / Local)",
  "自定义接口": "Custom API",
  "TypeSafe AI（决策专用）": "TypeSafe AI (Decision)",
  // Plan labels & auth modes
  "接入方式": "Auth Mode",
  "套餐线路": "Plan / Endpoint",
  "服务区域": "Region",
  "官方 API": "API Key",
  "按量付费 API 密钥": "Pay-as-you-go API key",
  "ChatGPT 订阅": "ChatGPT OAuth",
  "Plus / Pro / Team 订阅": "Plus / Pro / Team subscription",
  "按量": "Pay-as-you-go",
  "百炼按量付费": "DashScope pay-as-you-go",
  "Coding 国内": "Coding (CN)",
  "百炼 Coding Plan 国内": "DashScope Coding Plan (CN)",
  "Coding 国际": "Coding (Global)",
  "百炼 Coding Plan 国际": "DashScope Coding Plan (Global)",
  "百炼 Token Plan": "DashScope Token Plan",
  "智谱按量付费": "Zhipu pay-as-you-go",
  "GLM Coding Plan 国内": "GLM Coding Plan (CN)",
  "Coding 海外": "Coding (Global)",
  "Moonshot 按量付费": "Moonshot pay-as-you-go",
  "Kimi Code 订阅": "Kimi Code subscription",
  "Kimi Code 国际": "Kimi Code (Global)",
  "火山方舟按量付费": "Volcengine Ark pay-as-you-go",
  "火山方舟 Coding Plan": "Volcengine Ark Coding Plan",
  "国内版": "China",
  "国际版": "Global",
  "按量 / Token Plan 国内": "Pay-as-you-go / Token Plan (CN)",
  "按量 / Coding Plan 国际": "Pay-as-you-go / Coding Plan (Global)",
  "SiliconFlow 国内加速": "SiliconFlow (China)",
  "Go 订阅": "Go Plan",
  "OpenCode Go 包月": "OpenCode Go monthly",
  "Zen 按量": "Zen Pay-as-you-go",
  "OpenCode Console 余额": "OpenCode Console credits",
  "包月订阅": "Monthly",
  "NanoGPT 订阅专属线路": "NanoGPT subscription endpoint",
  "按量余额": "Credits",
  "NanoGPT 通用按量网关": "NanoGPT pay-as-you-go gateway",
  // Key hints
  "sk-sp-...（Coding Plan 密钥）": "sk-sp-... (Coding Plan key)",
  "sk-sp-...（Token Plan 密钥）": "sk-sp-... (Token Plan key)",
  "Coding Plan 密钥": "Coding Plan API key",
  "Z.ai Coding Plan 密钥": "Z.ai Coding Plan API key",
  "sk-kimi-...（Kimi Code 密钥）": "sk-kimi-... (Kimi Code key)",
  "sk-...（中转站密钥，本地模型可留空）": "sk-... (optional for local models)",
  "sk-...（OpenCode 密钥）": "sk-... (OpenCode key)",
  "Kilo Gateway / Pass 密钥": "Kilo Gateway / Pass key",
  "syn_...（Synthetic 订阅密钥）": "syn_... (Synthetic key)",
  "sk-nano-...（订阅密钥）": "sk-nano-... (subscription key)",
  "cpk_...（Chutes 订阅密钥）": "cpk_... (Chutes key)",
  "rq-...（Requesty 密钥）": "rq-... (Requesty key)",
  "vck_...（Vercel AI 密钥）": "vck_... (Vercel AI key)",
  // Web search presets
  "智能搜索": "Smart Search",
  "默认": "Default",
  "可选密钥": "Optional Key",
  "可选，留空使用免费额度": "Optional — leave blank for free tier",
  "需密钥": "Key Required",
  "博查搜索": "Bocha Search",
  "自定义": "Custom",
  "例如 http://127.0.0.1:8080": "e.g. http://127.0.0.1:8080",
  "基础直连": "Built-in",
  "免配置": "No Setup",
  // Memory categories
  "身份画像": "Profile",
  "习惯偏好": "Preference",
  "进行中事项": "Active Project",
  "重要事实": "Key Fact",
  "情感与节点": "Event",
  "经验教训": "Lesson",
};

export function localizeLabel(text: string): string {
  if (resolvedLanguage() !== "en") return text;
  return KNOWN_EN_LABELS[text] ?? text;
}
