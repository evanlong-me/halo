import { settings } from "../../llm/providers";
import { getVoiceDialectProfile } from "./profiles";

export type SpeechTimingMode = "speak_first" | "visual_first" | "concurrent" | "act_first";
export type SpeechPace = "snappy" | "steady" | "cautious";

export interface ParsedVoiceTone {
  cleanText: string;
  toneInstruct: string | null;
}

export interface ParsedTimingTag {
  cleanText: string;
  timingMode: SpeechTimingMode | null;
}

/**
 * Strips optional `[TIMING:speak_first|visual_first|concurrent|act_first]` directive emitted by the LLM
 * so spoken prose stays clean while signaling explicit speech-action synchronization intent.
 */
export function parseTimingTag(raw: string): ParsedTimingTag {
  const re = /\[TIMING:\s*(speak_first|visual_first|concurrent|act_first)\s*\]/gi;
  let timingMode: SpeechTimingMode | null = null;
  const cleanText = raw
    .replace(re, (_m, inner: string) => {
      const normalized = String(inner ?? "").trim().toLowerCase();
      if (
        normalized === "speak_first" ||
        normalized === "visual_first" ||
        normalized === "concurrent" ||
        normalized === "act_first"
      ) {
        timingMode = normalized;
      }
      return "";
    })
    .replace(/([^\n\r])[ \t]{2,}/g, "$1 ")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { cleanText, timingMode };
}

/**
 * Maps a turn-level SpeechPace from System One to a stable Qwen3-TTS CustomVoice `instruct`.
 * Keeping `instruct` constant across clauses within the same turn preserves `halo_qwen_tts.py`'s
 * clause-coalescing Metal KV cache optimization (eliminating ~450ms inter-clause prefills).
 */
export function resolvePaceVoiceInstruct(
  pace: SpeechPace | null | undefined,
  voiceId?: string,
): string | null {
  if (!pace) return null;
  const profile = getVoiceDialectProfile(voiceId ?? settings().localTtsVoice);
  if (pace === "snappy") {
    return "自然口语化，轻快干脆不拖沓，像身边的朋友利落聊天，中英自然衔接";
  }
  if (pace === "steady") {
    return "清晰从容，语速适中略缓，有自然的讲解停顿感，中英自然衔接";
  }
  if (pace === "cautious") {
    return "沉稳平和，语速放缓、重点清晰，像朋友耐心确认细节，中英自然衔接";
  }
  return profile.liveSpeechInstruct;
}

/**
 * Strips optional `[TONE:xxx]` directive emitted by the LLM so spoken prose stays clean
 * while feeding the requested emotional style directly into Qwen3-TTS CustomVoice.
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
    // Collapse horizontal duplicate spaces left by stripped tags WITHOUT destroying Markdown newlines or list indentation!
    .replace(/([^\n\r])[ \t]{2,}/g, "$1 ")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { cleanText, toneInstruct };
}

export interface ParsedPointTag {
  spokenText: string;
  x: number | null;
  y: number | null;
  label: string | null;
  screenNumber: number | null;
}

/**
 * Parses `[POINT:x,y:label]` / `[POINT:x,y:label:screen2]` / `[POINT:none]`
 * so text can be spoken cleanly while coordinates fly the virtual cursor.
 */
export function parsePointTag(rawText: string): ParsedPointTag {
  const re =
    /\[POINT:(?:none|(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)(?::([^\]:\s][^\]:]*?))?(?::screen(\d+))?)\]/i;
  const match = re.exec(rawText);
  if (!match) {
    return {
      spokenText: rawText.replace(/\[POINT:[^\]]*$/i, "").trim(),
      x: null,
      y: null,
      label: null,
      screenNumber: null,
    };
  }
  const spokenText = `${rawText.slice(0, match.index)}${rawText.slice(match.index + match[0].length)}`
    .replace(/\[POINT:[^\]]*$/i, "")
    .replace(/([^\n\r])[ \t]{2,}/g, "$1 ")
    .replace(/\r\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!match[1] || !match[2]) {
    return {
      spokenText,
      x: null,
      y: null,
      label: "none",
      screenNumber: null,
    };
  }
  const x = Number(match[1]);
  const y = Number(match[2]);
  const label = match[3] ? match[3].trim() : null;
  const screenNumber = match[4] ? Number(match[4]) : null;
  return {
    spokenText,
    x: Number.isFinite(x) ? x : null,
    y: Number.isFinite(y) ? y : null,
    label,
    screenNumber: screenNumber && Number.isFinite(screenNumber) ? screenNumber : null,
  };
}

