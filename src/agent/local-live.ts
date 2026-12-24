import { signal } from "nsh";
import { settings } from "../llm/providers";
import { Native } from "../native";
import {
  batchCursorUpdates,
  clearCursorActivity,
  CURSOR_PRIORITY,
  invalidateCursorSyncCache,
  setCursorActivity,
} from "./cursor-status";
import { logEvent } from "./logger";
import {
  buildContinuityVoiceInstruct,
  hasStrongMoodShift,
  isFastSenseVoiceReady,
  isLocalVoiceReady,
  isPrematureCompletionClaim,
  refreshVoiceStatus,
  registerLiveCursorOwnerCheck,
  registerVoiceStopHook,
  resolveBeatClauseInstruct,
  resolvePaceVoiceInstruct,
  StreamingSpeechChunker,
  type ParsedPointTag,
  type SpeechPace,
  type SpeechTimingMode,
} from "./voice";

export type LocalRealtimeMode = "live" | "ptt";

export const realtimeLiveConnecting = signal(false);
export const realtimeLiveActive = signal(false);
export const realtimeSessionMode = signal<"idle" | "live" | "ptt">("idle");
export const realtimePttHolding = signal(false);
export const realtimePttStandby = signal(false);
export const realtimeLiveStatus = signal<string>("未连接");
export const realtimeLiveMuted = signal(false);
export const realtimeLivePausedInfo = signal<{
  statusLabel: string;
  cursorLabel: string;
  remainingSteps: string[];
} | null>(null);

const CN_CANCEL_INTENT_RE =
  /^(?:先|请|快|快点|赶紧|马上|帮我)?(?:停|停下|停下吧|停一下|停一下吧|停下来|停止|停止执行|停止任务|先停|等等|等一下|慢着|暂停|取消|取消吧|取消任务|取消操作|取消当前任务|先取消|别动|先别动|别点了|不要点了|别打了|不要打了|别操作了|不要操作了|别弄了|别做了|不要做了|不做了|先别做了|不用继续了|别继续了|不用弄了|莫动|莫点了|算了|算了吧|算了不弄了|算了不做了|不用了|先不用了)(?:[，。！？!,.?\s]*)$/;

const EN_CANCEL_INTENT_RE =
  /^(?:please\s+)?(?:stop|stop it|stop that|stop everything|stop the task|cancel|cancel that|cancel task|cancel everything|abort|never\s*mind|nevermind|hold on|wait|pause)(?:[!.,?\s]*)$/i;

const CN_PIVOT_INTENT_RE =
  /^(?:等等|等一下|慢着|先别|别管|不用管|先不管|算了|不用了|换个|换一(?:个|种)|不是(?:这个|那个)|不对|改(?:成|做|看|用)|我(?:想问|要问|是说|是想)|先帮我|另外|顺便问一下|停一下)[，,、\s]*.+/;

