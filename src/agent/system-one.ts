/**
 * Halo Local System One Decision Engine (纯本地极速直觉决策层 · 0 Token 消耗).
 *
 * Powered by 100% pure-Rust in-process `candle` (`Qwen3-0.6B-Q4_K_M.gguf`, single-pass Shared
 * KV-Cache + 1-token Logits softmax on Apple Silicon Metal / CPU fallback, zero Python & zero
 * cloud tokens, yielding gracefully whenever Qwen3-TTS is synthesizing so voice playback NEVER
 * stutters) with 0ms deterministic high-confidence rule fallback.
 *
 * One concurrent call evaluates multiple structured decisions at once:
 *  - `timing_mode`: `speak_first` (先说后做) | `visual_first` (先画/先展后说) | `concurrent` (边说边做) | `act_first` (先做后说)
 *  - `speech_pace`: `snappy` (轻快干脆) | `steady` (从容讲解) | `cautious` (沉稳确认)
 *  - `task_routing`: `continue` | `new_task` (drops stale screenshots on topic switch -> saves 3K–15K tokens)
 *  - `complexity`: `trivial` | `normal` | `complex` (adaptive `thinkingLevel` throttling)
 *  - `interruption_kind`: `cancel` | `steer` | `pivot` | `normal_interrupt` (replaces brittle regexes)
 *  - `action_guard_reply`: `approve` | `reject` | `unrelated` (~40ms local semantic approval)
 *  - `proactive_value`: filters noisy clipboard snippets locally before spending background LLM tokens
 */

import {
  Native,
  type SystemOneDecideResult,
  type SystemOneQuestionAnswer,
  type SystemOneQuestionSpec,
} from "../native";
import { decideTaskRouting, type TaskRoutingInput } from "./flow";
import {
  classifyRealtimeInterruption,
  type RealtimeInterruptContext,
  type RealtimeInterruptKind,
} from "./local-live";
import { logEvent } from "./logger";
import {
  isSystemOneReady,
  type SpeechPace,
  type SpeechTimingMode,
} from "./voice";

export type SystemOneSource = "local_qwen3" | "rules";
export type TaskComplexity = "trivial" | "normal" | "complex";
export type GuardVoiceDecision = "approve" | "reject" | "unrelated";
export type ProactiveClipboardKind = "error" | "translate" | "summarize" | "ignore";

export interface LiveTurnProfileInput {
  utterance: string;
  frontmostApp?: string;
  activeWindowTitle?: string;
  recentGoal?: string;
  hasActivePlan?: boolean;
  /** Whether Halo Board (小黑板) is currently open on screen. */
  boardOpen?: boolean;
  /** Optional task routing context when a prior live/PTT task exists. */
  taskRoutingInput?: TaskRoutingInput | null;
  /** Optional timeout cap in ms (default 220ms, hidden inside LLM TTFT). */
  timeoutMs?: number;
}

export interface LiveTurnProfileDecision {
  timingMode: SpeechTimingMode;
  pace: SpeechPace;
  complexity: TaskComplexity;
  taskRouting?: "continue" | "new_task";
  source: SystemOneSource;
  device?: "gpu" | "cpu";
  latencyMs: number;
  confidence: number;
  ruleTimingMode: SpeechTimingMode;
  modelTimingMode?: SpeechTimingMode;
  reason: string;
}

export interface LiveInterruptionDecision {
  kind: RealtimeInterruptKind;
  isIncomplete?: boolean;
  source: SystemOneSource;
  device?: "gpu" | "cpu";
  latencyMs: number;
  confidence: number;
}

export interface ActionGuardVoiceDecisionResult {
  decision: GuardVoiceDecision;
  confidence: number;
  source: SystemOneSource;
  device?: "gpu" | "cpu";
  latencyMs: number;
}

export interface ProactiveClipboardDecision {
  worthPrepping: boolean;
  kind: ProactiveClipboardKind;
  confidence: number;
  source: SystemOneSource;
  latencyMs: number;
}

export interface SystemOneAdapter {
  isReady: () => boolean;
  decide: (
    state: string,
    questions: Record<string, SystemOneQuestionSpec>,
    timeoutMs: number,
  ) => Promise<SystemOneDecideResult>;
}

const defaultAdapter: SystemOneAdapter = {
  isReady: () => isSystemOneReady(),
  decide: (state, questions, timeoutMs) =>
    Native.systemOneDecide(state, questions, timeoutMs),
};