/**
 * Infers a natural, human-sounding Qwen3-TTS `instruct` cue from reply content + selected voice.
 */
export function inferContextVoiceInstruct(
  text: string,
  contextHint = "",
  voiceId?: string,
): string {
  const profile = getVoiceDialectProfile(voiceId ?? settings().localTtsVoice);
  const combined = `${contextHint}\n${text}`.toLowerCase();
  const reply = text.trim();

  if (/(故事|从前|那天|夜里|忽然|怀表|传说|森林|月光|story|once upon)/.test(combined)) {
    return "温柔沉静地讲故事，自然有画面感，语速舒缓";
  }
  if (/(报错|失败|错误|没找到|权限|注意|抱歉|不好意思|无法|异常|超时|error|failed|sorry|warning)/.test(reply.toLowerCase())) {
    return "沉稳平和，带一点安抚感，像朋友耐心帮忙排查，语速自然";
  }
  if (/(点这里|点这个|这边|这里|右上角|左上角|右下角|左下角|圈出来|按一下|第一步|先点|看屏幕)/.test(reply)) {
    return "清晰干脆，像朋友在旁边顺手指路，轻快自然";
  }
  if (/(搞定|好了|完成|成功|太棒|没问题|可以了|已经打开|已发|done|all set|nice|awesome|!|！)/.test(reply.toLowerCase())) {
    return "轻松明快，带一点笑意，像熟人聊天一样自然";
  }
  if (/[?？]$/.test(reply) || /(吗[?？]|呢[?？]|要不要|哪一个|哪种)/.test(reply)) {
    return "温和自然，语尾轻轻上扬，像朋友随口确认一样亲切";
  }
  if (/(哈哈|笑死|有趣|好玩|不错|赞|cool|haha|lol)/.test(combined)) {
    return "轻松幽默，语调活泼自然，像好朋友闲聊";
  }
  return profile.liveSpeechInstruct;
}

const STRONG_MOOD_ERROR_RE =
  /(?:报错|失败|错误|没找到|找不到|权限|注意|抱歉|不好意思|无法|异常|超时|\b(?:error|failed|sorry|warning)\b)/i;
const STRONG_MOOD_QUESTION_RE = /(?:[?？]\s*$|吗[?？]|呢[?？]|要不要|哪一个|哪种)/;
const STRONG_MOOD_DONE_RE =
  /(?:搞定|好了|完成|成功|太棒|没问题|可以了|已经打开|已发|\b(?:done|all set|nice|awesome)\b|[!！]\s*$)/i;

/**
 * Returns true if a clause carries a distinct emotional shift (error/apology, question, or upbeat
 * completion) that should naturally shift Qwen3-TTS prosody even within an ongoing beat.
 */
export function hasStrongMoodShift(clause: string): boolean {
  const clean = clause.trim();
  if (!clean) return false;
  return (
    STRONG_MOOD_ERROR_RE.test(clean) ||
    STRONG_MOOD_QUESTION_RE.test(clean) ||
    STRONG_MOOD_DONE_RE.test(clean)
  );
}

/**
 * Builds a warm, natural continuation instruct when Halo smoothly pivots to a new beat right after
 * finishing an earlier short clause (preserving the speaker's character & conversational flow).
 */
export function buildContinuityVoiceInstruct(baseInstruct: string): string {
  const clean = baseInstruct.trim();
  if (!clean) {
    return "自然口语化，顺畅自然地接着往下说，轻松亲切，中英自然衔接";
  }
  if (clean.includes("接着") || clean.includes("衔接")) {
    return clean;
  }
  return `${clean}，语气温和连贯，自然顺畅地接着往下说`;
}

/**
 * Resolves the prosody instruct for a clause inside a beat:
 * - Explicit LLM `[TONE:...]` or turn-locked pace instruct always wins.
 * - Within the same beat, locks the inferred opening tone across consecutive clauses so Qwen3-TTS
 *   maintains cohesive energy & pitch (zero mid-sentence prosody whiplash), while still allowing
 *   expressive mood shifts on questions, errors, or upbeat wrap-ups.
 * - On the opening clause right after a natural self-cancellation (soft supersede), smoothly blends
 *   conversational continuity into the active speaker's natural voice tone.
 */