const EN_PIVOT_INTENT_RE =
  /^(?:wait|hold on|actually|never\s*mind|scratch that|instead|forget that|switch to|let'?s\s+(?:do|check|try)|no,?\s+i\s+(?:mean|want))\b.+/i;

const CN_EXPLICIT_ABANDON_PIVOT_RE =
  /^(?:(?:先)?别(?:弄|做|查|找|管|点|搜|写|发)(?:这个|它|那个)了|别管(?:这个|它|当前(?:任务)?)了|不用(?:弄|做|查|找|管|继续)(?:这个|它|当前(?:任务)?|前面)了?|算了[，,\s]+(?:帮我|给我|去|查|搜|打开|换|看|做|写)|换个(?:任务|方向|需求)|换个话题[，,\s]+(?:帮我|给我|去|查|搜|打开|看|写|发|做)|(?:先放一放|先不管(?:这个|它|前面)?|不用管(?:这个|它|前面)?了?|别继续(?:做|弄|查|点)?了)[，,\s]+.+|(?:先)?停一下[，,\s]+(?:帮我|去|换|做|查|打开|看))/;

const EN_EXPLICIT_ABANDON_PIVOT_RE =
  /^(?:forget that|scratch that|never\s*mind|nevermind|abort that|drop that|stop that|leave that|switch topic|new topic)[,\s]+.+/i;

const CN_SIDE_QUESTION_RE =
  /^(?:顺便问(?:一下|个)?|我(?:想问|要问|先问|问一下)|请问(?:一下)?|问个问题|话说|对了[，,\s]+.*(?:吗|呢|几|什么|谁|哪|怎么|为什么|[?？]$)|换个话题[，,\s]+.*(?:吗|呢|几|什么|谁|哪|怎么|为什么|[?？]$))/;

const EN_SIDE_QUESTION_RE =
  /^(?:by the way|btw|quick question|off topic|side question)\b/i;

const CN_EXPLICIT_STEER_RE =
  /^(?:请|先|再|帮我|麻烦|我想|我要|等等[，,\s]+|等一下[，,\s]+)?(?:改(?:成|用|为|做|一下|掉|个)|修改(?:一下)?|调整(?:一下)?|换(?:成|用|一个|个|一下)|不要(?:点|用|选|写|发|搜|做|管|保留|包含)|别(?:点|用|选|写|发|搜|做|管|保留|包含)|不用(?:做|管|点|搜|写|发|执行)|点(?:一下|击)?(?:左边|右边|上面|下面|这个|那个|第|旁边|取消|确认|发送|保存)|(?:往|向)[上下左右]?(?:滚|滑|翻|拉|拖)|再(?:往|向|多|少|试|点|查|找|搜|加|拖)|顺便(?:把|帮我把|也把|加上|写上|改|发|存|导出)|另外(?:把|也把|加上|帮我把|帮我|还要)|把.{1,28}(?:改成|换成|加上|删掉|去掉|发给|存到|导出|放到|移到)|只(?:看|要|留|改|做|搜|找)|不对|不是(?:这个|那个)|错了|搞错了|点错了|漏了|少了|跳过(?:这步|这个|第.{1,3}步)?|继续|接着(?:做|执行|往下)|加快|慢一点|简洁一点|详细一点|用(?:中文|英文|Chrome|Safari|终端|命令行)|改成(?:中文|英文|Markdown|表格))/;

const CN_INLINE_STEER_RE =
  /(?:调整一下|修正一下|补充一下|修改(?:一下)?(?:步骤|计划|要求|目标)|改一下(?:步骤|计划|要求|目标|方式)|跳过(?:这步|第.{1,3}步|后面)|不用(?:做)?第.{1,3}步|点右边|点左边|点上面|点下面|往下滚|往上滚|往左滑|往右滑|改用.{1,16}|换成.{1,16}|存到.{1,16}|放到.{1,16}|把.{1,20}(?:改成|换成|加上|删掉|去掉|存到|放到)|当前(?:这个|任务).{0,8}(?:改|换|加|删|跳|停|取消)|先.{1,12}再.{1,12})/;

const EN_EXPLICIT_STEER_RE =
  /^(?:(?:wait|hold on)[,\s]+)?(?:switch to|use .+ instead|instead[,\s]+(?:use|click|open|try|search|write|do)|actually[,\s]+(?:use|click|open|try|change|make|add|put|search|do|skip)|no[,\s]+(?:click|use|the other|i mean|change|i want)|click (?:the|on)|scroll (?:up|down|left|right)|also (?:add|include|update|save)|change (?:it|that|the|step|plan) to|modify (?:the )?(?:step|plan|task)|update (?:the )?plan|make it|skip (?:this|that|step)|don'?t (?:do|click|include|use)|continue|keep going)\b/i;

const CN_ACTION_DIRECTIVE_STEER_RE =
  /^(?:帮我|请|麻烦|然后|接着|再|先|给我|我想让你|我让你|我是让你|我要|直接|去)?(?:播放|暂停|继续播放|切到|切歌|换一首|下一首|上一首|搜索|搜一下|搜|查一下|输入|打字|填|填写|写上|发送|发出去|打开|关掉|关闭|最小化|最大化|全屏|选中|勾选|取消勾选|点开|点进去|点那个|点这个|点一下|点击|双击|右键|按一下|按下|回车|返回|后退|刷新|保存|复制|粘贴|删除|清空|放大|缩小|静音|取消静音|调大|调小)/;

const CN_CORRECTION_TARGET_RE =
  /(?:我让你点|我是让你|点的是|不是这个|不是那个|点那个|点这个|搜的是|要打开的是|要播的是|我要的是|你点错了|点偏了|没点中|没反应|没点上)/;

const EN_ACTION_DIRECTIVE_STEER_RE =
  /^(?:please\s+|then\s+|now\s+|just\s+|go\s+)?(?:play|pause|resume|search(?:\s+for)?|type|enter|send|submit|open|close|select|check|uncheck|toggle|press|hit|refresh|reload|go\s+back|save|copy|paste|delete|clear|mute|unmute|i\s+meant|that'?s\s+wrong|wrong\s+one|missed\s+it)\b/i;

const CN_INCOMPLETE_TRAILING_RE =
  /(?:^(?:帮我|请帮我|麻烦帮我|给我|那个|这个|就是|然后|先帮我|我想|我要|你可以|能不能)$|(?:帮我把|给我把|把我|把刚才|把那个|把这个|打开那个|打开这个|点一下那个|点那个|点这个|点击那个|点击这个|搜索那个|输入那个|切到那个|放到|发给|改成|换成|然后|并且|而且|或者|就是说?|比如|像那个|那个|这个|的|把|给|向|往|从|在|用|让|跟|对|和|并|再|先)$)/;

const EN_INCOMPLETE_TRAILING_RE =
  /(?:^(?:can you|could you|please|help me|open|click|play|search|type|and|then|so|uh|um)$|\b(?:and|or|then|the|a|an|to|for|into|from|with|on|in|at|that|this|my|please|click|open|play|search|type)$)/i;

/**
 * Detects clearly unfinished mid-sentence trailing fragments (e.g. "帮我把…", "点一下那个…", "open the…")
 * so live mode can hold ~700ms for the user's continuation and stitch both halves together,
 * while complete commands ("停", "打开微信", "点播放") execute with 0ms added wait.
 */
export function isIncompleteTrailingUtterance(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  // Strong terminal punctuation (`！`, `？`, `!`, `?`) clearly closes an utterance;
  // Qwen3-ASR routinely appends a trailing `。` even onto mid-sentence pause fragments
  // (e.g. "兄弟，把你所有记忆和。"), so strip `。` before testing trailing-fragment rules.
  if (/[！？!?]$/.test(trimmed)) return false;
  const clean = trimmed.replace(/[。，,、\s…\.]+$/g, "").trim();
  if (!clean) return false;
  if (isLiveActionCancelIntent(clean)) return false;
  if (CN_INCOMPLETE_TRAILING_RE.test(clean)) return true;
  if (EN_INCOMPLETE_TRAILING_RE.test(clean)) return true;
  return false;
}

export type SemanticVoiceDirectiveKind =
  | "guard_approve"
  | "guard_reject"
  | "cancel_task"
  | "steer_task"
  | "end_session";

const SEMANTIC_VOICE_DIRECTIVE_TAGS: ReadonlyArray<{
  tag: string;
  kind: SemanticVoiceDirectiveKind;
}> = [
  { tag: "[GUARD_APPROVE]", kind: "guard_approve" },
  { tag: "[GUARD_REJECT]", kind: "guard_reject" },
  { tag: "[CANCEL_TASK]", kind: "cancel_task" },
  { tag: "[STEER_TASK]", kind: "steer_task" },
  { tag: "[END_SESSION]", kind: "end_session" },
];

export const MAX_SEMANTIC_DIRECTIVE_TAG_LEN = 16;

/**
 * Parses an optional leading semantic control tag emitted by Halo's LLM (`[GUARD_APPROVE]`,
 * `[GUARD_REJECT]`, `[CANCEL_TASK]`, `[STEER_TASK]`, `[END_SESSION]`), returning whether
 * the stream prefix is still potentially forming a tag (`pending: true`) or resolved.
 */
export function parseSemanticVoiceDirective(
  buffer: string,
  isFinal = false,
): {
  pending: boolean;
  directive: SemanticVoiceDirectiveKind | null;
  spokenText: string;
} {
  const trimmed = buffer.trimStart();
  for (const entry of SEMANTIC_VOICE_DIRECTIVE_TAGS) {
    if (trimmed.startsWith(entry.tag)) {
      return {
        pending: false,
        directive: entry.kind,
        spokenText: trimmed.slice(entry.tag.length).trimStart(),
      };
    }
  }
  if (!isFinal && trimmed.startsWith("[") && trimmed.length < MAX_SEMANTIC_DIRECTIVE_TAG_LEN) {
    const couldMatch = SEMANTIC_VOICE_DIRECTIVE_TAGS.some((entry) =>
      entry.tag.startsWith(trimmed),
    );
    if (couldMatch) {
      return { pending: true, directive: null, spokenText: "" };
    }
  }
  return { pending: false, directive: null, spokenText: buffer };
}

export type RealtimeInterruptKind =
  | "noise"
  | "action_guard_semantic"
  | "cancel"
  | "soft_reset"
  | "steer"
  | "pivot"
  | "normal_interrupt"
  | "new_turn";

export interface RealtimeInterruptContext {
  /** Whether a multi-step Realtime task or background Control task is currently running. */
  hasActiveTask: boolean;
  /** Whether a high-risk Action Guard prompt is awaiting user confirmation. */
  hasPendingActionGuard?: boolean;
  /** Whether `parseSoftResetIntent(text).isReset` matched. */
  isSoftReset?: boolean;
}

/**
 * Unified intent router for Realtime voice & text interruptions:
 * - While a high-risk Action Guard dialog is awaiting user decision, EVERY non-noise spoken reply
 *   is routed to `action_guard_semantic` for true LLM semantic understanding (ZERO hardcoded
 *   approve/reject keywords!).
 * - Normal interruptions / unrelated questions (`normal_interrupt`) NEVER abort, pause, or pollute
 *   an ongoing background/multi-step task; they are answered on a concurrent side channel.
 * - ONLY explicit task steering (`steer`) adjusts/redirects the active task, preserving its plan & goal.
 * - ONLY explicit abandon/pivot (`pivot`), cancel (`cancel`), or reset (`soft_reset`) terminates the task.
 */
export function classifyRealtimeInterruption(
  text: string,
  ctx: RealtimeInterruptContext,
): RealtimeInterruptKind {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || isLikelyNoiseTranscript(clean)) {
    return "noise";
  }
  if (ctx.hasPendingActionGuard) {
    return "action_guard_semantic";
  }
  if (ctx.isSoftReset) {
    return "soft_reset";
  }
  if (isLiveActionCancelIntent(clean)) {
    return "cancel";
  }
  if (!ctx.hasActiveTask) {
    return "new_turn";
  }
  if (CN_EXPLICIT_ABANDON_PIVOT_RE.test(clean) || EN_EXPLICIT_ABANDON_PIVOT_RE.test(clean)) {
    return "pivot";
  }
  if (CN_SIDE_QUESTION_RE.test(clean) || EN_SIDE_QUESTION_RE.test(clean)) {
    return "normal_interrupt";
  }
  if (
    CN_EXPLICIT_STEER_RE.test(clean) ||
    CN_INLINE_STEER_RE.test(clean) ||
    CN_ACTION_DIRECTIVE_STEER_RE.test(clean) ||
    CN_CORRECTION_TARGET_RE.test(clean) ||
    EN_EXPLICIT_STEER_RE.test(clean) ||
    EN_ACTION_DIRECTIVE_STEER_RE.test(clean)
  ) {
    return "steer";
  }
  return "normal_interrupt";
}

const NOISE_ONLY_PUNCT_RE = /^[\s\p{P}\p{S}♪♫🎵🎶]+$/u;
const NOISE_BRACKET_TAG_RE = /^(?:[\[(（【]\s*(?:音乐|掌声|笑声|咳嗽|噪音|杂音|背景音|静音|空白|music|applause|laughter|noise|silence)\s*[\])）】]\s*)+$/i;
const NOISE_HALLUCINATION_RE =
  /^(?:嗯+|呃+|啊+|哦+|噢+|额+|哼+|嘶+|哈+|喂+|字幕(?:由.*提供)?|感谢观看|谢谢观看|请不吝点赞|订阅.*频道|thanks?\s+for\s+watching|subscribe|uh+|um+|ah+|mm+|hmm+)$/i;

/**
 * Returns true ONLY for short, unambiguous stop/cancel interjections during active desktop
 * execution. Longer task sentences that merely contain words like "取消" or "停止"
 * must return false so they are treated as steering instructions instead.
 */
export function isLiveActionCancelIntent(text: string): boolean {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return false;
  if (CN_CANCEL_INTENT_RE.test(clean)) {
    return clean.length <= 16;
  }
  return EN_CANCEL_INTENT_RE.test(clean);
}

/**
 * Returns true when the user is interrupting an ongoing live turn/task to pivot thoughts,
 * change direction, or switch to a different request instead of merely refining the current click.
 */
export function isLivePivotOrInterruptIntent(text: string): boolean {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean || isLiveActionCancelIntent(clean)) return false;
  if (CN_PIVOT_INTENT_RE.test(clean) || EN_PIVOT_INTENT_RE.test(clean)) {
    return true;
  }
  return /(?:先别(?:弄|做|查|找|管|点)了|不用(?:弄|做|查|找|管)这个|换个(?:话题|思路|方向)|别管这个了|先不管这个)/.test(
    clean,
  );
}

/**
 * Filters pure ambient noise / ASR phantom artifacts (e.g. standalone filler grunts, bracketed
 * music tags, YouTube subtitle hallucinations) while preserving valid short commands ("停/好/对/是/行/继续").
 */
export function isLikelyNoiseTranscript(text: string): boolean {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return true;
  if (NOISE_ONLY_PUNCT_RE.test(clean)) return true;
  if (NOISE_BRACKET_TAG_RE.test(clean)) return true;
  const stripped = clean.replace(/[。，、！？!?,.\s]+$/g, "").trim();
  if (!stripped) return true;
  return NOISE_HALLUCINATION_RE.test(stripped);
}

const B64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const B64_LOOKUP = new Uint8Array(256).fill(255);
for (let i = 0; i < B64_CHARS.length; i++) {
  B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;
}

function base64ToBytes(b64: string): Uint8Array {
  const clean = b64.replace(/[^A-Za-z0-9+/=]/g, "");
  if (!clean) return new Uint8Array(0);
  const pad = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const outLen = (clean.length * 3) / 4 - pad;
  const out = new Uint8Array(outLen);
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const a = B64_LOOKUP[clean.charCodeAt(i)] ?? 0;
    const b = B64_LOOKUP[clean.charCodeAt(i + 1)] ?? 0;
    const c = B64_LOOKUP[clean.charCodeAt(i + 2)] ?? 0;
    const d = B64_LOOKUP[clean.charCodeAt(i + 3)] ?? 0;
    const triple = (a << 18) | (b << 12) | (c << 6) | d;
    if (p < outLen) out[p++] = (triple >> 16) & 0xff;
    if (p < outLen) out[p++] = (triple >> 8) & 0xff;
    if (p < outLen) out[p++] = triple & 0xff;
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += B64_CHARS[(triple >> 18) & 0x3f];
    out += B64_CHARS[(triple >> 12) & 0x3f];
    out += i + 1 < bytes.length ? B64_CHARS[(triple >> 6) & 0x3f] : "=";
    out += i + 2 < bytes.length ? B64_CHARS[triple & 0x3f] : "=";
  }
  return out;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.byteLength;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

let globalTurnSeq = 100;
let latestSpeakerActive = false;
let latestTtsInFlight = false;
let latestBufferedMs = 0;

export interface LocalAudioTelemetrySnapshot {
  speaking: boolean;
  ttsInFlight: boolean;
  bufferedMs: number;
}

const activeSpeechSchedulers = new Set<LiveSpeechBeatScheduler>();

function notifyActiveSpeechSchedulers(snapshot: LocalAudioTelemetrySnapshot): void {
  for (const scheduler of activeSpeechSchedulers) {
    scheduler.onAudioTelemetry(snapshot);
  }
}

export function hasScheduledLocalSpeech(): boolean {
  for (const scheduler of activeSpeechSchedulers) {
    if (scheduler.hasPendingWork()) return true;
  }
  return false;
}

function getLocalSpeechProgressSignature(): string {
  let pendingTotal = 0;
  let dispatchTotal = 0;
  for (const scheduler of activeSpeechSchedulers) {
    pendingTotal += scheduler.getPendingCount();
    dispatchTotal += scheduler.getDispatchCount();
  }
  return `${latestSpeakerActive ? 1 : 0}:${latestTtsInFlight ? 1 : 0}:${Math.round(latestBufferedMs / 100)}:${pendingTotal}:${dispatchTotal}`;
}

export function cancelAllActiveSpeechSchedulers(): void {
  for (const scheduler of Array.from(activeSpeechSchedulers)) {
    scheduler.cancelAll();
  }
}

registerVoiceStopHook(() => {
  cancelAllActiveSpeechSchedulers();
});

export function nextLocalTurnGen(): number {
  globalTurnSeq += 1;
  return globalTurnSeq;
}

export function isLocalSpeakerActive(): boolean {
  return latestSpeakerActive;
}

export function isLocalTtsSynthesizing(): boolean {
  return latestTtsInFlight;
}

export function getLocalSpeechBufferedMs(): number {
  return latestBufferedMs;
}

export function isLocalSpeechBusy(): boolean {
  return latestSpeakerActive || latestTtsInFlight || latestBufferedMs > 0 || hasScheduledLocalSpeech();
}

/**
 * Waits until Halo finishes speaking any queued/in-flight TTS narration (used for speech-action
 * synchronization like "说完再翻页/点击" or "说完谢幕语再停录屏").
 *
 * Progress-aware & breath-settled:
 * - Never prematurely cuts off healthy long narrations (e.g. 40-60s slide presentations) while
 *   audio buffers or scheduled clauses are actively advancing; only breaks early if the audio
 *   pipeline stalls with zero progress for `stallTimeoutMs` (default 20s).
 * - Requires `settleQuietMs` (default 240ms in live audio) of unbroken silence after speech ends
 *   so brief inter-clause IPC gaps never cause premature action jump-ahead, and the hand moves
 *   with a natural human breath beat right after the last word lands.
 * - Immediately aborts if `signal` aborts (barge-in, stop, or mouse takeover).
 */
export async function waitForLocalSpeechIdle(
  maxMs = 180_000,
  signal?: AbortSignal,
  opts?: {
    probeBusy?: () => boolean;
    minGraceMs?: number;
    settleQuietMs?: number;
    stallTimeoutMs?: number;
    probeProgress?: () => string;
  },
): Promise<boolean> {
  if (signal?.aborted) return false;
  const probe = opts?.probeBusy ?? isLocalSpeechBusy;
  const progressProbe =
    opts?.probeProgress ?? (opts?.probeBusy ? undefined : getLocalSpeechProgressSignature);
  // Give a brief grace window if audio was just enqueued and CoreAudio/TTS hasn't flipped yet.
  const minGrace = Math.max(0, opts?.minGraceMs ?? 120);
  // Require continuous silence after speech finishes so inter-clause gaps never leak early actions.
  const settleQuietMs = Math.max(0, opts?.settleQuietMs ?? (opts?.probeBusy ? 0 : 240));
  const stallTimeoutMs = Math.max(1_000, opts?.stallTimeoutMs ?? 20_000);
  const startedAt = Date.now();
  const deadline = startedAt + Math.max(120, Math.min(300_000, maxMs));
  let sawBusy = probe();
  let quietSince = 0;
  let lastProgressSig = progressProbe ? progressProbe() : "";
  let lastProgressAt = startedAt;
  while (!signal?.aborted && Date.now() < deadline) {
    const now = Date.now();
    const busy = probe();
    if (busy) {
      sawBusy = true;
      quietSince = 0;
      if (progressProbe) {
        const sig = progressProbe();
        if (sig !== lastProgressSig) {
          lastProgressSig = sig;
          lastProgressAt = now;
        } else if (now - lastProgressAt >= stallTimeoutMs) {
          return false;
        }
      }
    } else if (sawBusy) {
      if (settleQuietMs === 0) {
        return true;
      }
      if (quietSince === 0) {
        quietSince = now;
      } else if (now - quietSince >= settleQuietMs) {
        return true;
      }
    } else if (now - startedAt >= minGrace) {
      return true;
    }
    await new Promise((r) => setTimeout(r, 35));
  }
  return !probe();
}

/**
 * Anti-drift pacing helper: when continuous talk-while-acting steps are both speaking and moving
 * the real mouse, pauses briefly only if CoreAudio already holds a large backlog (`> highWaterMs`)
 * until it drains below `targetMs`, keeping voice and cursor naturally synchronized without
 * ever drifting 10-20s apart.
 */
export async function waitForLocalSpeechBacklogBelow(
  targetMs = 1400,
  highWaterMs = 2800,
  maxMs = 4500,
  signal?: AbortSignal,
): Promise<void> {
  if (signal?.aborted) return;
  if (latestBufferedMs <= highWaterMs) return;
  const deadline = Date.now() + Math.max(200, maxMs);
  while (!signal?.aborted && Date.now() < deadline) {
    if (latestBufferedMs <= targetMs || (!latestSpeakerActive && !latestTtsInFlight)) {
      return;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
}

const CRITICAL_MID_ACTION_SPEECH_RE =
  /(?:[?？]\s*$|需要你|请你|请先|请确认|扫码|登录|验证码|密码|权限|授权|失败|出错|报错|异常|没找到|找不到|打不开|无法|卡住|被拦截|要不要|哪一个|哪种|\b(?:error|failed|unable|please\s+(?:confirm|log\s*in|sign\s*in|choose)|which\s+one)\b)/i;

/**
 * Returns true if a mid-action spoken clause conveys a genuine blocker, error, or question
 * requiring user attention (as opposed to redundant play-by-play click narration).
 */
export function isCriticalMidActionSpeech(text: string): boolean {
  const clean = text.trim();
  if (!clean) return false;
  return CRITICAL_MID_ACTION_SPEECH_RE.test(clean);
}

export interface ScheduledSpeechItem {
  id: number;
  turnGen: number;
  beatId: number;
  clause: string;
  voice: string;
  instruct: string;
  /** True for intermediate action narration that can be naturally dropped when a newer beat advances. */
  droppable: boolean;
  /** Whether a warm conversational continuity cue may be blended if this clause smoothly follows a soft supersede. */
  allowContinuityBridge?: boolean;
  onDispatched?: (accepted: boolean) => void;
  onSuperseded?: () => void;
}

export interface LiveSpeechBeatSchedulerOptions {
  turnGen: number;
  /** Lookahead watermark (ms of CoreAudio buffer left) before feeding next ephemeral clause (default 1050ms). */
  ephemeralLookaheadMs?: number;
  /** Lookahead watermark (ms of CoreAudio buffer left) before feeding next must-deliver clause (default 1450ms). */
  mustDeliverLookaheadMs?: number;
  /** Minimum hold (ms) right after dispatching a clause before dispatching another, preventing 30ms poll burst races. */
  inFlightHoldMs?: number;
  /** Max characters when prosodically coalescing consecutive must-deliver clauses of the same beat/tone. */
  mustDeliverCoalesceMaxChars?: number;
  /** Enable lightweight self-managed `voiceStreamPoll` pump when running outside an active live mic session (e.g. Control Mode). */
  enableStandalonePolling?: boolean;
  /** Optional audio telemetry probe override (for deterministic unit tests). */
  telemetryProbe?: () => LocalAudioTelemetrySnapshot;
  /** Optional dispatch sink override (defaults to `Native.voiceTtsEnqueue`). */
  dispatchSink?: (
    turnGen: number,
    clause: string,
    voice: string,
    instruct: string,
  ) => Promise<boolean | void>;
}

/**
 * Universal Human-Like Beat-Aware Shallow Speech Scheduler (通用节拍浅缓冲语音调度器):
 *
 * Works identically across ALL tools & modes (typing in Notes, drawing/writing on screen via
 * `annotate_screen`, clicking, browsing, Control Mode, Live Voice, PTT):
 * - Physical Slot A (In-Flight): The single short clause currently synthesizing or playing in CoreAudio.
 *   Never hard-cut by Halo's own step transitions — always finishes landing smoothly with full cadence.
 * - Physical Slot B (Pending Queue): Un-dispatched clauses held in memory with `(beatId, droppable)`.
 *   Fed just-in-time via predictive lookahead (`!ttsInFlight && bufferedMs <= lookaheadMs`) so Qwen3-TTS's
 *   ~500ms TTFA lands seamlessly before CoreAudio drains (zero dead-air gap, zero premature GPU flooding).
 * - Natural Self-Cancellation (`supersedeOlderBeats`): When Halo advances to a new beat (new speech or
 *   new visible desktop action), Slot A finishes naturally while stale un-dispatched `droppable` clauses
 *   from older beats are silently dropped in 0ms — keeping voice & hands effortlessly aligned like a human.
 * - Must-Deliver Protection: Final replies, questions, errors, and alerts are never silently dropped, and
 *   consecutive `must_deliver` clauses with the same tone coalesce up to 68 chars for warm prosodic flow.
 */
export class LiveSpeechBeatScheduler {
  readonly turnGen: number;
  private readonly ephemeralLookaheadMs: number;
  private readonly mustDeliverLookaheadMs: number;
  private readonly inFlightHoldMs: number;
  private readonly mustDeliverCoalesceMaxChars: number;
  private readonly enableStandalonePolling: boolean;
  private readonly telemetryProbe: () => LocalAudioTelemetrySnapshot;
  private readonly dispatchSink: (
    turnGen: number,
    clause: string,
    voice: string,
    instruct: string,
  ) => Promise<boolean | void>;

  private seq = 0;
  private dispatchCount = 0;
  private activeBeatId = 0;
  private pending: ScheduledSpeechItem[] = [];
  private dispatching = false;
  private inFlightHoldUntilMs = 0;
  private sawSynthActiveSinceDispatch = false;
  private bufferedMsAtDispatch = 0;
  private hadRecentSupersede = false;
  private cancelled = false;
  private disposed = false;
  private autoDisposeWhenIdle = false;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private standalonePollTimer: ReturnType<typeof setInterval> | null = null;
  private standaloneObservedBusy = false;
  private standaloneLastAudio: LocalAudioTelemetrySnapshot = {
    speaking: false,
    ttsInFlight: false,
    bufferedMs: 0,
  };

  constructor(opts: LiveSpeechBeatSchedulerOptions) {
    this.turnGen = opts.turnGen;
    this.ephemeralLookaheadMs = Math.max(250, opts.ephemeralLookaheadMs ?? 1050);
    this.mustDeliverLookaheadMs = Math.max(this.ephemeralLookaheadMs, opts.mustDeliverLookaheadMs ?? 1450);
    this.inFlightHoldMs = Math.max(0, opts.inFlightHoldMs ?? 220);
    this.mustDeliverCoalesceMaxChars = Math.max(24, opts.mustDeliverCoalesceMaxChars ?? 68);
    this.enableStandalonePolling = Boolean(opts.enableStandalonePolling);
    this.telemetryProbe =
      opts.telemetryProbe ??
      (() =>
        this.enableStandalonePolling && !realtimeLiveActive()
          ? this.standaloneLastAudio
          : {
              speaking: latestSpeakerActive,
              ttsInFlight: latestTtsInFlight,
              bufferedMs: latestBufferedMs,
            });
    this.dispatchSink =
      opts.dispatchSink ??
      (async (turnGen, clause, voice, instruct) => {
        const res = await Native.voiceTtsEnqueue(turnGen, clause, voice, instruct);
        return res?.accepted !== false;
      });
    activeSpeechSchedulers.add(this);
  }

  hasPendingWork(): boolean {
    if (this.cancelled || this.disposed) return false;
    if (this.pending.length > 0 || this.dispatching) return true;
    // Bridge the brief IPC window right after dispatching the final clause until
    // `voiceStreamPoll` observes `ttsInFlight` / `speaking` / `bufferedMs` from Rust.
    if (!this.sawSynthActiveSinceDispatch && Date.now() < this.inFlightHoldUntilMs) {
      return true;
    }
    return false;
  }

  getPendingCount(): number {
    return this.pending.length;
  }

  getDispatchCount(): number {
    return this.dispatchCount;
  }

  hasQueuedWorkBeforeBeat(beatId: number): boolean {
    if (this.cancelled || this.disposed) return false;
    return this.pending.some((item) => item.beatId < beatId);
  }

  getActiveBeatId(): number {
    return this.activeBeatId;
  }

  enqueue(input: Omit<ScheduledSpeechItem, "id">): number {
    if (this.cancelled || this.disposed || !input.clause.trim()) return 0;
    const id = ++this.seq;
    this.activeBeatId = Math.max(this.activeBeatId, input.beatId);
    this.pending.push({
      ...input,
      id,
      clause: input.clause.trim(),
    });
    if (this.enableStandalonePolling && !realtimeLiveActive()) {
      this.ensureStandalonePollTimer();
    }
    void this.pump();
    return id;
  }

  /**
   * Natural self-cancellation on beat advance:
   * Leaves the currently playing / synthesizing short clause (Slot A) untouched so it lands smoothly,
   * while silently dropping un-dispatched `droppable` clauses from older beats (`beatId < newBeatId`).
   */
  supersedeOlderBeats(newBeatId: number, reason = "beat_advance"): {
    droppedCount: number;
    droppedClauses: string[];
  } {
    if (this.cancelled || this.disposed) {
      return { droppedCount: 0, droppedClauses: [] };
    }
    this.activeBeatId = Math.max(this.activeBeatId, newBeatId);
    const kept: ScheduledSpeechItem[] = [];
    const dropped: ScheduledSpeechItem[] = [];
    for (const item of this.pending) {
      if (item.beatId < newBeatId && item.droppable) {
        dropped.push(item);
      } else {
        kept.push(item);
      }
    }
    this.pending = kept;
    const droppedClauses: string[] = [];
    for (const item of dropped) {
      droppedClauses.push(item.clause);
      try {
        item.onSuperseded?.();
      } catch {
        // Never break scheduler state from observer callback
      }
    }
    if (dropped.length > 0) {
      this.hadRecentSupersede = true;
      logEvent({
        level: "debug",
        module: "tts",
        event: "tts.soft_supersede",
        ok: true,
        msg: `Naturally dropped ${dropped.length} stale queued clause(s) on beat ${newBeatId} (${reason})`,
        data: {
          turnGen: this.turnGen,
          newBeatId,
          reason,
          droppedCount: dropped.length,
          remainingPending: this.pending.length,
        },
      });
    }
    if (this.pending.length > 0) {
      void this.pump();
    }
    return { droppedCount: dropped.length, droppedClauses };
  }

  /**
   * Drops all un-dispatched clauses belonging to a specific beat (e.g. when a step is aborted).
   */
  dropBeat(beatId: number): number {
    if (this.pending.length === 0) return 0;
    const kept: ScheduledSpeechItem[] = [];
    let droppedCount = 0;
    for (const item of this.pending) {
      if (item.beatId === beatId) {
        droppedCount += 1;
        try {
          item.onSuperseded?.();
        } catch {
          // Ignore observer errors
        }
      } else {
        kept.push(item);
      }
    }
    this.pending = kept;
    return droppedCount;
  }

  /**
   * Upgrades all queued clauses of `beatId` to `must_deliver` (non-droppable) once we confirm
   * the step is a final wrap-up or pure Q&A reply with zero pending tool calls.
   */
  promoteBeatToMustDeliver(beatId: number): void {
    let changed = false;
    for (const item of this.pending) {
      if (item.beatId === beatId && item.droppable) {
        item.droppable = false;
        changed = true;
      }
    }
    if (changed && this.pending.length > 0) {
      void this.pump();
    }
  }

  /** Reactive telemetry push from 30ms `voiceStreamPoll` (or unit tests). */
  onAudioTelemetry(snapshot: LocalAudioTelemetrySnapshot): void {
    if (this.cancelled || this.disposed) return;
    if (snapshot.ttsInFlight || snapshot.speaking || snapshot.bufferedMs > 0) {
      this.sawSynthActiveSinceDispatch = true;
    }
    if (this.pending.length > 0) {
      void this.pump(snapshot);
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private scheduleRetry(delayMs = 35): void {
    if (this.cancelled || this.disposed || this.retryTimer || this.pending.length === 0) return;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void this.pump();
    }, Math.max(15, delayMs));
  }

  private stopStandalonePollTimer(): void {
    if (this.standalonePollTimer) {
      clearInterval(this.standalonePollTimer);
      this.standalonePollTimer = null;
    }
  }

  private ensureStandalonePollTimer(): void {
    if (this.standalonePollTimer || this.cancelled || this.disposed) return;
    this.standaloneObservedBusy = false;
    this.standalonePollTimer = setInterval(() => {
      if (this.cancelled || this.disposed || realtimeLiveActive()) {
        this.stopStandalonePollTimer();
        return;
      }
      void Native.voiceStreamPoll()
        .then((poll) => {
          if (this.cancelled || this.disposed) {
            this.stopStandalonePollTimer();
            return;
          }
          const snap: LocalAudioTelemetrySnapshot = {
            speaking: Boolean(poll?.speaking),
            ttsInFlight: Boolean(poll?.ttsInFlight),
            bufferedMs: typeof poll?.bufferedMs === "number" ? Math.max(0, poll.bufferedMs) : 0,
          };
          this.standaloneLastAudio = snap;
          if (snap.speaking || snap.ttsInFlight || snap.bufferedMs > 0) {
            this.standaloneObservedBusy = true;
          }
          this.onAudioTelemetry(snap);
          if (
            this.pending.length === 0 &&
            !this.dispatching &&
            this.standaloneObservedBusy &&
            !snap.speaking &&
            !snap.ttsInFlight &&
            snap.bufferedMs === 0
          ) {
            this.stopStandalonePollTimer();
          }
        })
        .catch(() => undefined);
    }, 45);
  }

  /**
   * Attempts to feed the next single clause (or coalesced `must_deliver` phrase) into TTS
   * whenever GPU synthesis is free and CoreAudio buffer is within the predictive lookahead window.
   */
  async pump(overrideSnap?: LocalAudioTelemetrySnapshot): Promise<void> {
    if (this.cancelled || this.disposed || this.dispatching || this.pending.length === 0) {
      return;
    }
    const snap = overrideSnap ?? this.telemetryProbe();
    if (snap.ttsInFlight) {
      this.sawSynthActiveSinceDispatch = true;
      this.scheduleRetry(35);
      return;
    }

    const now = Date.now();
    if (now < this.inFlightHoldUntilMs) {
      const synthCompletedQuickly =
        this.sawSynthActiveSinceDispatch || snap.bufferedMs > this.bufferedMsAtDispatch + 120;
      if (!synthCompletedQuickly) {
        this.scheduleRetry(Math.min(45, this.inFlightHoldUntilMs - now + 8));
        return;
      }
    }

    const head = this.pending[0];
    if (!head) return;
    const lookaheadMs = head.droppable ? this.ephemeralLookaheadMs : this.mustDeliverLookaheadMs;
    if ((snap.speaking || snap.bufferedMs > 0) && snap.bufferedMs > lookaheadMs) {
      const waitHint = Math.max(30, Math.min(120, Math.round((snap.bufferedMs - lookaheadMs) * 0.5)));
      this.scheduleRetry(waitHint);
      return;
    }

    this.clearRetryTimer();
    this.dispatching = true;
    const primary = this.pending.shift()!;
    const batchItems: ScheduledSpeechItem[] = [primary];
    let mergedClause = primary.clause;

    // For `must_deliver` replies (final summary / pure Q&A), coalesce adjacent short clauses
    // sharing identical `(turnGen, beatId, voice, instruct)` for richer multi-clause prosody.
    if (!primary.droppable) {
      while (this.pending.length > 0) {
        const nxt = this.pending[0];
        if (
          !nxt ||
          nxt.droppable ||
          nxt.turnGen !== primary.turnGen ||
          nxt.beatId !== primary.beatId ||
          nxt.voice !== primary.voice ||
          nxt.instruct !== primary.instruct
        ) {
          break;
        }
        if (mergedClause.length + nxt.clause.length > this.mustDeliverCoalesceMaxChars) {
          break;
        }
        this.pending.shift();
        batchItems.push(nxt);
        const needsSpace =
          /[A-Za-z0-9]$/.test(mergedClause) && /^[A-Za-z0-9]/.test(nxt.clause);
        mergedClause = needsSpace ? `${mergedClause} ${nxt.clause}` : `${mergedClause}${nxt.clause}`;
      }
    }

    let finalInstruct = primary.instruct;
    if (this.hadRecentSupersede) {
      if (primary.allowContinuityBridge !== false && !hasStrongMoodShift(mergedClause)) {
        finalInstruct = buildContinuityVoiceInstruct(primary.instruct);
      }
      this.hadRecentSupersede = false;
    }

    this.sawSynthActiveSinceDispatch = false;
    this.bufferedMsAtDispatch = snap.bufferedMs;

    try {
      const res = await this.dispatchSink(
        primary.turnGen,
        mergedClause,
        primary.voice,
        finalInstruct,
      );
      const accepted = res !== false && !this.cancelled && !this.disposed;
      if (accepted) {
        this.dispatchCount += 1;
        if (this.inFlightHoldMs > 0) {
          this.inFlightHoldUntilMs = Date.now() + this.inFlightHoldMs;
        }
      }
      for (const item of batchItems) {
        try {
          item.onDispatched?.(accepted);
        } catch {
          // Ignore observer errors
        }
      }
    } catch {
      for (const item of batchItems) {
        try {
          item.onDispatched?.(false);
        } catch {
          // Ignore observer errors
        }
      }
    } finally {
      this.dispatching = false;
      if (!this.cancelled && !this.disposed) {
        if (this.pending.length > 0) {
          this.scheduleRetry(this.inFlightHoldMs > 0 ? 35 : 15);
        } else if (this.autoDisposeWhenIdle) {
          this.disposeWhenIdle();
        }
      }
    }
  }

  /** Hard-cancels all pending clauses (used on real user barge-in or session stop). */
  cancelAll(): void {
    this.cancelled = true;
    this.clearRetryTimer();
    this.stopStandalonePollTimer();
    const dropped = this.pending.splice(0, this.pending.length);
    for (const item of dropped) {
      try {
        item.onSuperseded?.();
      } catch {
        // Ignore observer errors
      }
    }
    activeSpeechSchedulers.delete(this);
  }

  /** Cleanly releases the scheduler once its turn has finished draining (without interrupting audio). */
  disposeWhenIdle(): void {
    this.autoDisposeWhenIdle = true;
    if (this.pending.length === 0 && !this.dispatching) {
      this.disposed = true;
      this.clearRetryTimer();
      this.stopStandalonePollTimer();
      activeSpeechSchedulers.delete(this);
    }
  }
}

export interface LocalSpeechTimingDecision {
  timingMode: SpeechTimingMode;
  pace?: SpeechPace | null;
}

export interface LocalSpeechPipelineOptions {
  /** Shared turn generation ID across multi-step actions within one user turn (prevents step-to-step audio cutoff). */
  turnGen?: number;
  /** Zero-based step index inside the current turn. */
  stepIndex?: number;
  /** Monotonic beat ID inside a turn's `LiveSpeechBeatScheduler` (defaults to `stepIndex + 1`). */
  beatId?: number;
  /** Optional turn-level shallow speech scheduler enabling natural clause-boundary self-cancellation. */
  scheduler?: LiveSpeechBeatScheduler;
  /** Whether non-critical clauses of this step start as `droppable` while streaming (default `true` when scheduler is attached). */
  defaultDroppable?: boolean;
  contextHint?: string;
  /** Initial fallback timing mode before an async System One decision or explicit `[TIMING:...]` tag lands. */
  initialTimingMode?: SpeechTimingMode;
  /** Optional concurrent System One decision promise raced against LLM TTFT (0ms perceived overhead). */
  timingDecisionPromise?: Promise<LocalSpeechTimingDecision | null>;
  /** Max ms to wait if the first spoken clause arrives before `timingDecisionPromise` resolves (default 180ms). */
  timingWaitBudgetMs?: number;
  /** Optional turn-locked Qwen3-TTS instruct derived from System One `pace` (preserves clause coalescing). */
  turnPaceInstruct?: string | null;
  /** When true, holds premature "already done!" claims until finish(false) confirms no tool call is pending. */
  deferPrematureCompletion?: boolean;
  /** Optional explicit cap on clauses spoken during a step that emits tool calls. */
  maxToolStepClauses?: number;
  /** Live CoreAudio speaking probe used for lead-in sync. */
  isSpeakerActive?: () => boolean;
  onDisplayText?: (text: string) => void;
  onPoint?: (point: ParsedPointTag) => void;
  onSpeakingStart?: () => void;
  /** Fires right when this beat accepts its first speakable clause (useful for triggering `supersedeOlderBeats`). */
  onFirstClause?: (beatId: number, clause: string) => void;
  /** Fires whenever an un-dispatched clause of this beat is naturally dropped by a newer beat. */
  onClauseSuperseded?: (info: {
    beatId: number;
    droppedClause: string;
    dispatchedText: string;
  }) => void;
  /** Optional custom sink for deterministic unit testing; return `false` when audio was dropped/arbitrated away. */
  enqueueSink?: (turnGen: number, clause: string, voice: string, instruct: string) => Promise<boolean | void>;
}

/** Visual drawing tools (`annotate_screen`, `mouse_sketch`) whose accompanying narration can flow while sketching. */
export const VISUAL_COMPANION_TOOL_NAMES = new Set([
  "annotate_screen",
  "mouse_sketch",
]);

/**
 * Full-Duplex Action-Synced Speech Pipeline (四态时序同步管线 · 先说后做 / 先画先展后说 / 边说边做 / 先做后说):
 * - Shares one monotonic `turnGen` across multi-step desktop actions so clauses never cut each other off.
 * - Supports four explicit timing modes:
 *   1) `speak_first`: streams narration immediately and signals caller to wait for speech idle before mutating GUI/apps.
 *   2) `visual_first`: holds narration while drawing screen annotations or rendering Halo Board cards/strokes,
 *      then releases held clauses naturally right AFTER the visual finishes (zero premature voice jump-ahead!).
 *   3) `concurrent`: streams narration fluidly alongside real mouse/keyboard actions with anti-drift pacing.
 *   4) `act_first`: optimistically buffers pre-action narration until `toolCalls` arrive (silently dropping filler)
 *      or `finish(false)` confirms a pure Q&A reply (releasing all buffered clauses in exact order).
 * - Holds premature completion claims ("已经打开了 / 搞定了") until `finish(hasToolCalls=false)` confirms
 *   the action has actually completed, preventing "mouth ahead of mouse".
 */
export class LocalSpeechPipeline {
  readonly turnGen: number;
  readonly beatId: number;
  private readonly stepIndex: number;
  private readonly scheduler?: LiveSpeechBeatScheduler;
  private readonly defaultDroppable: boolean;
  private readonly deferPrematureCompletion: boolean;
  private readonly maxToolStepClauses?: number;
  private readonly isSpeakerActiveProbe?: () => boolean;
  private readonly timingWaitBudgetMs: number;
  private readonly enqueueSink: (
    turnGen: number,
    clause: string,
    voice: string,
    instruct: string,
  ) => Promise<boolean | void>;
  private cancelled = false;
  private interrupted = false;
  private toolCallStarted = false;
  private sawVisualToolCall = false;
  private sawNonVisualToolCall = false;
  private flushingFinal = false;
  private timingMode: SpeechTimingMode;
  private explicitLlmTimingMode: SpeechTimingMode | null = null;
  private turnPaceInstruct: string | null;
  private lockedBeatInstruct: string | null = null;
  private awaitingTimingDecision = false;
  private decisionWaitTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingPreDecisionClauses: Array<{ clause: string; toneInstruct: string | null }> = [];
  private emittedClauseCount = 0;
  private firedFirstClause = false;
  private spokenClauses: string[] = [];
  private dispatchedClauses: string[] = [];
  private supersededClauses: string[] = [];
  private heldClauses: Array<{ clause: string; toneInstruct: string | null }> = [];
  private visualHeldClauses: Array<{ clause: string; toneInstruct: string | null }> = [];
  private chunker: StreamingSpeechChunker;
  private contextHint: string;
  private enqueueChain: Promise<void> = Promise.resolve();
  private onSpeakingStart?: () => void;
  private onDisplayText?: (text: string) => void;
  private onFirstClause?: (beatId: number, clause: string) => void;
  private onClauseSuperseded?: (info: {
    beatId: number;
    droppedClause: string;
    dispatchedText: string;
  }) => void;

  constructor(opts: LocalSpeechPipelineOptions) {
    this.turnGen = opts.turnGen ?? opts.scheduler?.turnGen ?? nextLocalTurnGen();
    this.stepIndex = opts.stepIndex ?? 0;
    this.beatId = opts.beatId ?? this.stepIndex + 1;
    this.scheduler = opts.scheduler;
    this.defaultDroppable = opts.defaultDroppable ?? Boolean(opts.scheduler);
    this.deferPrematureCompletion = opts.deferPrematureCompletion ?? false;
    this.maxToolStepClauses = opts.maxToolStepClauses;
    this.isSpeakerActiveProbe = opts.isSpeakerActive;
    this.timingMode = opts.initialTimingMode ?? "concurrent";
    this.timingWaitBudgetMs = Math.max(0, Math.min(800, opts.timingWaitBudgetMs ?? 180));
    this.turnPaceInstruct = opts.turnPaceInstruct?.trim() || null;
    this.enqueueSink =
      opts.enqueueSink ??
      (async (turnGen, clause, voice, instruct) => {
        const res = await Native.voiceTtsEnqueue(turnGen, clause, voice, instruct);
        return res?.accepted !== false;
      });
    this.contextHint = opts.contextHint ?? "";
    this.onSpeakingStart = opts.onSpeakingStart;
    this.onDisplayText = opts.onDisplayText;
    this.onFirstClause = opts.onFirstClause;
    this.onClauseSuperseded = opts.onClauseSuperseded;

    if (opts.timingDecisionPromise) {
      this.awaitingTimingDecision = true;
      opts.timingDecisionPromise
        .then((decision) => {
          if (this.cancelled) return;
          if (decision) {
            this.applyTimingDecision(decision.timingMode, decision.pace);
          }
          this.settlePendingDecisionWait();
        })
        .catch(() => {
          if (this.cancelled) return;
          this.settlePendingDecisionWait();
        });
    }

    this.chunker = new StreamingSpeechChunker({
      onPoint: opts.onPoint,
      onTimingTag: (mode) => {
        if (this.cancelled) return;
        this.explicitLlmTimingMode = mode;
        // Explicit LLM `[TIMING:...]` tag resolves timing immediately without waiting for System One
        if (this.awaitingTimingDecision) {
          this.settlePendingDecisionWait();
        }
      },
      onClause: (clause, toneInstruct) => {
        if (this.cancelled) return;
        this.handleChunkerClause(clause, toneInstruct, this.flushingFinal);
      },
    });
  }

  private applyTimingDecision(mode: SpeechTimingMode, pace?: SpeechPace | null): void {
    this.timingMode = mode;
    if (!this.turnPaceInstruct && pace) {
      this.turnPaceInstruct = resolvePaceVoiceInstruct(pace);
    }
  }

  private clearDecisionWaitTimer(): void {
    if (this.decisionWaitTimer) {
      clearTimeout(this.decisionWaitTimer);
      this.decisionWaitTimer = null;
    }
  }

  private settlePendingDecisionWait(): void {
    this.clearDecisionWaitTimer();
    if (!this.awaitingTimingDecision) return;
    this.awaitingTimingDecision = false;
    if (this.cancelled || this.pendingPreDecisionClauses.length === 0) {
      this.pendingPreDecisionClauses = [];
      return;
    }
    const queued = this.pendingPreDecisionClauses.splice(0, this.pendingPreDecisionClauses.length);
    for (const item of queued) {
      this.handleResolvedClause(item.clause, item.toneInstruct, this.flushingFinal);
    }
  }

  getEffectiveTimingMode(): SpeechTimingMode {
    return this.explicitLlmTimingMode ?? this.timingMode;
  }

  getTurnPaceInstruct(): string | null {
    return this.turnPaceInstruct;
  }

  hasEnqueuedSpeech(): boolean {
    return this.emittedClauseCount > 0;
  }

  hasHeldVisualSpeech(): boolean {
    return this.visualHeldClauses.length > 0;
  }

  sawVisualCompanionTool(): boolean {
    return this.sawVisualToolCall;
  }

  /**
   * Releases narration clauses held during `visual_first` (or visual tool co-occurrence) right
   * AFTER the real cursor finished drawing `annotate_screen` or Halo Board finished rendering/drawing.
   */
  async releaseHeldVisualSpeech(): Promise<boolean> {
    if (this.cancelled || this.visualHeldClauses.length === 0) return false;
    const pending = this.visualHeldClauses.splice(0, this.visualHeldClauses.length);
    const beforeCount = this.emittedClauseCount;
    for (const item of pending) {
      if (this.cancelled) break;
      this.enqueueNow(item.clause, item.toneInstruct);
    }
    await this.enqueueChain;
    return this.emittedClauseCount > beforeCount;
  }

  getSpokenText(): string {
    return this.spokenClauses.join("").trim();
  }

  /** Text actually dispatched to TTS (excludes clauses naturally dropped via soft supersede). */
  getDispatchedText(): string {
    return this.dispatchedClauses.join("").trim();
  }

  getSupersededClauses(): string[] {
    return [...this.supersededClauses];
  }

  wasPartiallySuperseded(): boolean {
    return this.supersededClauses.length > 0;
  }

  getEnqueuedClauses(): string[] {
    return [...this.spokenClauses];
  }

  wasInterrupted(): boolean {
    return this.interrupted;
  }

  /**
   * Waits briefly for CoreAudio speech playback to begin after enqueueing a lead-in clause,
   * keeping spoken narration tightly synchronized ahead of GUI cursor actions without ever
   * blocking longer than `maxWaitMs`.
   */
  async waitForAudioStart(maxWaitMs = 520, signal?: AbortSignal): Promise<boolean> {
    if (this.cancelled || this.emittedClauseCount === 0) return false;
    await this.enqueueChain;
    if (this.cancelled || signal?.aborted) return false;
    const probe = this.isSpeakerActiveProbe ?? isLocalSpeakerActive;
    if (probe()) return true;
    const deadline = Date.now() + Math.max(40, maxWaitMs);
    while (!this.cancelled && !signal?.aborted && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 24));
      if (probe()) return true;
    }
    return probe();
  }

  private enqueueNow(clause: string, toneInstruct: string | null): void {
    const cleanClause = clause.trim();
    if (this.cancelled || !cleanClause) return;
    // Strictly honor the master "自动播报语音" switch across all live & side-channel pipelines.
    if (!settings().autoSpeakOutcome) return;
    if (!this.firedFirstClause) {
      this.firedFirstClause = true;
      try {
        this.onFirstClause?.(this.beatId, cleanClause);
      } catch {
        // Ignore observer errors
      }
    }
    this.emittedClauseCount += 1;
    this.spokenClauses.push(cleanClause);
    const voice = settings().localTtsVoice || "Vivian";
    // Maintain cohesive prosody within a beat (locking inferred base tone unless an explicit
    // `[TONE:...]` or strong emotional turn occurs), preserving smooth natural vocal continuity.
    const toneResolved = resolveBeatClauseInstruct({
      clause: cleanClause,
      explicitToneInstruct: toneInstruct,
      turnPaceInstruct: this.turnPaceInstruct,
      lockedBeatInstruct: this.lockedBeatInstruct,
      contextHint: this.contextHint,
      voiceId: voice,
    });
    this.lockedBeatInstruct = toneResolved.nextLockedBeatInstruct;
    const instruct = toneResolved.instruct;

    if (this.scheduler) {
      const droppable = this.defaultDroppable && !isCriticalMidActionSpeech(cleanClause);
      this.scheduler.enqueue({
        turnGen: this.turnGen,
        beatId: this.beatId,
        clause: cleanClause,
        voice,
        instruct,
        droppable,
        allowContinuityBridge: !toneInstruct?.trim(),
        onDispatched: (accepted) => {
          if (this.cancelled) return;
          if (!accepted) {
            logEvent({
              level: "debug",
              module: "tts",
              event: "tts.dropped",
              ok: true,
              msg: `TTS clause skipped/dropped (turnGen=${this.turnGen}, beat=${this.beatId}, ${cleanClause.length} chars)`,
              data: { turnGen: this.turnGen, stepIndex: this.stepIndex, beatId: this.beatId, chars: cleanClause.length },
            });
            return;
          }
          this.dispatchedClauses.push(cleanClause);
          logEvent({
            level: "debug",
            module: "tts",
            event: "tts.enqueue",
            ok: true,
            msg: `TTS dispatched (${voice}, ${cleanClause.length} chars, turnGen=${this.turnGen}, beat=${this.beatId})`,
            data: {
              turnGen: this.turnGen,
              stepIndex: this.stepIndex,
              beatId: this.beatId,
              voice,
              chars: cleanClause.length,
              droppable,
              timingMode: this.getEffectiveTimingMode(),
            },
          });
          this.onSpeakingStart?.();
        },
        onSuperseded: () => {
          this.supersededClauses.push(cleanClause);
          try {
            this.onClauseSuperseded?.({
              beatId: this.beatId,
              droppedClause: cleanClause,
              dispatchedText: this.getDispatchedText(),
            });
          } catch {
            // Ignore observer errors
          }
        },
      });
      return;
    }

    this.enqueueChain = this.enqueueChain
      .then(async () => {
        if (this.cancelled) return;
        const t0 = Date.now();
        try {
          const accepted = await this.enqueueSink(this.turnGen, cleanClause, voice, instruct);
          if (this.cancelled) return;
          if (accepted === false) {
            logEvent({
              level: "debug",
              module: "tts",
              event: "tts.dropped",
              ok: true,
              durationMs: Date.now() - t0,
              msg: `TTS clause skipped/dropped (turnGen=${this.turnGen}, ${cleanClause.length} chars)`,
              data: { turnGen: this.turnGen, stepIndex: this.stepIndex, chars: cleanClause.length },
            });
            return;
          }
          this.dispatchedClauses.push(cleanClause);
          logEvent({
            level: "debug",
            module: "tts",
            event: "tts.enqueue",
            ok: true,
            durationMs: Date.now() - t0,
            msg: `TTS enqueued (${voice}, ${cleanClause.length} chars, turnGen=${this.turnGen})`,
            data: {
              turnGen: this.turnGen,
              stepIndex: this.stepIndex,
              voice,
              chars: cleanClause.length,
              timingMode: this.getEffectiveTimingMode(),
            },
          });
          this.onSpeakingStart?.();
        } catch (err) {
          logEvent({
            level: "warn",
            module: "tts",
            event: "tts.enqueue_error",
            ok: false,
            durationMs: Date.now() - t0,
            msg: `TTS enqueue failed (turnGen=${this.turnGen})`,
            data: { turnGen: this.turnGen, stepIndex: this.stepIndex, voice, chars: cleanClause.length },
            error: err,
          });
        }
      })
      .catch(() => undefined);
  }

  private handleChunkerClause(
    clause: string,
    toneInstruct: string | null,
    isFinalFlush: boolean,
  ): void {
    if (this.cancelled || !clause.trim()) return;

    if (this.awaitingTimingDecision && !isFinalFlush) {
      this.pendingPreDecisionClauses.push({ clause, toneInstruct });
      if (!this.decisionWaitTimer) {
        if (this.timingWaitBudgetMs <= 0) {
          this.settlePendingDecisionWait();
        } else {
          this.decisionWaitTimer = setTimeout(() => {
            this.decisionWaitTimer = null;
            this.settlePendingDecisionWait();
          }, this.timingWaitBudgetMs);
        }
      }
      return;
    }

    this.handleResolvedClause(clause, toneInstruct, isFinalFlush);
  }

  private handleResolvedClause(
    clause: string,
    toneInstruct: string | null,
    isFinalFlush: boolean,
  ): void {
    if (this.cancelled || !clause.trim()) return;
    const effectiveMode = this.getEffectiveTimingMode();

    // `visual_first`: hold narration while streaming until visual drawing/board rendering finishes
    // (or release immediately on finish(false) if this turns out to be pure Q&A without visual tools).
    if (effectiveMode === "visual_first") {
      if (!isFinalFlush || (this.toolCallStarted && this.sawVisualToolCall)) {
        this.visualHeldClauses.push({ clause, toneInstruct });
        return;
      }
    }

    // Dynamic visual-sync guard: if a visual tool (`annotate_screen`)
    // already started before any clause was spoken, hold this beat's narration until drawing finishes!
    if (this.toolCallStarted && this.sawVisualToolCall && this.emittedClauseCount === 0) {
      this.visualHeldClauses.push({ clause, toneInstruct });
      return;
    }

    // `act_first` optimistic holding: buffer narration while waiting to see if this step calls tools.
    // If tools run, drop pre-action filler silently; if no tools run (pure Q&A), release cleanly on finish(false).
    if (effectiveMode === "act_first") {
      if (this.toolCallStarted) {
        return;
      }
      if (!isFinalFlush) {
        this.heldClauses.push({ clause, toneInstruct });
        return;
      }
    }

    // Lightweight premature-completion guard:
    // Allow natural full-duplex narration/chat WHILE operating the real mouse & keyboard freely,
    // and only hold/skip explicit "already done!" completion claims when tool calls are pending.
    if (this.deferPrematureCompletion && isPrematureCompletionClaim(clause)) {
      if (this.toolCallStarted) {
        return;
      }
      if (!isFinalFlush) {
        this.heldClauses.push({ clause, toneInstruct });
        return;
      }
    }

    // Generous safety cap so natural multi-clause talk-while-acting narration flows freely
    // without silently truncating mid-sentence or dropping the final flushed tail.
    if (this.toolCallStarted && (!isFinalFlush || this.maxToolStepClauses !== undefined)) {
      const maxClauses = this.maxToolStepClauses !== undefined ? this.maxToolStepClauses : 24;
      if (this.emittedClauseCount >= maxClauses) {
        return;
      }
    }

    this.enqueueNow(clause, toneInstruct);
  }

  /** Called immediately when the LLM SSE stream starts emitting a tool call. */
  markToolCallStarted(toolName?: string): void {
    const cleanName = typeof toolName === "string" ? toolName.trim() : "";
    if (cleanName) {
      if (VISUAL_COMPANION_TOOL_NAMES.has(cleanName)) {
        this.sawVisualToolCall = true;
      } else {
        this.sawNonVisualToolCall = true;
      }
    }
    const firstStart = !this.toolCallStarted;
    this.toolCallStarted = true;
    // Settle any pending pre-decision clauses now that tool execution is confirmed
    this.settlePendingDecisionWait();
    if (this.sawVisualToolCall && !this.sawNonVisualToolCall && this.heldClauses.length > 0) {
      // Preserve narration buffered before a visual tool call so it speaks cleanly right after drawing!
      this.visualHeldClauses.push(...this.heldClauses.splice(0, this.heldClauses.length));
    } else if (firstStart || this.sawNonVisualToolCall) {
      // Discard held `act_first` pre-action filler and premature completion claims;
      // normal `concurrent` / `speak_first` narration already enqueued continues smoothly.
      this.heldClauses = [];
    }
  }

  pushDelta(delta: string): string {
    if (this.cancelled) return this.chunker.displayText();
    const display = this.chunker.push(delta);
    if (display) {
      this.onDisplayText?.(display);
    }
    return display;
  }

  async finish(hasToolCalls = false, toolNames?: readonly string[]): Promise<string> {
    if (this.cancelled) return this.chunker.displayText();
    if (Array.isArray(toolNames)) {
      for (const tn of toolNames) {
        if (VISUAL_COMPANION_TOOL_NAMES.has(tn)) {
          this.sawVisualToolCall = true;
        } else if (tn) {
          this.sawNonVisualToolCall = true;
        }
      }
    }
    this.settlePendingDecisionWait();
    if (hasToolCalls) {
      this.markToolCallStarted();
    } else {
      if (this.heldClauses.length > 0) {
        const pending = this.heldClauses.splice(0, this.heldClauses.length);
        for (const item of pending) {
          this.enqueueNow(item.clause, item.toneInstruct);
        }
      }
      if (this.visualHeldClauses.length > 0) {
        const visualPending = this.visualHeldClauses.splice(0, this.visualHeldClauses.length);
        for (const item of visualPending) {
          this.enqueueNow(item.clause, item.toneInstruct);
        }
      }
    }
    this.flushingFinal = true;
    const display = this.chunker.flush();
    this.flushingFinal = false;
    if (!hasToolCalls) {
      if (this.heldClauses.length > 0) {
        const trailingPending = this.heldClauses.splice(0, this.heldClauses.length);
        for (const item of trailingPending) {
          this.enqueueNow(item.clause, item.toneInstruct);
        }
      }
      if (this.visualHeldClauses.length > 0) {
        const trailingVisual = this.visualHeldClauses.splice(0, this.visualHeldClauses.length);
        for (const item of trailingVisual) {
          this.enqueueNow(item.clause, item.toneInstruct);
        }
      }
      // Confirmed final reply / pure Q&A: protect all remaining clauses of this beat as must-deliver
      // and unlock prosodic coalescing so the wrap-up flows with natural warmth.
      this.scheduler?.promoteBeatToMustDeliver(this.beatId);
    } else if (!this.sawVisualToolCall && this.visualHeldClauses.length > 0) {
      // `visual_first` turn called a prep/search/read tool first (no visual tool in THIS step):
      // speak its non-premature transition cleanly instead of going awkwardly silent!
      const prepPending = this.visualHeldClauses.splice(0, this.visualHeldClauses.length);
      for (const item of prepPending) {
        if (this.deferPrematureCompletion && isPrematureCompletionClaim(item.clause)) continue;
        this.enqueueNow(item.clause, item.toneInstruct);
      }
    }
    if (display) {
      this.onDisplayText?.(display);
    }
    await this.enqueueChain;
    return display;
  }

  /**
   * Immediately speaks tool-supplied narration (e.g. `annotate_screen.spoken_text` or
   * `board_annotate.spoken_text`) on this step's shared `turnGen`, avoiding duplicate playback
   * if the assistant already spoke the same text during this step.
   */
  async speakImmediate(rawText: string): Promise<boolean> {
    if (this.cancelled || !settings().autoSpeakOutcome) return false;
    const cleaned = rawText.trim();
    if (!cleaned) return false;
    const alreadySpoken = this.getSpokenText();
    if (alreadySpoken && alreadySpoken.includes(cleaned)) {
      return false;
    }
    const beforeCount = this.emittedClauseCount;
    const directChunker = new StreamingSpeechChunker({
      onClause: (clause, toneInstruct) => {
        if (this.cancelled) return;
        this.enqueueNow(clause, toneInstruct);
      },
    });
    directChunker.push(cleaned);
    directChunker.flush();
    await this.enqueueChain;
    return this.emittedClauseCount > beforeCount;
  }

  cancel(opts?: { stopAudio?: boolean }): void {
    this.cancelled = true;
    this.interrupted = true;
    this.clearDecisionWaitTimer();
    this.pendingPreDecisionClauses = [];
    this.heldClauses = [];
    this.visualHeldClauses = [];
    if (this.scheduler) {
      this.scheduler.dropBeat(this.beatId);
    }
    if (opts?.stopAudio !== false) {
      void Native.voiceStopSpeak().catch(() => undefined);
    }
  }
}

export interface LocalLiveCallbacks {
  onUserUtterance: (text: string) => void;
  onUserSpeechStart?: () => void;
  onBargeIn?: (reason?: "speech_barge_in" | "user_speech_start" | "ptt_press") => void;
  onPttIdleWithoutTurn?: (reason: "short_audio" | "cancelled" | "noise_or_empty" | "asr_error") => void;
  onSystemNote?: (title: string, detail?: string, ok?: boolean) => void;
  onAbnormalDisconnect?: (reason: string, detail?: string) => void;
  onSessionStopped?: () => void;
}

interface LocalLiveSessionState {
  id: number;
  mode: LocalRealtimeMode;
  pttReturnToLive: boolean;
  stopped: boolean;
  callbacks: LocalLiveCallbacks;
  pttHolding: boolean;
  pttChunks: Uint8Array[];
  transcribing: boolean;
  userSpeaking: boolean;
  hasPendingAsr: boolean;
  clearPendingIncomplete: () => void;
  onMuteChanged: (muted: boolean) => void;
  beginPttPress: () => void;
  commitPttRelease: () => Promise<void>;
  cancelPttTurn: () => void;
}

export type LiveCursorPhase =
  | "connecting"
  | "listening"
  | "paused"
  | "hearing"
  | "transcribing"
  | "thinking"
  | "speaking"
  | "muted"
  | "ptt_hold"
  | "ptt_standby";

export function resetLiveCursorStateCache(): void {
  invalidateCursorSyncCache();
}

export function isRealtimeActivelyBusy(): boolean {
  if (realtimeLiveConnecting()) return true;
  if (!realtimeLiveActive()) return false;
  if (realtimeSessionMode() === "live") return true;
  return (
    realtimePttHolding() ||
    latestSpeakerActive ||
    Boolean(activeSession?.transcribing)
  );
}

/**
 * Returns true while the user is actively speaking (VAD gate open), holding PTT, or an ASR
 * transcription chunk is still in flight — used by the pre-action commit gate to avoid firing
 * a GUI click during the exact millisecond the user says "stop" or corrects the target.
 */
export function isUserCurrentlySpeakingOrTranscribing(): boolean {
  const cur = activeSession;
  if (!cur || cur.stopped) return false;
  return cur.userSpeaking || cur.pttHolding || cur.transcribing || cur.hasPendingAsr;
}

/**
 * Returns true ONLY when an ASR transcription chunk is actively in flight or queued (i.e. the
 * user just finished saying something that could be "stop!" / a target correction), without
 * blocking desktop actions while the user is casually chatting mid-sentence.
 */
export function isAsrTranscribingOrQueued(): boolean {
  const cur = activeSession;
  if (!cur || cur.stopped) return false;
  return cur.transcribing || cur.hasPendingAsr;
}

export function isLocalUserSpeaking(): boolean {
  const cur = activeSession;
  if (!cur || cur.stopped) return false;
  return cur.userSpeaking || cur.pttHolding;
}

registerLiveCursorOwnerCheck(() => isRealtimeActivelyBusy());

export interface LiveCursorPayload {
  cmd: "mode" | "hide";
  mode?: "live" | "waveform" | "spinner";
  follow?: boolean;
  forceFollow?: boolean;
  level?: number;
  label?: string;
  badge?: string;
}

/**
 * Pure builder for full-duplex virtual cursor visual commands.
 * Guarantees that whenever the mouse is NOT actively operating desktop UI (listening, hearing,
 * transcribing, speaking, muted, or non-spatial thinking), `follow: true` + `forceFollow: true`
 * are set so NO simulated pointer appears—only the clean minimalist status copy right beside the
 * user's real mouse, using animated three-dot ellipsis (`…`) as the sole in-progress indicator.
 */
export function buildLiveCursorPayload(
  phase: LiveCursorPhase,
  opts?: { label?: string; level?: number; keepDetached?: boolean; badge?: string },
): LiveCursorPayload {
  const label =
    opts?.label ??
    (phase === "connecting"
      ? "准备本地语音…"
      : phase === "listening"
        ? "实时聆听中…"
        : phase === "paused"
          ? realtimeLivePausedInfo()?.cursorLabel || "已暂停 · 说「继续」恢复"
          : phase === "hearing"
          ? "正在听你说…"
          : phase === "transcribing"
            ? "听写识别中…"
            : phase === "thinking"
              ? "思考中…"
              : phase === "speaking"
                ? "正在说话…"
                : phase === "muted"
                  ? "通话已静音"
                  : phase === "ptt_hold"
                    ? "按住聆听中…"
                    : "");

  if (phase === "ptt_standby") {
    return { cmd: "hide" };
  }

  const badge = opts?.badge;

  return {
    cmd: "mode",
    mode: "live",
    follow: true,
    forceFollow: true,
    label,
    ...(badge !== undefined ? { badge } : {}),
  };
}

/**
 * Synchronizes the unified single-line virtual cursor coordinator with the current
 * full-duplex realtime voice phase. Active background/concurrent tasks automatically
 * compose into a single line with a compact `+N` badge instead of clobbering each other.
 */
export function syncLiveCursorState(
  phase: LiveCursorPhase,
  opts?: { label?: string; level?: number; force?: boolean; keepDetached?: boolean },
): void {
  if (phase === "ptt_standby") {
    clearCursorActivity("live_voice", { force: opts?.force });
    return;
  }
  const payload = buildLiveCursorPayload(phase, opts);
  const isPassive = phase === "listening" || phase === "muted" || phase === "paused";
  setCursorActivity(
    {
      id: "live_voice",
      label: payload.label ?? "",
      mode: payload.mode ?? "live",
      priority: isPassive ? CURSOR_PRIORITY.PASSIVE_LIVE : CURSOR_PRIORITY.FOREGROUND_VOICE,
      keepDetached: Boolean(opts?.keepDetached),
      level: payload.level,
      isWork: !isPassive,
    },
    { force: opts?.force },
  );
}

let sessionSeq = 0;
let activeSession: LocalLiveSessionState | null = null;
let pendingPttCommitAfterConnect = false;
let pendingPttCancelDuringConnect = false;

export function interruptLocalSpeech(): void {
  latestSpeakerActive = false;
  latestTtsInFlight = false;
  latestBufferedMs = 0;
  cancelAllActiveSpeechSchedulers();
  void Native.voiceStopSpeak().catch(() => undefined);
}

export function toggleLocalLiveMute(): boolean {
  const next = !realtimeLiveMuted();
  realtimeLiveMuted.set(next);
  void Native.voiceStreamSetMuted(next).catch(() => undefined);
  if (realtimeLiveActive() && activeSession && !activeSession.stopped) {
    activeSession.onMuteChanged(next);
  }
  return next;
}

export function beginLocalPttPress(): void {
  if (activeSession && !activeSession.stopped) {
    activeSession.beginPttPress();
    return;
  }
  if (realtimeLiveConnecting()) {
    pendingPttCancelDuringConnect = false;
    pendingPttCommitAfterConnect = false;
    realtimePttHolding.set(true);
  }
}

export async function commitLocalPttRelease(): Promise<void> {
  if (activeSession && !activeSession.stopped) {
    await activeSession.commitPttRelease();
    return;
  }
  if (realtimeLiveConnecting()) {
    pendingPttCommitAfterConnect = true;
    realtimePttHolding.set(false);
  }
}

export function cancelLocalPttTurn(): void {
  if (activeSession && !activeSession.stopped) {
    activeSession.cancelPttTurn();
    return;
  }
  if (realtimeLiveConnecting()) {
    pendingPttCancelDuringConnect = true;
    pendingPttCommitAfterConnect = false;
    realtimePttHolding.set(false);
  }
}

let stopLocalLiveInFlight: Promise<void> | null = null;

export async function stopLocalLiveSession(): Promise<void> {
  pendingPttCommitAfterConnect = false;
  pendingPttCancelDuringConnect = false;
  const cur = activeSession;
  activeSession = null;

  // Tear down live session state and ALL session-owned cursor slots atomically inside a single
  // cursor batch — clearing `live_voice` BEFORE `onSessionStopped` runs — so closing mid-tool
  // (e.g. Halo calling `end_voice_session`) emits ONE clean `hide` instead of flashing a stale
  // `mode` IPC right before `hide`.
  batchCursorUpdates(
    () => {
      realtimeLiveConnecting.set(false);
      realtimeLiveActive.set(false);
      realtimeSessionMode.set("idle");
      realtimePttHolding.set(false);
      realtimePttStandby.set(false);
      realtimeLiveMuted.set(false);
      realtimeLivePausedInfo.set(null);
      realtimeLiveStatus.set("未连接");
      latestSpeakerActive = false;
      latestTtsInFlight = false;
      latestBufferedMs = 0;
      cancelAllActiveSpeechSchedulers();
      clearCursorActivity("live_voice", { force: true });
      if (cur) {
        cur.stopped = true;
        cur.clearPendingIncomplete();
        cur.callbacks.onSessionStopped?.();
      }
      resetLiveCursorStateCache();
    },
    { force: true },
  );

  if (stopLocalLiveInFlight) {
    await stopLocalLiveInFlight;
    return;
  }

  const teardown = (async () => {
    await Native.voiceStopSpeak().catch(() => undefined);
    await Native.voiceStreamStop().catch(() => undefined);
    await Native.stopCaptureStream().catch(() => undefined);
  })();
  stopLocalLiveInFlight = teardown;
  try {
    await teardown;
  } finally {
    if (stopLocalLiveInFlight === teardown) {
      stopLocalLiveInFlight = null;
    }
  }
}

export async function startLocalLiveSession(params: {
  interactionMode: LocalRealtimeMode;
  callbacks: LocalLiveCallbacks;
  isAssistantBusy: () => boolean;
  isExecutingTools?: () => boolean;
}): Promise<boolean> {
  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    await stopLocalLiveSession();
  }

  realtimeLiveConnecting.set(true);
  realtimeSessionMode.set(params.interactionMode);
  realtimePttStandby.set(params.interactionMode === "ptt");
  realtimePttHolding.set(params.interactionMode === "ptt");
  realtimeLiveStatus.set("准备本地语音…");
  syncLiveCursorState("connecting", { force: true });
  latestSpeakerActive = false;
  latestTtsInFlight = false;
  latestBufferedMs = 0;
  pendingPttCommitAfterConnect = false;
  pendingPttCancelDuringConnect = false;

  if (!isLocalVoiceReady()) {
    await refreshVoiceStatus();
  }
  if (!isLocalVoiceReady()) {
    realtimeLiveConnecting.set(false);
    realtimeSessionMode.set("idle");
    realtimePttHolding.set(false);
    realtimePttStandby.set(false);
    realtimeLiveStatus.set("未下载语音包");
    clearCursorActivity("live_voice", { force: true });
    params.callbacks.onSystemNote?.(
      "请先下载离线语音包",
      "前往「软件设置 → 语音」下载「语音识别」和「语音播报」即可开启实时语音。",
      false,
    );
    return false;
  }

  const sessionId = ++sessionSeq;
  // 300ms pre-roll ring @ 16kHz PCM16 (9600 bytes)
  const preRoll: Uint8Array[] = [];
  let preRollBytes = 0;
  const MAX_PREROLL_BYTES = 9600;
  // Progressive live utterance cap: 18 seconds @ 16kHz PCM16 (576,000 bytes) so marathon
  // monologues begin transcribing earlier instead of stalling 8-9s after stopping.
  const MAX_LIVE_UTTERANCE_BYTES = 576_000;
  let liveSpeechChunks: Uint8Array[] = [];
  let liveSpeechBytes = 0;
  let prevGateOpen = false;
  let prevSpeaking = false;

  const asrQueue: Uint8Array[] = [];
  let drainingAsrQueue = false;
  let pendingIncompleteText = "";
  let pendingIncompleteTimer: ReturnType<typeof setTimeout> | null = null;

  const clearPendingIncomplete = () => {
    pendingIncompleteText = "";
    if (pendingIncompleteTimer) {
      clearTimeout(pendingIncompleteTimer);
      pendingIncompleteTimer = null;
    }
  };

  const flushPendingIncomplete = () => {
    if (pendingIncompleteTimer) {
      clearTimeout(pendingIncompleteTimer);
      pendingIncompleteTimer = null;
    }
    const text = pendingIncompleteText.trim();
    pendingIncompleteText = "";
    if (!text || state.stopped || activeSession?.id !== sessionId) return;
    state.callbacks.onUserUtterance(text);
  };

  const restoreIdleStatusAndCursor = () => {
    const toolsRunning = Boolean(params.isExecutingTools?.());
    if (realtimeLiveMuted()) {
      realtimeLiveStatus.set("已静音");
      if (!toolsRunning) syncLiveCursorState("muted");
      return;
    }
    if (latestSpeakerActive) {
      realtimeLiveStatus.set("说话中…");
      if (!toolsRunning) syncLiveCursorState("speaking");
      return;
    }
    if (params.isAssistantBusy()) {
      if (!toolsRunning) syncLiveCursorState("thinking");
      return;
    }
    if (state.mode === "ptt" && !state.pttHolding) {
      realtimeLiveStatus.set("松手待命");
      if (!toolsRunning) syncLiveCursorState("ptt_standby");
    } else {
      const paused = realtimeLivePausedInfo();
      if (paused) {
        realtimeLiveStatus.set(paused.statusLabel);
        if (!toolsRunning) syncLiveCursorState("paused", { label: paused.cursorLabel });
      } else {
        realtimeLiveStatus.set("聆听中…");
        if (!toolsRunning) syncLiveCursorState("listening");
      }
    }
  };

  const state: LocalLiveSessionState = {
    id: sessionId,
    mode: params.interactionMode,
    pttReturnToLive: false,
    stopped: false,
    callbacks: params.callbacks,
    pttHolding: params.interactionMode === "ptt",
    pttChunks: [],
    transcribing: false,
    userSpeaking: false,
    hasPendingAsr: false,
    clearPendingIncomplete,
    onMuteChanged: (muted) => {
      if (muted) {
        // Clear partial capture buffers so unmuting never stitches pre-mute audio onto new speech
        liveSpeechChunks = [];
        liveSpeechBytes = 0;
        preRoll.length = 0;
        preRollBytes = 0;
        prevGateOpen = false;
        state.userSpeaking = false;
        clearPendingIncomplete();
        realtimeLiveStatus.set("已静音");
        if (!params.isExecutingTools?.()) {
          syncLiveCursorState("muted");
        }
      } else {
        const paused = realtimeLivePausedInfo();
        if (paused) {
          realtimeLiveStatus.set(paused.statusLabel);
          if (!params.isExecutingTools?.()) {
            syncLiveCursorState("paused", { label: paused.cursorLabel });
          }
        } else {
          realtimeLiveStatus.set("聆听中…");
          if (!params.isExecutingTools?.()) {
            syncLiveCursorState("listening");
          }
        }
      }
    },
    beginPttPress: () => {
      if (state.stopped) return;
      // Preserve live-call mode when the user holds PTT mid-call as a temporary barge-in override
      state.pttReturnToLive = state.mode === "live" || state.pttReturnToLive;
      state.mode = "ptt";
      state.pttHolding = true;
      state.pttChunks = [];
      realtimeSessionMode.set("ptt");
      realtimePttStandby.set(false);
      realtimePttHolding.set(true);
      realtimeLiveStatus.set("聆听中…");
      void Native.voiceStreamSetBargeInEnabled(false).catch(() => undefined);
      interruptLocalSpeech();
      state.callbacks.onBargeIn?.("ptt_press");
      syncLiveCursorState("ptt_hold", { force: true });
    },
    commitPttRelease: async () => {
      if (state.stopped || !state.pttHolding) return;
      state.pttHolding = false;
      realtimePttHolding.set(false);
      const returnToLive = state.pttReturnToLive;
      state.pttReturnToLive = false;
      if (returnToLive) {
        state.mode = "live";
        realtimeSessionMode.set("live");
        realtimePttStandby.set(false);
        void Native.voiceStreamSetBargeInEnabled(true).catch(() => undefined);
      } else {
        realtimePttStandby.set(true);
      }
      const chunks = state.pttChunks.splice(0, state.pttChunks.length);
      const pcm = concatBytes(chunks);
      if (pcm.byteLength < 5120) {
        restoreIdleStatusAndCursor();
        if (
          !returnToLive &&
          !state.stopped &&
          state.mode === "ptt" &&
          !state.pttHolding &&
          !state.hasPendingAsr &&
          !params.isAssistantBusy()
        ) {
          state.callbacks.onPttIdleWithoutTurn?.("short_audio");
        }
        return;
      }
      enqueueAsrPcm(pcm);
    },
    cancelPttTurn: () => {
      state.pttHolding = false;
      state.pttChunks = [];
      realtimePttHolding.set(false);
      const returnToLive = state.pttReturnToLive;
      state.pttReturnToLive = false;
      if (returnToLive) {
        state.mode = "live";
        realtimeSessionMode.set("live");
        realtimePttStandby.set(false);
        void Native.voiceStreamSetBargeInEnabled(true).catch(() => undefined);
      } else {
        realtimePttStandby.set(true);
      }
      restoreIdleStatusAndCursor();
      if (
        !returnToLive &&
        !state.stopped &&
        state.mode === "ptt" &&
        !state.pttHolding &&
        !state.hasPendingAsr &&
        !params.isAssistantBusy()
      ) {
        state.callbacks.onPttIdleWithoutTurn?.("cancelled");
      }
    },
  };

  activeSession = state;

  const enqueueAsrPcm = (pcm16k: Uint8Array) => {
    if (state.stopped || activeSession?.id !== sessionId || pcm16k.byteLength < 5120) return;
    if (asrQueue.length >= 3) {
      asrQueue.shift();
    }
    asrQueue.push(pcm16k);
    state.hasPendingAsr = true;
    if (!drainingAsrQueue) {
      void drainAsrQueue();
    }
  };

  const drainAsrQueue = async () => {
    if (drainingAsrQueue) return;
    drainingAsrQueue = true;
    try {
      while (!state.stopped && activeSession?.id === sessionId && asrQueue.length > 0) {
        const pcm16k = asrQueue.shift();
        state.hasPendingAsr = asrQueue.length > 0;
        if (!pcm16k || pcm16k.byteLength < 5120) continue;
        state.transcribing = true;
        realtimeLiveStatus.set("识别中…");
        if (!params.isExecutingTools?.()) {
          syncLiveCursorState("transcribing");
        }
        try {
          const asrStartedAt = Date.now();
          const audioMs = Math.round((pcm16k.byteLength / (16000 * 2)) * 1000);
          const b64 = bytesToBase64(pcm16k);
          const preferredEngine = settings().localAsrEngine ?? "sensevoice";
          const res = await Native.voiceTranscribePcm(b64, 16000, preferredEngine);
          const asrMs = Date.now() - asrStartedAt;
          const text = (res.text ?? "").trim();
          if (state.stopped || activeSession?.id !== sessionId) return;
          const isNoise = !text || isLikelyNoiseTranscript(text);
          logEvent({
            level: isNoise ? "debug" : "info",
            module: "asr",
            event: "asr.transcribe",
            mode: state.mode === "ptt" ? "ptt" : "realtime",
            ok: res.ok !== false,
            durationMs: asrMs,
            msg: isNoise
              ? `ASR ignored (${text ? "noise" : "empty"}, ${audioMs}ms audio)`
              : `ASR(${res.engine || preferredEngine}) transcribed ${text.length} chars (${asrMs}ms)`,
            data: {
              engine: res.engine || preferredEngine,
              audioMs,
              chars: text.length,
              ...(text ? { textPreview: text.slice(0, 100) } : {}),
              ...(isNoise ? { filteredReason: text ? "noise" : "empty" } : {}),
            },
          });
          if (!isNoise) {
            if (pendingIncompleteTimer) {
              clearTimeout(pendingIncompleteTimer);
              pendingIncompleteTimer = null;
            }
            const stitched = pendingIncompleteText ? `${pendingIncompleteText}${text}` : text;
            pendingIncompleteText = "";

            // In live mode when idle, hold clearly unfinished trailing fragments (e.g. "帮我把…",
            // "点一下那个…") briefly (~450ms) so the user's continuation stitches seamlessly;
            // never add extra hold latency while interrupting active speech/tasks.
            if (
              state.mode === "live" &&
              !params.isAssistantBusy() &&
              !latestSpeakerActive &&
              stitched.length <= 24 &&
              asrQueue.length === 0 &&
              isIncompleteTrailingUtterance(stitched)
            ) {
              pendingIncompleteText = stitched;
              pendingIncompleteTimer = setTimeout(() => {
                flushPendingIncomplete();
              }, 450);
              realtimeLiveStatus.set("继续说…");
            } else {
              state.callbacks.onUserUtterance(stitched);
            }
          } else {
            if (pendingIncompleteText && !pendingIncompleteTimer) {
              flushPendingIncomplete();
            } else {
              restoreIdleStatusAndCursor();
              if (
                !state.stopped &&
                state.mode === "ptt" &&
                !state.pttHolding &&
                asrQueue.length === 0 &&
                !params.isAssistantBusy()
              ) {
                state.callbacks.onPttIdleWithoutTurn?.("noise_or_empty");
              }
            }
          }
        } catch (err) {
          logEvent({
            level: "error",
            module: "asr",
            event: "asr.transcribe_error",
            mode: state.mode === "ptt" ? "ptt" : "realtime",
            ok: false,
            msg: "Local ASR transcription failed",
            error: err,
          });
          if (!state.stopped) {
            state.callbacks.onSystemNote?.(
              "本地语音识别失败",
              err instanceof Error ? err.message : String(err),
              false,
            );
            restoreIdleStatusAndCursor();
            if (
              state.mode === "ptt" &&
              !state.pttHolding &&
              asrQueue.length === 0 &&
              !params.isAssistantBusy()
            ) {
              state.callbacks.onPttIdleWithoutTurn?.("asr_error");
            }
          }
        } finally {
          state.transcribing = false;
          state.hasPendingAsr = asrQueue.length > 0;
        }
      }
    } finally {
      drainingAsrQueue = false;
      state.hasPendingAsr = asrQueue.length > 0;
    }
  };

  try {
    void Native.voicePrewarm().catch(() => undefined);
    await Native.voiceStreamStart(16000);
    await Native.voiceStreamSetBargeInEnabled(params.interactionMode === "live").catch(
      () => undefined,
    );
    if (state.stopped || activeSession?.id !== sessionId) {
      await Native.voiceStreamStop().catch(() => undefined);
      return false;
    }

    realtimeLiveConnecting.set(false);
    realtimeLiveActive.set(true);
    realtimeLiveStatus.set("聆听中…");
    resetLiveCursorStateCache();
    syncLiveCursorState(params.interactionMode === "ptt" ? "ptt_hold" : "listening", {
      force: true,
    });

    if (params.interactionMode === "ptt") {
      if (pendingPttCancelDuringConnect) {
        pendingPttCancelDuringConnect = false;
        state.cancelPttTurn();
      } else if (pendingPttCommitAfterConnect) {
        pendingPttCommitAfterConnect = false;
        void state.commitPttRelease();
      }
    }

    // Run full-duplex polling loop asynchronously so callers resolve as soon as the mic is live
    void (async () => {
      let consecutivePollFailures = 0;
      let lastPttPartialAt = 0;
      let pttPartialInFlight = false;
      try {
        while (!state.stopped && activeSession?.id === sessionId) {
          await new Promise((r) => setTimeout(r, 30));
          if (state.stopped || activeSession?.id !== sessionId) break;

          const poll = await Native.voiceStreamPoll().catch(() => null);
          if (state.stopped) break;
          if (!poll) {
            consecutivePollFailures += 1;
            if (consecutivePollFailures >= 5) {
              params.callbacks.onSystemNote?.(
                "实时语音连接中断",
                "麦克风音频流连续异常，已自动结束实时语音。",
                false,
              );
              break;
            }
            continue;
          }
          consecutivePollFailures = 0;

          const rawChunks = (poll.chunks ?? []).map(base64ToBytes).filter((c) => c.byteLength > 0);
          const gateOpen = Boolean(poll.gateOpen);
          const bargeIn = Boolean(poll.bargeIn);
          const speakerActive = Boolean(poll.speaking);
          latestSpeakerActive = speakerActive;
          latestTtsInFlight = Boolean(poll.ttsInFlight);
          latestBufferedMs = typeof poll.bufferedMs === "number" ? Math.max(0, poll.bufferedMs) : 0;
          notifyActiveSpeechSchedulers({
            speaking: latestSpeakerActive,
            ttsInFlight: latestTtsInFlight,
            bufferedMs: latestBufferedMs,
          });

          if (speakerActive !== prevSpeaking) {
            prevSpeaking = speakerActive;
            logEvent({
              level: "debug",
              module: "tts",
              event: speakerActive ? "tts.playback_start" : "tts.playback_end",
              mode: state.mode === "ptt" ? "ptt" : "realtime",
              ok: true,
              msg: speakerActive ? "CoreAudio TTS playback started" : "CoreAudio TTS playback ended",
            });
            const toolsRunning = Boolean(params.isExecutingTools?.());
            if (speakerActive && !realtimeLiveMuted()) {
              realtimeLiveStatus.set("说话中…");
              if (!toolsRunning) {
                syncLiveCursorState("speaking");
              }
            } else if (!speakerActive && !params.isAssistantBusy() && !state.transcribing) {
              const paused = realtimeLivePausedInfo();
              realtimeLiveStatus.set(
                realtimeLiveMuted()
                  ? "已静音"
                  : state.mode === "ptt" && !state.pttHolding
                    ? "松手待命"
                    : paused
                      ? paused.statusLabel
                      : "聆听中…",
              );
              if (!toolsRunning) {
                syncLiveCursorState(
                  realtimeLiveMuted()
                    ? "muted"
                    : state.mode === "ptt" && !state.pttHolding
                      ? "ptt_standby"
                      : paused
                        ? "paused"
                        : "listening",
                  paused ? { label: paused.cursorLabel } : undefined,
                );
              }
            }
          }

          if (state.mode === "ptt") {
            if (state.pttHolding && rawChunks.length > 0) {
              state.pttChunks.push(...rawChunks);
              const nowMs = Date.now();
              const bufferedBytes = state.pttChunks.reduce((sum, c) => sum + c.byteLength, 0);
              // Real-time streaming partial preview (~40ms) during PTT hold when fast SenseVoice is active
              if (
                !pttPartialInFlight &&
                bufferedBytes >= 16_000 &&
                nowMs - lastPttPartialAt >= 420 &&
                isFastSenseVoiceReady() &&
                settings().localAsrEngine === "sensevoice"
              ) {
                pttPartialInFlight = true;
                lastPttPartialAt = nowMs;
                const snapshotPcm = concatBytes(state.pttChunks);
                const partialB64 = bytesToBase64(snapshotPcm);
                void Native.voiceTranscribePcm(partialB64, 16000, "sensevoice")
                  .then((partialRes) => {
                    if (
                      state.stopped ||
                      !state.pttHolding ||
                      activeSession?.id !== sessionId
                    ) {
                      return;
                    }
                    const partialText = (partialRes?.text ?? "").trim();
                    if (partialText && !isLikelyNoiseTranscript(partialText)) {
                      const compact =
                        partialText.length > 18
                          ? `…${partialText.slice(-17)}`
                          : partialText;
                      realtimeLiveStatus.set(`聆听：${partialText}`);
                      if (!params.isExecutingTools?.()) {
                        syncLiveCursorState("ptt_hold", { label: compact });
                      }
                    }
                  })
                  .catch(() => undefined)
                  .finally(() => {
                    pttPartialInFlight = false;
                  });
              } else if (!params.isExecutingTools?.() && !pttPartialInFlight && lastPttPartialAt === 0) {
                syncLiveCursorState("ptt_hold");
              }
            }
            continue;
          }

          // Live Full-Duplex mode
          if (!realtimeLiveMuted()) {
            const toolsRunning = Boolean(params.isExecutingTools?.());
            // Ensure realtime mode responds to genuine user interruption without false silent-TTS kills:
            // 1. Verified Rust DSP bargeIn during AI playback or synthesis -> cuts TTS in <2ms.
            // 2. Fresh voice onset (gateOpen rising edge) while speaker is audibly playing -> cuts immediately.
            //    (When speaker is NOT yet audible, Rust DSP bargeIn's 90ms earshot check protects incoming
            //    TTS from being silently aborted by brief clicks, SFX, or empty-ASR room noise.)
            if (bargeIn) {
              logEvent({
                level: "debug",
                module: "tts",
                event: "tts.barge_in",
                mode: "realtime",
                ok: true,
                msg: "Voice barge-in interrupted TTS",
                data: { reason: "speech_barge_in", speakerActive },
              });
              interruptLocalSpeech();
              state.callbacks.onBargeIn?.("speech_barge_in");
            } else if (gateOpen && !prevGateOpen && speakerActive) {
              logEvent({
                level: "debug",
                module: "tts",
                event: "tts.barge_in",
                mode: "realtime",
                ok: true,
                msg: "User speech onset interrupted audible TTS",
                data: { reason: "user_speech_start", speakerActive },
              });
              interruptLocalSpeech();
              state.callbacks.onBargeIn?.("user_speech_start");
            }
            if (gateOpen && !prevGateOpen) {
              state.callbacks.onUserSpeechStart?.();
            }

            state.userSpeaking = gateOpen;
            if (gateOpen && pendingIncompleteTimer) {
              // User resumed speaking within the continuation window — cancel flush timer and wait to stitch!
              clearTimeout(pendingIncompleteTimer);
              pendingIncompleteTimer = null;
            }
            if (gateOpen) {
              if (!prevGateOpen && preRoll.length > 0) {
                for (const c of preRoll) {
                  liveSpeechChunks.push(c);
                  liveSpeechBytes += c.byteLength;
                }
                preRoll.length = 0;
                preRollBytes = 0;
              }
              for (const c of rawChunks) {
                liveSpeechChunks.push(c);
                liveSpeechBytes += c.byteLength;
              }
              // Always sync hearing state (cursor coordinator keeps detached tools anchored & shows +N badge)
              syncLiveCursorState("hearing");
              if (liveSpeechBytes >= MAX_LIVE_UTTERANCE_BYTES) {
                const pcm = concatBytes(liveSpeechChunks);
                liveSpeechChunks = [];
                liveSpeechBytes = 0;
                enqueueAsrPcm(pcm);
              }
            } else {
              if (prevGateOpen && liveSpeechChunks.length > 0) {
                const pcm = concatBytes(liveSpeechChunks);
                liveSpeechChunks = [];
                liveSpeechBytes = 0;
                // 4800 bytes = 150ms @ 16kHz PCM16: preserves crisp short interjections ("停/好/不对")
                if (pcm.byteLength >= 4800) {
                  enqueueAsrPcm(pcm);
                } else {
                  restoreIdleStatusAndCursor();
                }
              } else if (prevGateOpen && !toolsRunning && !params.isAssistantBusy() && !speakerActive) {
                const paused = realtimeLivePausedInfo();
                if (paused) {
                  realtimeLiveStatus.set(paused.statusLabel);
                  syncLiveCursorState("paused", { label: paused.cursorLabel });
                } else {
                  syncLiveCursorState("listening");
                }
              }
              for (const c of rawChunks) {
                preRoll.push(c);
                preRollBytes += c.byteLength;
                while (preRollBytes > MAX_PREROLL_BYTES && preRoll.length > 0) {
                  const dropped = preRoll.shift();
                  preRollBytes -= dropped?.byteLength ?? 0;
                }
              }
            }
          }
          prevGateOpen = gateOpen;
        }
      } catch (err) {
        if (!state.stopped) {
          const detail = err instanceof Error ? err.message : String(err);
          params.callbacks.onSystemNote?.("本地语音流中断", detail, false);
          params.callbacks.onAbnormalDisconnect?.("本地语音流中断", detail);
        }
      } finally {
        if (activeSession?.id === sessionId) {
          await stopLocalLiveSession();
        }
      }
    })();

    return true;
  } catch (err) {
    if (!state.stopped) {
      const detail = err instanceof Error ? err.message : String(err);
      params.callbacks.onSystemNote?.("本地语音启动失败", detail, false);
      params.callbacks.onAbnormalDisconnect?.("本地语音启动失败", detail);
    }
    if (activeSession?.id === sessionId) {
      await stopLocalLiveSession();
    }
    return false;
  }
}