let activeAdapter: SystemOneAdapter = defaultAdapter;

// Circuit breaker: trip for 5 minutes after 3 consecutive local daemon errors/timeouts
const CIRCUIT_FAILURE_THRESHOLD = 3;
const CIRCUIT_COOLDOWN_MS = 5 * 60 * 1000;
let consecutiveFailures = 0;
let circuitOpenUntilMs = 0;

/** Test hook: inject deterministic System One adapter and optionally reset circuit breaker. */
export function setSystemOneAdapterForTests(adapter: SystemOneAdapter | null): void {
  activeAdapter = adapter ?? defaultAdapter;
  consecutiveFailures = 0;
  circuitOpenUntilMs = 0;
}

export function resetSystemOneCircuitBreaker(): void {
  consecutiveFailures = 0;
  circuitOpenUntilMs = 0;
}

export function isSystemOneCircuitOpen(nowMs = Date.now()): boolean {
  return circuitOpenUntilMs > nowMs;
}

// ── Deterministic high-confidence rule layer (0ms offline fallback) ──────────

const CN_SPEAK_FIRST_EXPLICIT_RE =
  /(?:鼠标走一步|语音介绍一步|一步一步(?:介绍|讲解|演示|带我看|讲)|逐步(?:介绍|讲解|演示)|逐个介绍|逐项介绍|逐一介绍|先(?:介绍|说明|讲解|讲完|说完|告别|谢幕|解释|提醒).{0,12}再(?:点|操作|切|停|关|做|继续|执行)|(?:说完|讲完|介绍完|解释完|告别完|谢幕完)(?:后|之后)?再(?:点|停|关|切|操作|做|结束)|停录屏|结束录屏|停止录屏|录屏(?:演示|讲解|自导自演|介绍)|自导自演|自我介绍|介绍(?:一下)?自己|展示(?:一下)?(?:你的|自己)|先讲清楚再|先告诉我再(?:点|改|删|发|操作))/;

const EN_SPEAK_FIRST_EXPLICIT_RE =
  /(?:explain\s+(?:it\s+)?first|introduce\s+(?:yourself|each|it)|speak\s+before|finish\s+(?:speaking|explaining|introducing)\s+before|step\s+by\s+step\s+(?:demo|walkthrough|tour|guide)|screen\s*record(?:ing)?\s+(?:demo|walkthrough)|stop\s+recording\s+after|say\s+goodbye\s+(?:and|then|before))/i;

const CN_FAREWELL_LEAD = "(?:(?:好了|好吧|行|谢谢你?)[，,、\\s]*)?";
const CN_FAREWELL_CORE =
  "(?:先这样吧?|就这样吧?|拜拜|再见|下次见|晚安|没事了|没有其他事了|先不聊了|先挂了|挂了吧|结束(?:实时)?(?:对话|语音|通话)吧?|可以结束了)";
const CN_FAREWELL_RE = new RegExp(
  `^${CN_FAREWELL_LEAD}${CN_FAREWELL_CORE}(?:[，,、\\s]*${CN_FAREWELL_CORE}){0,2}[，。！？!,.?\\s]*$`,
);

const EN_FAREWELL_RE =
  /^(?:bye|goodbye|see you(?: later)?|that'?s all(?: for now)?|all good(?: for now)?|end (?:the )?(?:call|session|voice)|we'?re done(?: for now)?)(?:[!.,?\s]*)$/i;

const CN_INSTANT_ACT_FIRST_RE =
  /^(?:帮我|请帮我|麻烦|给我|先|直接|快|马上|顺手)?(?:静音|取消静音|开静音|关静音|暂停(?:播放|一下)?|继续播放|播放(?:一下)?|切歌|下一首|上一首|换一首|调大(?:音量|声音|亮度)|调小(?:音量|声音|亮度)|音量调大|音量调小|大点声|小点声|往下(?:滚|滑|翻)(?:一点|一下)?|往上(?:滚|滑|翻)(?:一点|一下)?|向下(?:滚|滑|翻)|向上(?:滚|滑|翻)|翻页|下一页|上一页|滚到底|回到顶部|关掉(?:这个|它|弹窗|窗口)?|关闭(?:这个|它|弹窗|窗口)?|最小化|最大化|全屏|退出全屏|返回|后退|前进|刷新(?:一下)?|点(?:一下)?(?:这个|那个|确认|确定|取消|跳过|关闭|发送|保存|播放|暂停|继续|允许)|回车|按回车|复制(?:一下)?|粘贴(?:一下)?|保存(?:一下)?|撤销|放大(?:一点|一下)?|缩小(?:一点|一下)?|打开\S{1,12}|切到\S{1,12}|切换(?:到)?\S{1,12}|隐藏\S{1,10})(?:[，。！？!,.?\s]*)$/;

