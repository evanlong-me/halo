import type { Locale } from "../i18n.ts";
import { en } from "./en.ts";
import { zh, type BentoTile, type Dictionary, type LocalFirstTab, type ShowcaseTab } from "./zh.ts";

export type { BentoTile, Dictionary, LocalFirstTab, ShowcaseTab };

export function getDictionary(locale: Locale): Dictionary {
  return locale === "en" ? en : zh;
}
