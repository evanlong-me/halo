/**
 * MiniSkydive-style Dual-Speed Execution Controller (System 1 Fast Burst <-> System 2 Deep Think)
 * sharing ONE model & ONE immutable Prefix KV-Cache, with 100% panel-configured thinking levels:
 *  - System 1 (`fast` lane): uses `control.fastThinkingLevel` (configured in Agent Settings, default `minimal`)
 *    for rapid desktop action bursts (clicks, typing, scrolling, URL/app launch, annotations).
 *  - System 2 (`deep` lane): uses `control.thinkingLevel` (configured in Agent Settings, e.g. `low`/`medium`/`high`)
 *    for complex reasoning/Q&A, error/stall recovery, unexpected popups, and Voice Mode.
 *  - Integrates Halo's cloud `decision` model slot (`judgeTurnExecutionLane` + `judgePostActionVisualOutcome`)
 *    whenever enabled, with zero-latency deterministic fallback when `decision` is disabled.
 */

import type { ThinkingLevel } from "../llm/providers";
import type { ExecutionLaneVerdict, PostActionVisualVerdict } from "./decision-router";

export type ExecutionSpeedLane = "fast" | "deep";

const DESKTOP_ACTION_INTENT_RE =
  /(?:打开|点开|点击|点一下|点那个|点这个|双击|右键|输入|打字|填写|搜索|搜一下|查一下|滚动|往下滑|往上滑|翻页|切到|切换|关闭|关掉|播放|暂停|继续播放|圈出|标出|标一下|高亮|划线|画一个|画张|画幅|拖动|拖拽|复制|粘贴|保存|发送|提交|新建|打开链接|打开网页|打开仓库|整理|清理|安装|运行|执行|open|click|type|scroll|search|play|pause|close|switch|circle|highlight|draw|drag|send|save|run)/i;

const DEEP_REASONING_ONLY_RE =
  /(?:详细分析|深度分析|全面分析|系统分析|对比分析|架构设计|设计方案|重构|写一篇|写一段|写个方案|起草|撰写|翻译全文|推导|证明|为什么会这样|怎么理解|解释一下原理|总结这篇文章|总结这篇论文|总结一下重点|analyze in detail|explain the architecture|refactor|write an essay|compare thoroughly)/i;

/**
 * Zero-RTT local intent classifier deciding whether Turn 1 starts in System 1 (`fast`)
 * or System 2 (`deep`) when the optional `decision` model slot is disabled or times out.
 */
export function classifyExecutionPromptLane(prompt: string): ExecutionSpeedLane {
  const clean = prompt.trim();
  if (!clean) return "fast";
  if (DESKTOP_ACTION_INTENT_RE.test(clean)) {
    return "fast";
  }
  if (DEEP_REASONING_ONLY_RE.test(clean) || clean.length >= 110) {
    return "deep";
  }
  return "fast";
}

export class DualSpeedExecutionController {
  private lane: ExecutionSpeedLane;
  private escalatedReason: string | null = null;
  private pendingEscalationNote: string | null = null;
  private visualStallStreak = 0;
  private lastToolSig = "";
  private repeatedSigStreak = 0;
  private fastBurstSteps = 0;
  private readonly maxFastBurstSteps: number;

  constructor(opts?: { initialLane?: ExecutionSpeedLane; maxFastBurstSteps?: number }) {
    this.lane = opts?.initialLane ?? "fast";
    this.maxFastBurstSteps = Math.max(4, opts?.maxFastBurstSteps ?? 12);
  }

  get currentLane(): ExecutionSpeedLane {
    return this.escalatedReason ? "deep" : this.lane;
  }

  get isEscalated(): boolean {
    return this.escalatedReason !== null;
  }

  get stallStreak(): number {
    return this.visualStallStreak;
  }

  /**
   * Resolves the exact thinking level for the upcoming LLM call using ONLY the user's
   * panel-configured `fastThinkingLevel` and `deepThinkingLevel` (zero hardcoded overrides).
   */
  resolveThinkingLevel(params: {
    executionMode: boolean;
    fastThinkingLevel: ThinkingLevel;
    deepThinkingLevel: ThinkingLevel;
  }): { level: ThinkingLevel; lane: "fast" | "deep" | "voice" } {
    if (!params.executionMode) {
      return { level: params.deepThinkingLevel, lane: "voice" };
    }
    if (this.lane === "deep" || this.escalatedReason !== null) {
      return { level: params.deepThinkingLevel, lane: "deep" };
    }
    return { level: params.fastThinkingLevel, lane: "fast" };
  }