const EN_INSTANT_ACT_FIRST_RE =
  /^(?:please\s+|just\s+)?(?:mute|unmute|pause|resume|play|next\s+track|previous\s+track|volume\s+(?:up|down)|scroll\s+(?:up|down|left|right)|page\s+(?:up|down)|close(?:\s+(?:it|this|that|tab|window|popup))?|minimize|maximize|fullscreen|go\s+back|back|forward|refresh|reload|click\s+(?:that|this|ok|confirm|cancel|skip|close|play|pause|next)|press\s+enter|hit\s+enter|copy|paste|save|undo|zoom\s+(?:in|out)|open\s+\S{1,20}|switch\s+to\s+\S{1,20})(?:[!.,?\s]*)$/i;

const CAUTIOUS_CONTEXT_RE =
  /(?:报错|失败|出错|错误|异常|删掉|删除|清空|卸载|覆盖|转账|付款|支付|权限|密码|验证码|敏感|确认|小心|别弄错|\b(?:error|failed|crash|delete|remove|drop|pay|transfer|password|confirm|careful)\b)/i;

const COMPLEX_TASK_RE =
  /(?:对比|比较|分析|总结.*并|整理.*并|重构|排查|诊断|写一份|写一个|设计|规划|方案|报告|调研|多个|批量|所有|全部|步骤|然后.*再|并且.*再|\b(?:compare|analyze|refactor|diagnose|debug|design|plan|report|research|multiple|batch|all\s+of)\b)/i;

const CN_VISUAL_FIRST_RE =
  /(?:小黑板|白板|画圈|圈出来|圈一下|圈出|标出来|标注一下|标一下|画线|画条线|画个框|框出来|框一下|指给我看|指一下|指出来|在哪里|在哪儿|点哪(?:个|里)|哪个按钮|帮我指|高亮(?:一下|出来)?|列在(?:黑板|小黑板|看板)|展示(?:在|到)小黑板|用小黑板)/;

const EN_VISUAL_FIRST_RE =
  /(?:halo\s*board|whiteboard|show\s+(?:it\s+)?on\s+(?:the\s+)?board|circle\s+(?:it|that|the)|highlight\s+(?:it|that|the)|annotate\s+(?:the\s+)?screen|point\s+(?:out|to)\s+(?:it|that|the|where)|where\s+is\s+(?:the|that)\s+(?:button|icon|setting|option|menu))/i;

const EXPLAIN_OR_DEMO_HINT_RE =
  /(?:介绍|讲解|演示|说明|解释|为什么|怎么回事|原理|看看|读一下|总结|讲讲|聊聊|告诉我|\b(?:explain|introduce|demo|walkthrough|why|how\s+does|summarize|tell\s+me)\b)/i;

export interface RuleTimingResult {
  timingMode: SpeechTimingMode;
  pace: SpeechPace;
  confidence: number;
  /** True when user explicitly demanded strict speak-before-act pacing or farewell; model should not override to act_first. */
  isHardSpeakFirst: boolean;
  /** True when user explicitly asked for screen annotation or Halo Board visual presentation; model should not downgrade to act_first. */
  isHardVisualFirst: boolean;
  reason: string;
}