export function resolveBeatClauseInstruct(params: {
  clause: string;
  explicitToneInstruct?: string | null;
  turnPaceInstruct?: string | null;
  lockedBeatInstruct?: string | null;
  contextHint?: string;
  voiceId?: string;
  isPostSupersedeBridge?: boolean;
}): { instruct: string; nextLockedBeatInstruct: string } {
  const voice = params.voiceId ?? settings().localTtsVoice ?? "Vivian";
  if (params.explicitToneInstruct?.trim()) {
    const explicit = params.explicitToneInstruct.trim();
    return { instruct: explicit, nextLockedBeatInstruct: explicit };
  }
  if (params.turnPaceInstruct?.trim()) {
    const pace = params.turnPaceInstruct.trim();
    return { instruct: pace, nextLockedBeatInstruct: pace };
  }
  const inferred = inferContextVoiceInstruct(params.clause, params.contextHint ?? "", voice);
  if (params.lockedBeatInstruct && !hasStrongMoodShift(params.clause)) {
    return {
      instruct: params.lockedBeatInstruct,
      nextLockedBeatInstruct: params.lockedBeatInstruct,
    };
  }
  const resolved =
    params.isPostSupersedeBridge && !hasStrongMoodShift(params.clause)
      ? buildContinuityVoiceInstruct(inferred)
      : inferred;
  return {
    instruct: resolved,
    nextLockedBeatInstruct: inferred,
  };
}

const HANGING_STANDALONE_CONNECTOR_RE =
  /^(?:因为|如果|虽然|但是|不过|而且|并且|然后|所以|或者|另外|比如|就是|其实|总之|不仅|不但|只要|既然|接着|顺便|同时|还有|那|那么|好吧|嗯)[，、；,;：:\s]*$/;

const HANGING_TRAILING_PARTICLE_RE =
  /(?:把|给|向|往|从|对|和|与|跟|被|让|将|以及|或者|并且|而且|但是|不过|然后|因为|如果|虽然|所以|的|地|得)[，、；,;：:\s]*$/;

/**
 * Returns true if cutting at a soft pause (comma/colon) would leave an unnatural hanging fragment
 * (e.g. "如果，", "我先把，", "因为我刚才把，") that would sound cut off if naturally superseded.
 */
export function isHangingClauseFragment(piece: string): boolean {
  const clean = piece.trim();
  if (!clean) return true;
  if (HANGING_STANDALONE_CONNECTOR_RE.test(clean)) return true;
  const noPunct = clean.replace(/[，、；,;：:\s]+$/g, "").trim();
  if (!noPunct || noPunct.length < 4) return true;
  return HANGING_TRAILING_PARTICLE_RE.test(clean);
}

const PREMATURE_COMPLETION_CN_RE =
  /(?:已经(?:帮你|给你|为你|把)?[^\s，。！？!?,.;；]{0,12}(?:打开|点开|点击|切换|切到|改好|设置好|保存|发送|输入|关闭|弄好|搞定|完成|操作|处理|找到|填好|启动)[^\s，。！？!?,.;；]{0,10}了|搞定了|完成了|都弄好了|已经好了|切过去了|发过去了|保存好了|点好了)/;

const PREMATURE_COMPLETION_EN_RE =
  /\b(?:i(?:'ve| have)\s+(?:already\s+)?(?:opened|clicked|switched|changed|saved|sent|typed|closed|updated|done|completed|finished)|all\s+done|all\s+set|it(?:'s| is)\s+(?:all\s+)?done)\b/i;

/**
 * Returns true if a spoken clause claims a desktop action is ALREADY finished.
 * Used by the Action-Synced Speech Pipeline to hold back premature "already done!"
 * claims until we confirm the LLM step actually has no pending tool calls.
 */
export function isPrematureCompletionClaim(clause: string): boolean {
  const clean = clause.trim();
  if (!clean) return false;
  return PREMATURE_COMPLETION_CN_RE.test(clean) || PREMATURE_COMPLETION_EN_RE.test(clean);
}

/**
 * Incrementally consumes streamed LLM text deltas:
 *  - Extracts `[POINT:...]` tags for live cursor flight
 *  - Strips `[TONE:...]`, `[POINT:...]`, Markdown & code blocks
 *  - Emits speakable clauses early (aggressive first clause at >=6 chars on pause punctuation)
 */
