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