export function decideTurnTimingByRules(input: {
  utterance: string;
  recentGoal?: string;
  boardOpen?: boolean;
}): RuleTimingResult {
  const clean = input.utterance.replace(/\s+/g, " ").trim();
  const combined = `${input.recentGoal ?? ""}\n${clean}`;
  const isCautious = CAUTIOUS_CONTEXT_RE.test(clean);

  if (
    CN_SPEAK_FIRST_EXPLICIT_RE.test(clean) ||
    EN_SPEAK_FIRST_EXPLICIT_RE.test(clean) ||
    CN_FAREWELL_RE.test(clean) ||
    EN_FAREWELL_RE.test(clean)
  ) {
    return {
      timingMode: "speak_first",
      pace: isCautious ? "cautious" : "steady",
      confidence: 0.94,
      isHardSpeakFirst: true,
      isHardVisualFirst: false,
      reason: "explicit_speak_first_or_farewell",
    };
  }

  // Explicit screen annotation or Halo Board presentation: draw/render first, then speak cleanly
  if (CN_VISUAL_FIRST_RE.test(clean) || EN_VISUAL_FIRST_RE.test(clean)) {
    return {
      timingMode: "visual_first",
      pace: isCautious ? "cautious" : "steady",
      confidence: 0.9,
      isHardSpeakFirst: false,
      isHardVisualFirst: true,
      reason: "explicit_visual_annotation_or_board",
    };
  }

  // Ongoing walkthrough / screen-recording context carried from recent goal
  if (input.recentGoal && CN_SPEAK_FIRST_EXPLICIT_RE.test(input.recentGoal)) {
    return {
      timingMode: "speak_first",
      pace: "steady",
      confidence: 0.84,
      isHardSpeakFirst: false,
      isHardVisualFirst: false,
      reason: "walkthrough_context_carry",
    };
  }

  // Ongoing board/annotation follow-up while Halo Board is open
  if (
    input.boardOpen &&
    EXPLAIN_OR_DEMO_HINT_RE.test(clean) &&
    !CN_INSTANT_ACT_FIRST_RE.test(clean) &&
    !EN_INSTANT_ACT_FIRST_RE.test(clean)
  ) {
    return {
      timingMode: "visual_first",
      pace: isCautious ? "cautious" : "steady",
      confidence: 0.8,
      isHardSpeakFirst: false,
      isHardVisualFirst: false,
      reason: "active_board_presentation_carry",
    };
  }

  // Short unambiguous single-shot controls: act immediately without verbose spoken preamble
  if (
    clean.length <= 24 &&
    !EXPLAIN_OR_DEMO_HINT_RE.test(clean) &&
    (CN_INSTANT_ACT_FIRST_RE.test(clean) || EN_INSTANT_ACT_FIRST_RE.test(clean))
  ) {
    return {
      timingMode: "act_first",
      pace: isCautious ? "cautious" : "snappy",
      confidence: 0.88,
      isHardSpeakFirst: false,
      isHardVisualFirst: false,
      reason: "instant_single_action_rule",
    };
  }

  if (isCautious) {
    return {
      timingMode: "concurrent",
      pace: "cautious",
      confidence: 0.72,
      isHardSpeakFirst: false,
      isHardVisualFirst: false,
      reason: "cautious_default_concurrent",
    };
  }

  const pace: SpeechPace = EXPLAIN_OR_DEMO_HINT_RE.test(combined) ? "steady" : "snappy";
  return {
    timingMode: "concurrent",
    pace,
    confidence: 0.65,
    isHardSpeakFirst: false,
    isHardVisualFirst: false,
    reason: "default_concurrent",
  };
}

export function decideComplexityByRules(utterance: string, hasActivePlan = false): TaskComplexity {
  const clean = utterance.replace(/\s+/g, " ").trim();
  if (!clean) return "trivial";
  if (hasActivePlan || clean.length >= 48 || COMPLEX_TASK_RE.test(clean)) {
    return "complex";
  }
  if (
    clean.length <= 20 &&
    (CN_INSTANT_ACT_FIRST_RE.test(clean) ||
      EN_INSTANT_ACT_FIRST_RE.test(clean) ||
      CN_FAREWELL_RE.test(clean) ||
      EN_FAREWELL_RE.test(clean))
  ) {
    return "trivial";
  }
  return "normal";
}

// ── Shared low-level local invocation with timeout + circuit breaker ─────────

