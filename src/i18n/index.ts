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
  "千问": "Qwen",
  "通义千问 (Qwen)": "Qwen",
  "智谱 GLM": "Zhipu GLM",
  "智谱": "Zhipu",
  "豆包": "Doubao",
  "硅基流动": "SiliconFlow",
  "自定义接口": "Custom API",
  "接入方式": "Auth Mode",
  "官方 API": "API Key",
  "ChatGPT 订阅": "ChatGPT OAuth",
  "按量付费 API 密钥": "Pay-as-you-go API key",
  "Plus / Pro / Team 订阅": "Plus / Pro / Team subscription",
  "套餐线路": "Plan / Endpoint",
};

export function localizeLabel(text: string): string {
  if (resolvedLanguage() !== "en") return text;
  return KNOWN_EN_LABELS[text] ?? text;
}
