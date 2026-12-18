import { signal } from "nsh";

export const voiceNotice = signal<{ ok: boolean; text: string } | null>(null);

export interface ParsedVoiceTone {
  cleanText: string;
  toneInstruct: string | null;
}

/**
 * Strips optional `[TONE:xxx]` directive emitted by the LLM so displayed text stays clean.
 */
export function parseVoiceToneTag(raw: string): ParsedVoiceTone {
  const re = /\[TONE:([^\]]+)\]/gi;
  let toneInstruct: string | null = null;
  const cleanText = raw
    .replace(re, (_m, inner: string) => {
      const t = String(inner ?? "").trim();
      if (t) toneInstruct = t;
      return "";
    })
    .replace(/\s{2,}/g, " ")
    .trim();
  return { cleanText, toneInstruct };
}