async function invokeLocalSystemOne(
  state: string,
  questions: Record<string, SystemOneQuestionSpec>,
  timeoutMs: number,
): Promise<SystemOneDecideResult | null> {
  if (!activeAdapter.isReady() || isSystemOneCircuitOpen()) {
    return null;
  }

  const clampedTimeout = Math.max(60, Math.min(2000, Math.round(timeoutMs)));
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<SystemOneDecideResult>((resolve) => {
    timer = setTimeout(() => {
      resolve({ ok: false, error: `timeout(${clampedTimeout}ms)` });
    }, clampedTimeout);
  });

  const t0 = Date.now();
  try {
    const res = await Promise.race([
      activeAdapter.decide(state, questions, clampedTimeout),
      timeoutPromise,
    ]);
    if (timer) clearTimeout(timer);
    if (!res || !res.ok || !res.answers) {
      consecutiveFailures += 1;
      if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
        circuitOpenUntilMs = Date.now() + CIRCUIT_COOLDOWN_MS;
      }
      logEvent({
        level: "debug",
        module: "system_one",
        event: "system_one.fallback",
        ok: false,
        durationMs: Date.now() - t0,
        msg: `Local System One fell back to rules: ${res?.error || "empty"}`,
        data: { consecutiveFailures, circuitOpen: isSystemOneCircuitOpen() },
      });
      return null;
    }
    consecutiveFailures = 0;
    return res;
  } catch (err) {
    if (timer) clearTimeout(timer);
    consecutiveFailures += 1;
    if (consecutiveFailures >= CIRCUIT_FAILURE_THRESHOLD) {
      circuitOpenUntilMs = Date.now() + CIRCUIT_COOLDOWN_MS;
    }
    logEvent({
      level: "debug",
      module: "system_one",
      event: "system_one.error",
      ok: false,
      durationMs: Date.now() - t0,
      msg: "Local System One call errored; fell back to rules",
      data: { consecutiveFailures, circuitOpen: isSystemOneCircuitOpen() },
      error: err,
    });
    return null;
  }
}

function readConfidentAnswer<T extends string>(
  answers: Record<string, SystemOneQuestionAnswer> | undefined,
  key: string,
  allowed: readonly T[],
  minConfidence: number,
): { value: T; confidence: number } | null {
  const ans = answers?.[key];
  if (!ans || typeof ans.value !== "string") return null;
  if (!allowed.includes(ans.value as T)) return null;
  const conf = Number(ans.confidence);
  if (!Number.isFinite(conf) || conf < minConfidence) return null;
  return { value: ans.value as T, confidence: conf };
}

// ── High-level System One decision APIs ──────────────────────────────────────

/**
 * Evaluates a live voice turn's speech-action timing mode, vocal pace, complexity,
 * and optional task-slicing continuity in ONE parallel local Qwen3-0.6B-4bit pass.
 * Always falls back cleanly to 0ms deterministic rules if model isn't ready or times out.
 */
