import type { Locale } from "../i18n.ts";
import { en } from "./en.ts";
import { zh, type Dictionary } from "./zh.ts";

export type { Dictionary };

export function getDictionary(locale: Locale): Dictionary {
  return locale === "en" ? en : zh;
}
