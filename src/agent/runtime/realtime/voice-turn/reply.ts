import { signal } from "nsh";
import { type ChatMessage } from "../../../../llm/protocol";
import { isVoiceInteractionMode, resolveEffectiveBaseUrl } from "../../../../llm/providers";
import { shouldShowExecutionVisualReply, showSilentVisualFallbackNote } from "../../../cursor/fallback-note";
import { recordSessionTokenUsage, setSessionDuration } from "../../../memory/sessions";
import { scheduleRealtimeCallEvolution } from "../../../memory/evolution";
import { parsePointTag, parseTimingTag, parseVoiceToneTag } from "../../../voice";
import { logEvent } from "../../../system/logger";
import { schedulePersistContinuousConversation } from "../../conversation-store";
import { appendTimeline, liveTaskPlan, runtimeState, saveSessionOutcome, updateTimelineTitle } from "../../state";
import { isVisibleDesktopActionTool } from "../../tool-policy";
import { type ToolCall } from "../../../../llm/protocol";
import type { RealtimeSessionCtx } from "../context";
import type { VoiceTurnCtx } from "./context";

export async function handleVoiceTurnReply(
  ctx: RealtimeSessionCtx,
  vt: VoiceTurnCtx,
  st: any,
): Promise<"ok" | "break" | "continue"> {
  const {
    step, stepBeatId, advanceBeatForStep, stepExecutionMode, stepSpeedChoice,
    response, liveLlmStartedAt, liveLlmFirstDeltaAt, liveLlmCompacted,
    voiceActionQueue, speech, getStreamingId, beatRecord,
  } = st;
        const hasToolCalls = response.toolCalls.length > 0;
        const finalDisplay = await speech.finish(
          hasToolCalls,
          response.toolCalls.map((tc: ToolCall) => tc.name),
        );
        if (ctx.activeSpeech === speech) {
          ctx.activeSpeech = null;
        }
        if (response.usage) {
          if (ctx.callSessionId) {
            recordSessionTokenUsage(ctx.callSessionId, response.usage, ctx.activeModelName, {
              baseUrl: resolveEffectiveBaseUrl(ctx.preset, ctx.creds),
              defaultBaseUrl: ctx.preset.defaultBaseUrl,
              providerId: ctx.preset.id,
            });
          } else {
            ctx.pendingUsage.push({ usage: response.usage, model: ctx.activeModelName });
            if (ctx.pendingUsage.length > 64) ctx.pendingUsage.shift();
          }
        }
        vt.voiceInputGuard.recordLlmRtt(Date.now() - liveLlmStartedAt);
        logEvent({
          level: "info",
          module: "llm",
          event: "llm.call",
          sessionId: ctx.callSessionId ?? ctx.traceSessionId,
          runId: ctx.callRunId,
          turnId: vt.voiceTurnId,
          step,
          mode: ctx.liveTraceMode,
          ok: true,
          durationMs: Date.now() - liveLlmStartedAt,
          msg: `Live ${ctx.activeModelName || ctx.preset.id} replied (${response.toolCalls.length} tools, ${Date.now() - liveLlmStartedAt}ms)`,
          data: {
            provider: ctx.preset.id,
            model: ctx.activeModelName,
            thinkingLevel: vt.liveThinkingLevel,
            speedLane: stepSpeedChoice.lane,
            ...(liveLlmFirstDeltaAt ? { ttftMs: liveLlmFirstDeltaAt - liveLlmStartedAt } : {}),
            ...(response.usage
              ? {
                  inputTokens: response.usage.inputTokens,
                  outputTokens: response.usage.outputTokens,
                  cachedTokens: response.usage.cachedTokens ?? 0,
                }
              : {}),
            toolCalls: response.toolCalls.map((t: ToolCall) => t.name).slice(0, 8),
            ...(liveLlmCompacted ? { compacted: true } : {}),
          },
        });
        if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return "break";

        const cleanReply =
          finalDisplay ||
          parseVoiceToneTag(parseTimingTag(parsePointTag(response.text).spokenText).cleanText)
            .cleanText;
        const streamingAssistantId = getStreamingId();
        if (speech.hasEnqueuedSpeech() && cleanReply) {
          ctx.lastSpokenTurnState = {
            turnGen: speech.turnGen,
            clauses: speech.getEnqueuedClauses(),
            fullText: cleanReply,
            startedAt: Date.now(),
          };
        }
        if (cleanReply) {
          if (!hasToolCalls) {
            if (!streamingAssistantId) {
              appendTimeline({ kind: "assistant", title: cleanReply });
            } else {
              updateTimelineTitle(streamingAssistantId, cleanReply);
            }
            runtimeState.lastRealtimeCallOutcome = cleanReply;
            runtimeState.liveRealtimeTranscriptBuffer.push({ role: "assistant", text: cleanReply });
            if (runtimeState.liveRealtimeTranscriptBuffer.length >= 12) {
              const flushed = runtimeState.liveRealtimeTranscriptBuffer.splice(0, runtimeState.liveRealtimeTranscriptBuffer.length);
              scheduleRealtimeCallEvolution({ transcriptTurns: flushed });
            }
            if (ctx.callSessionId) {
              saveSessionOutcome(ctx.callSessionId, cleanReply);
              setSessionDuration(ctx.callSessionId, vt.getLiveSessionDurationMs());
            }
          } else {
            if (streamingAssistantId) {
              updateTimelineTitle(streamingAssistantId, cleanReply);
            }
            if (speech.hasEnqueuedSpeech()) {
              runtimeState.liveRealtimeTranscriptBuffer.push({ role: "assistant", text: cleanReply });
            }
          }
        }

        const assistantConvMsg: Extract<ChatMessage, { role: "assistant" }> = {
          role: "assistant",
          text: cleanReply || response.text,
          toolCalls: hasToolCalls ? response.toolCalls : undefined,
        };
        beatRecord.hasToolCalls = hasToolCalls;
        beatRecord.convMsgRef = assistantConvMsg;
        if (streamingAssistantId) {
          beatRecord.timelineId = streamingAssistantId;
        }
        runtimeState.liveMessages.push(assistantConvMsg);
        if (!hasToolCalls) {
          schedulePersistContinuousConversation();
        }

        if (!hasToolCalls) {
          // If the user steered while the final reply was streaming, keep the turn alive to handle it!
          if (ctx.liveTurnSteers.length > 0) {
            if (st.visualStreamer) {
              const shown = await st.visualStreamer.finish({ flushRemainder: false });
              if (shown) {
                vt.lastWrittenNoteText = vt.lastWrittenNoteText ? `${vt.lastWrittenNoteText}\n${shown}` : shown;
                vt.turnUsedAnnotateScreen = true;
              }
            }
            return "continue";
          }
          if (liveTaskPlan().some((st) => st.status === "in_progress")) {
            liveTaskPlan.update((prev) =>
              prev.map((st) => (st.status === "in_progress" ? { ...st, status: "done" } : st)),
            );
          }
          if (st.visualStreamer) {
            const shown = await st.visualStreamer.finish({ flushRemainder: true });
            if (shown) {
              vt.lastWrittenNoteText = vt.lastWrittenNoteText ? `${vt.lastWrittenNoteText}\n${shown}` : shown;
              vt.turnUsedAnnotateScreen = true;
            }
          }
          // In Execution Mode, always display the final reply as a non-blocking glass note on screen
          // (regardless of main window focus state, since compact/settings views never show the full reply).
          // Await dispatch so PTT auto-close never tears down the cursor overlay mid-write.
          if (
            !isVoiceInteractionMode() &&
            cleanReply &&
            !vt.turnAbort.signal.aborted &&
            ctx.activeTurnRunId === vt.myTurnRunId &&
            shouldShowExecutionVisualReply({
              voiceMode: false,
              replyText: cleanReply,
              lastWrittenNoteText: vt.lastWrittenNoteText,
            })
          ) {
            await showSilentVisualFallbackNote(cleanReply, {
              keepExisting: vt.turnUsedAnnotateScreen,
              signal: vt.turnAbort.signal,
            });
          }
          return "break";
        }
        if (st.visualStreamer) {
          const shown = await st.visualStreamer.finish({ flushRemainder: false });
          if (shown) {
            vt.lastWrittenNoteText = vt.lastWrittenNoteText ? `${vt.lastWrittenNoteText}\n${shown}` : shown;
            vt.turnUsedAnnotateScreen = true;
          }
        }

        // Track consecutive identical single-tool repeats without stopping legitimate long tasks
        const stepToolSig = response.toolCalls
          .map((tc: ToolCall) => `${tc.name}:${JSON.stringify(tc.arguments ?? {})}`)
          .join("|");
        if (stepToolSig && stepToolSig === vt.repeatedToolSig) {
          vt.repeatedToolStreak += 1;
        } else {
          vt.repeatedToolSig = stepToolSig;
          vt.repeatedToolStreak = 1;
        }

        // Universal human beat-advance: before running any visible desktop action on a new step
        // (typing, screen writing/drawing, clicking, scrolling), naturally drop stale un-spoken
        // clauses from older beats while letting the currently playing short clause finish smoothly.
        if (response.toolCalls.some((tc: ToolCall) => isVisibleDesktopActionTool(tc.name))) {
          advanceBeatForStep("next_beat_batch_action");
        }


  Object.assign(st, { cleanReply, stepToolSig });
  return "ok";
}