export async function decideLiveTurnProfile(
  input: LiveTurnProfileInput,
): Promise<LiveTurnProfileDecision> {
  const startedAt = Date.now();
  const ruleTiming = decideTurnTimingByRules({
    utterance: input.utterance,
    recentGoal: input.recentGoal,
    boardOpen: input.boardOpen,
  });
  const ruleComplexity = decideComplexityByRules(input.utterance, Boolean(input.hasActivePlan));
  const ruleTaskRouting = input.taskRoutingInput
    ? decideTaskRouting(input.taskRoutingInput).action
    : undefined;

  const baseDecision: LiveTurnProfileDecision = {
    timingMode: ruleTiming.timingMode,
    pace: ruleTiming.pace,
    complexity: ruleComplexity,
    ...(ruleTaskRouting ? { taskRouting: ruleTaskRouting } : {}),
    source: "rules",
    latencyMs: 0,
    confidence: ruleTiming.confidence,
    ruleTimingMode: ruleTiming.timingMode,
    reason: ruleTiming.reason,
  };

  if (!activeAdapter.isReady() || isSystemOneCircuitOpen()) {
    return baseDecision;
  }

  const stateLines = [
    `用户说: ${input.utterance.trim().slice(0, 220)}`,
    input.frontmostApp ? `当前前台应用: ${input.frontmostApp.trim().slice(0, 48)}` : "",
    input.activeWindowTitle ? `当前窗口: ${input.activeWindowTitle.trim().slice(0, 80)}` : "",
    input.recentGoal ? `上一轮任务: ${input.recentGoal.trim().slice(0, 140)}` : "",
    input.hasActivePlan ? "当前状态: 存在进行中的多步计划" : "",
    input.boardOpen ? "小黑板状态: 当前已打开展示中" : "",
  ].filter(Boolean);

  const questions: Record<string, SystemOneQuestionSpec> = {
    timing_mode: {
      type: "choice",
      prompt:
        "判断助手对这条指令的最佳说话与视觉/操作时序：\n" +
        "A=先说后做(录屏谢幕/教学演示/要求说完介绍完再点/道别挂断/切走正在讲的页面)\n" +
        "B=先画或先展后说(画圈画线指路/标注屏幕位置/在小黑板展示卡片或对比并讲解，需画完展示完再自然说话)\n" +
        "C=边说边做(普通多步桌面任务/搜索整理/纯闲聊问答)\n" +
        "D=先做后说(简短瞬时操控如静音暂停切歌滚屏关弹窗打开软件/需先执行看结果再汇报)",
      options: { A: "speak_first", B: "visual_first", C: "concurrent", D: "act_first" },
    },
    speech_pace: {
      type: "choice",
      prompt:
        "判断助手回复的最佳语速与语气档位：\n" +
        "A=轻快干脆(快捷操控/普通执行/轻松对话)\n" +
        "B=从容讲解(演示教学/长内容介绍/道别)\n" +
        "C=沉稳确认(报错排查/删除付费等风险确认)",
      options: { A: "snappy", B: "steady", C: "cautious" },
    },
    complexity: {
      type: "choice",
      prompt:
        "判断该请求的任务复杂度：\n" +
        "A=极简(单步点击/开关/打开应用/寒暄道别)\n" +
        "B=普通(一般查询或2-3步常规操作)\n" +
        "C=复杂(多步规划/深度对比分析/排错重构)",
      options: { A: "trivial", B: "normal", C: "complex" },
    },
  };

  if (input.taskRoutingInput && input.recentGoal) {
    questions.task_routing = {
      type: "choice",
      prompt:
        "判断用户这句话是延续上一轮任务，还是全新的独立任务：\n" +
        "A=延续上一轮任务(追问/修改/补充/指代刚才结果)\n" +
        "B=全新独立任务(换话题/完全无关的新操作)",
      options: { A: "continue", B: "new_task" },
    };
  }

  const localRes = await invokeLocalSystemOne(
    stateLines.join("\n"),
    questions,
    input.timeoutMs ?? 220,
  );
  if (!localRes?.answers) {
    return baseDecision;
  }

  const timingAns = readConfidentAnswer(
    localRes.answers,
    "timing_mode",
    ["speak_first", "visual_first", "concurrent", "act_first"] as const,
    0.62,
  );
  const paceAns = readConfidentAnswer(
    localRes.answers,
    "speech_pace",
    ["snappy", "steady", "cautious"] as const,
    0.58,
  );
  const complexityAns = readConfidentAnswer(
    localRes.answers,
    "complexity",
    ["trivial", "normal", "complex"] as const,
    0.6,
  );
  const routingAns = questions.task_routing
    ? readConfidentAnswer(
        localRes.answers,
        "task_routing",
        ["continue", "new_task"] as const,
        0.65,
      )
    : null;

  // Protect explicit user speak-first directives (e.g. "说完再停录屏") from accidental downgrade
  let finalTiming: SpeechTimingMode = ruleTiming.timingMode;
  let timingConf = ruleTiming.confidence;
  let reason = ruleTiming.reason;

  if (timingAns) {
    const canApply =
      !ruleTiming.isHardSpeakFirst &&
      !(ruleTiming.isHardVisualFirst && timingAns.value === "act_first") &&
      // Require slightly higher confidence (0.68) to suppress speech via `act_first`
      (timingAns.value !== "act_first" || timingAns.confidence >= 0.68);
    if (canApply) {
      finalTiming = timingAns.value;
      timingConf = timingAns.confidence;
      reason = "local_qwen3_logits";
    }
  }

  const finalPace: SpeechPace = paceAns?.value ?? ruleTiming.pace;
  const finalComplexity: TaskComplexity = complexityAns?.value ?? ruleComplexity;
  const finalTaskRouting = routingAns?.value ?? ruleTaskRouting;
  const latencyMs = localRes.latencyMs ?? Date.now() - startedAt;

  logEvent({
    level: "info",
    module: "system_one",
    event: "system_one.turn_profile",
    ok: true,
    durationMs: latencyMs,
    msg: `SystemOne turn: timing=${finalTiming} (rule=${ruleTiming.timingMode}), pace=${finalPace}, complexity=${finalComplexity} [${localRes.device ?? "gpu"} ${latencyMs}ms]`,
    data: {
      source: "local_qwen3",
      device: localRes.device ?? "gpu",
      ruleTiming: ruleTiming.timingMode,
      modelTiming: timingAns?.value ?? null,
      timingConfidence: timingAns?.confidence ?? null,
      finalTiming,
      pace: finalPace,
      complexity: finalComplexity,
      ...(finalTaskRouting ? { taskRouting: finalTaskRouting, ruleTaskRouting } : {}),
      utterancePreview: input.utterance.slice(0, 60),
    },
  });

  return {
    timingMode: finalTiming,
    pace: finalPace,
    complexity: finalComplexity,
    ...(finalTaskRouting ? { taskRouting: finalTaskRouting } : {}),
    source: "local_qwen3",
    device: localRes.device,
    latencyMs,
    confidence: timingConf,
    ruleTimingMode: ruleTiming.timingMode,
    modelTimingMode: timingAns?.value,
    reason,
  };
}

