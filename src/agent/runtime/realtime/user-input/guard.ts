import { signal } from "nsh";
import { callModel } from "../../../../llm/protocol";
import { LocalSpeechPipeline, nextLocalTurnGen, parseSemanticVoiceDirective, realtimeLiveStatus } from "../../../live";
import { playSfx } from "../../../voice/sfx";
import { resolveActionGuard } from "../../action-guard";
import { type PendingActionGuard, appendTimeline, pendingActionGuard, updateTimelineTitle } from "../../state";
const SPOKEN_OUTPUT_NOTE =
  "Output plain natural spoken prose matching the user's language, without markdown, emojis, or bracket tags.";
import type { RealtimeSessionCtx } from "../context";

export function runSemanticActionGuardInterpreter(
  ctx: RealtimeSessionCtx,
  cleanPrompt: string,
  spokenText: string,
  guard: PendingActionGuard,
  onFallback: () => void,
): void {
      ctx.cancelSideChannelReply();
      const mySideId = ++ctx.sideReplySeq;
      const sideTurnGen = nextLocalTurnGen();
      ctx.activeSideTurnGen = sideTurnGen;
      const sideAbort = new AbortController();
      ctx.activeSideAbort = sideAbort;
      const onSessionAbort = () => sideAbort.abort("session_stopped");
      ctx.sessionAbort.signal.addEventListener("abort", onSessionAbort, { once: true });

      appendTimeline({ kind: "user", title: spokenText });
      realtimeLiveStatus.set("理解确认意图…");

      void (async () => {
        let streamingId: string | null = null;
        const guardSpeech = new LocalSpeechPipeline({
          turnGen: sideTurnGen,
          stepIndex: 0,
          contextHint: spokenText,
          deferPrematureCompletion: false,
          onDisplayText: (display) => {
            if (sideAbort.signal.aborted || ctx.sideReplySeq !== mySideId) return;
            if (!streamingId) {
              streamingId = appendTimeline({ kind: "assistant", title: display });
            } else {
              updateTimelineTitle(streamingId, display);
            }
          },
        });
        ctx.activeSideSpeech = guardSpeech;

        try {
          const guardPrompt = [
            "你是 Halo 的高风险操作语义确认引擎。当前系统正弹出独立置顶确认窗，等待用户决定是否放行以下操作：",
            `- 操作类型：${guard.toolName}`,
            `- 风险说明：${guard.title}`,
            `- 具体内容：${guard.detail}`,
            "",
            "请完全基于自然语义理解用户刚才说的话（严禁死板匹配关键词），按以下规则回复：",
            "1. 如果用户明确表达了同意、允许、授权、放心继续执行的意思（无论怎么表达或用什么方言），请**只在回复最开头输出 `[GUARD_APPROVE]`**，紧跟一句极短自然的回应（如「好，这就执行」）。",
            "2. 如果用户明确表达了拒绝、取消、先别做、跳过、太危险等不同意执行的意思，请**只在回复最开头输出 `[GUARD_REJECT]`**，紧跟一句简短自然的回应（如「好的，已经取消这步操作」）。",
            "3. 如果用户是在追问细节、确认影响范围、犹豫提问，或者说了一句与授权无关的话，则**不要输出任何标签**（弹窗保持打开继续等待），直接简短清晰地回答用户的问题并询问是否放行。",
            SPOKEN_OUTPUT_NOTE,
          ].join("\n");

          let ctrlBuf = "";
          let ctrlResolved = false;
          const applyGuardDecision = (decision: "guard_approve" | "guard_reject") => {
            if (pendingActionGuard()?.id !== guard.id) return;
            if (decision === "guard_approve") {
              playSfx("confirm");
              resolveActionGuard(true);
            } else {
              playSfx("stop");
              resolveActionGuard(false);
            }
          };

          await callModel({
            preset: ctx.preset,
            creds: ctx.creds,
            systemPrompt: guardPrompt,
            messages: [{ role: "user", text: spokenText }],
            tools: [],
            thinkingLevelOverride: ctx.creds.thinkingLevel,
            signal: sideAbort.signal,
            onTextDelta: (delta) => {
              if (sideAbort.signal.aborted || ctx.sideReplySeq !== mySideId) return;
              if (!ctrlResolved) {
                ctrlBuf += delta;
                const parsed = parseSemanticVoiceDirective(ctrlBuf, false);
                if (parsed.pending) return;
                ctrlResolved = true;
                if (parsed.directive === "guard_approve" || parsed.directive === "guard_reject") {
                  applyGuardDecision(parsed.directive);
                }
                if (parsed.spokenText) guardSpeech.pushDelta(parsed.spokenText);
                return;
              }
              guardSpeech.pushDelta(delta);
            },
          });

          if (!ctrlResolved && ctrlBuf) {
            const parsed = parseSemanticVoiceDirective(ctrlBuf, true);
            if (parsed.directive === "guard_approve" || parsed.directive === "guard_reject") {
              applyGuardDecision(parsed.directive);
            }
            if (parsed.spokenText) guardSpeech.pushDelta(parsed.spokenText);
            ctrlResolved = true;
          }
          await guardSpeech.finish(false);
        } catch {
          // Non-fatal: floating confirmation window stays visible so user can still click or speak again
        } finally {
          ctx.sessionAbort.signal.removeEventListener("abort", onSessionAbort);
          if (ctx.activeSideSpeech === guardSpeech) ctx.activeSideSpeech = null;
          if (ctx.activeSideAbort === sideAbort) ctx.activeSideAbort = null;
        }
      })();

}