  /** Applies Turn-1 lane classification returned by Halo's `decision` model slot. */
  applyDecisionLaneVerdict(verdict: ExecutionLaneVerdict | null | undefined): void {
    if (!verdict) return;
    if (verdict === "brain_only") {
      this.lane = "deep";
    } else {
      this.lane = "fast";
    }
  }

  /** Applies post-action visual verdict returned asynchronously by Halo's `decision` model slot. */
  applyDecisionVisualVerdict(verdict: PostActionVisualVerdict): void {
    if (verdict === "progress_ok") {
      this.visualStallStreak = 0;
      if (this.escalatedReason === "visual_stall" || this.escalatedReason === "decision_escalate") {
        this.escalatedReason = null;
      }
      return;
    }
    if (verdict === "stalled_retry") {
      this.visualStallStreak += 1;
      if (this.visualStallStreak >= 2) {
        this.escalate(
          "visual_stall",
          "[Dual-Speed] 连续两次操作界面未明显推进，已自动升级为深度思考重新观察并调整策略。",
        );
      }
      return;
    }
    if (verdict === "unexpected_popup") {
      this.escalate(
        "unexpected_popup",
        "[Dual-Speed] 检测到意外弹窗或焦点切换，已自动升级为深度思考处理当前界面。",
      );
      return;
    }
    this.escalate(
      "decision_escalate",
      "[Dual-Speed] 当前界面状态较复杂，已自动升级为深度思考确认下一步方案。",
    );
  }

  /**
   * Deterministic post-step outcome tracker (works with or without the `decision` slot):
   * escalates automatically on tool failure, repeated identical calls, 2 consecutive visual
   * stalls, or reaching the fast-burst limit; shifts cleanly back to fast burst on progress.
   */
  recordStepOutcome(input: {
    ranGuiMutation: boolean;
    screenChanged?: boolean;
    hadToolError: boolean;
    toolSignature: string;
  }): void {
    if (input.hadToolError) {
      this.escalate(
        "tool_error",
        "[Dual-Speed] 上一步工具执行报错，已自动升级为深度思考排查并修正方案。",
      );
      return;
    }

    if (input.toolSignature && input.toolSignature === this.lastToolSig) {
      this.repeatedSigStreak += 1;
    } else {
      this.lastToolSig = input.toolSignature;
      this.repeatedSigStreak = 1;
    }

    if (this.repeatedSigStreak >= 2) {
      this.escalate(
        "repeated_tool",
        "[Dual-Speed] 检测到连续重复相同操作，已自动升级为深度思考换一种路径完成目标。",
      );
      return;
    }

    if (input.ranGuiMutation) {
      if (input.screenChanged === false) {
        this.visualStallStreak += 1;
        if (this.visualStallStreak >= 2) {
          this.escalate(
            "visual_stall",
            "[Dual-Speed] 连续操作后画面无明显变化，已自动升级为深度思考重新定位目标。",
          );
          return;
        }
      } else {
        this.visualStallStreak = 0;
        // Screen genuinely progressed: clear transient escalation and continue fast burst!
        if (this.escalatedReason !== null) {
          this.escalatedReason = null;
          this.fastBurstSteps = 0;
        } else {
          this.fastBurstSteps += 1;
          if (this.fastBurstSteps >= this.maxFastBurstSteps) {
            this.fastBurstSteps = 0;
            this.escalate(
              "burst_reflect",
              "[Dual-Speed] 已连续快速执行多步，本步升级为深度思考核对整体目标与进度。",
            );
          }
        }
      }
    } else if (this.escalatedReason === "burst_reflect" || this.escalatedReason === "tool_error") {
      // One deep step completed cleanly without error -> return to fast lane
      this.escalatedReason = null;
    }
  }

  /** Consumes any one-shot escalation hint so normal fast steps keep prompts 100% immutable. */
  consumeEscalationNote(): string {
    const note = this.pendingEscalationNote ?? "";
    this.pendingEscalationNote = null;
    return note;
  }

  reset(initialLane: ExecutionSpeedLane = "fast"): void {
    this.lane = initialLane;
    this.escalatedReason = null;
    this.pendingEscalationNote = null;
    this.visualStallStreak = 0;
    this.lastToolSig = "";
    this.repeatedSigStreak = 0;
    this.fastBurstSteps = 0;
  }

  private escalate(reason: string, note: string): void {
    this.escalatedReason = reason;
    this.pendingEscalationNote = note;
  }
}