/**
 * Classifies a mid-task user voice interruption (`cancel` | `steer` | `pivot` | `normal_interrupt`).
 * Unambiguous fast signals (noise, Action Guard, soft_reset, standalone "停") resolve in 0ms via rules;
 * nuanced mid-task utterances leverage local `Qwen3-0.6B-4bit` within 180ms.
 */
export async function decideLiveInterruption(input: {
  text: string;
  ctx: RealtimeInterruptContext;
  activeGoal?: string;
  currentStepHint?: string;
  timeoutMs?: number;
}): Promise<LiveInterruptionDecision> {
  const ruleKind = classifyRealtimeInterruption(input.text, input.ctx);

  // Instant 0ms fast paths that never need model inference
  if (
    ruleKind === "noise" ||
    ruleKind === "action_guard_semantic" ||
    ruleKind === "soft_reset" ||
    ruleKind === "cancel" ||
    ruleKind === "new_turn" ||
    !input.ctx.hasActiveTask
  ) {
    return {
      kind: ruleKind,
      source: "rules",
      latencyMs: 0,
      confidence: 0.95,
    };
  }

  if (!activeAdapter.isReady() || isSystemOneCircuitOpen()) {
    return {
      kind: ruleKind,
      source: "rules",
      latencyMs: 0,
      confidence: 0.72,
    };
  }

  const stateLines = [
    input.activeGoal ? `正在执行的任务: ${input.activeGoal.slice(0, 140)}` : "正在执行桌面任务",
    input.currentStepHint ? `当前进度: ${input.currentStepHint.slice(0, 80)}` : "",
    `用户中途插话说: ${input.text.trim().slice(0, 180)}`,
  ].filter(Boolean);

  const localRes = await invokeLocalSystemOne(
    stateLines.join("\n"),
    {
      interruption_kind: {
        type: "choice",
        prompt:
          "判断用户在中途插话的意图：\n" +
          "A=取消停手(要求立刻停止当前操作)\n" +
          "B=中途微调引导(继续当前任务，但调整目标/参数/点击位置/方式)\n" +
          "C=放弃换新任务(明确不要原任务，改做另一件事)\n" +
          "D=旁路闲聊或无关提问(不要打断后台正在跑的原任务)",
        options: {
          A: "cancel",
          B: "steer",
          C: "pivot",
          D: "normal_interrupt",
        },
      },
    },
    input.timeoutMs ?? 180,
  );

  const ans = readConfidentAnswer(
    localRes?.answers,
    "interruption_kind",
    ["cancel", "steer", "pivot", "normal_interrupt"] as const,
    0.66,
  );
  if (!ans) {
    return {
      kind: ruleKind,
      source: "rules",
      latencyMs: localRes?.latencyMs ?? 0,
      confidence: 0.72,
    };
  }

  logEvent({
    level: "info",
    module: "system_one",
    event: "system_one.interruption",
    ok: true,
    durationMs: localRes?.latencyMs ?? 0,
    msg: `SystemOne interrupt: ${ans.value} (rule=${ruleKind}, conf=${ans.confidence.toFixed(2)})`,
    data: {
      source: "local_qwen3",
      device: localRes?.device ?? "gpu",
      ruleKind,
      modelKind: ans.value,
      confidence: ans.confidence,
      textPreview: input.text.slice(0, 60),
    },
  });

  return {
    kind: ans.value,
    source: "local_qwen3",
    device: localRes?.device,
    latencyMs: localRes?.latencyMs ?? 0,
    confidence: ans.confidence,
  };
}

/**
 * Ultra-fast (~35ms, 0-token) local semantic interpreter for Action Guard spoken approvals.
 * Returns `null` when local Qwen3-0.6B is unavailable or uncertain (< 0.78 confidence),
 * letting the caller fall back seamlessly to the existing LLM interpreter.
 */
export async function decideActionGuardVoiceReply(input: {
  spokenReply: string;
  guardTitle: string;
  guardDetail: string;
  timeoutMs?: number;
}): Promise<ActionGuardVoiceDecisionResult | null> {
  if (!activeAdapter.isReady() || isSystemOneCircuitOpen()) {
    return null;
  }

  const state = [
    `敏感操作确认弹窗: ${input.guardTitle.slice(0, 80)}`,
    `操作详情: ${input.guardDetail.slice(0, 140)}`,
    `用户口头回复: ${input.spokenReply.trim().slice(0, 140)}`,
  ].join("\n");

  const localRes = await invokeLocalSystemOne(
    state,
    {
      guard_decision: {
        type: "choice",
        prompt:
          "判断用户对这个敏感操作确认弹窗的明确态度：\n" +
          "A=明确同意执行\n" +
          "B=明确拒绝或取消\n" +
          "C=犹豫/提问/无关内容(不能擅自决定)",
        options: { A: "approve", B: "reject", C: "unrelated" },
      },
    },
    input.timeoutMs ?? 180,
  );

  // Use high safety threshold (0.78) for destructive-action approvals
  const ans = readConfidentAnswer(
    localRes?.answers,
    "guard_decision",
    ["approve", "reject", "unrelated"] as const,
    0.78,
  );
  if (!ans) return null;

  logEvent({
    level: "info",
    module: "system_one",
    event: "system_one.action_guard",
    ok: true,
    durationMs: localRes?.latencyMs ?? 0,
    msg: `SystemOne guard reply: ${ans.value} (conf=${ans.confidence.toFixed(2)})`,
    data: {
      source: "local_qwen3",
      device: localRes?.device ?? "gpu",
      decision: ans.value,
      confidence: ans.confidence,
    },
  });

  return {
    decision: ans.value,
    confidence: ans.confidence,
    source: "local_qwen3",
    device: localRes?.device,
    latencyMs: localRes?.latencyMs ?? 0,
  };
}

/**
 * 0-token local pre-filter for ambient proactive clipboard prep.
 * Prevents wasting cloud background LLM tokens on noisy clipboard snippets (e.g. code logs or trivial text).
 */
export async function decideProactiveClipboardValue(input: {
  clipboardText: string;
  frontmostApp?: string;
  heuristicKind: "error" | "translate";
  timeoutMs?: number;
}): Promise<ProactiveClipboardDecision> {
  const fallback: ProactiveClipboardDecision = {
    worthPrepping: true,
    kind: input.heuristicKind,
    confidence: 0.7,
    source: "rules",
    latencyMs: 0,
  };

  if (!activeAdapter.isReady() || isSystemOneCircuitOpen()) {
    return fallback;
  }

  const state = [
    input.frontmostApp ? `当前应用: ${input.frontmostApp.slice(0, 48)}` : "",
    `剪贴板片段(${input.clipboardText.length}字): ${input.clipboardText.slice(0, 320)}`,
  ]
    .filter(Boolean)
    .join("\n");

  const localRes = await invokeLocalSystemOne(
    state,
    {
      clip_action: {
        type: "choice",
        prompt:
          "判断用户刚复制的这段剪贴板内容是否值得助手静默准备草稿：\n" +
          "A=真实程序报错，值得分析根因\n" +
          "B=有阅读价值的英文段落，值得翻译提炼\n" +
          "C=杂乱日志/普通代码片段/无意义文本，应忽略",
        options: { A: "error", B: "translate", C: "ignore" },
      },
    },
    input.timeoutMs ?? 280,
  );

  const ans = readConfidentAnswer(
    localRes?.answers,
    "clip_action",
    ["error", "translate", "ignore"] as const,
    0.66,
  );
  if (!ans) return fallback;

  return {
    worthPrepping: ans.value !== "ignore",
    kind: ans.value,
    confidence: ans.confidence,
    source: "local_qwen3",
    latencyMs: localRes?.latencyMs ?? 0,
  };
}
