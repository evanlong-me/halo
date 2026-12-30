import { signal } from "nsh";
import { callModel } from "../../../../llm/protocol";
import { resolveEffectiveBaseUrl } from "../../../../llm/providers";
import { isLocalSpeechBusy, realtimeLiveStatus, syncLiveCursorState } from "../../../live";
import { setCursorStatus } from "../../../cursor/coords";
import { ExecutionVisualNoteStreamer } from "../../../cursor/visual-streamer";
import { buildSplitSystemPrompt, compactConversationIfNeeded, isContextOverflowError } from "../../../memory/context";
import { recordSessionTokenUsage } from "../../../memory/sessions";
import { logEvent } from "../../../system/logger";
import { schedulePersistContinuousConversation } from "../../conversation-store";
import { buildPlanProgressLabel, friendlyToolStatus } from "../../prompt-builder";
import { liveTaskPlan, runtimeState } from "../../state";
import { isVisibleDesktopActionTool } from "../../tool-policy";
import type { RealtimeSessionCtx } from "../context";
import type { VoiceTurnCtx } from "./context";

export async function executeVoiceTurnModelCall(
  ctx: RealtimeSessionCtx,
  vt: VoiceTurnCtx,
  st: any,
): Promise<"ok" | "break" | "continue"> {
  const {
    step, stepBeatId, baseSystemPrompt, compacted, stepExecutionMode,
    stepSpeedChoice, livePromptCacheKey, liveSplitPrompt, stepAbort,
    onTurnAbortForStep, createStepSpeech,
    voiceActionQueue, clearSlowThinkTimers, liveSpecCursor,
  } = st;
  let {
    response, liveLlmStartedAt, liveLlmFirstDeltaAt, liveLlmCompacted,
    speech, getStreamingId, beatRecord,
  } = st;
  let visualStreamer: ExecutionVisualNoteStreamer | null = stepExecutionMode
    ? new ExecutionVisualNoteStreamer({
        signal: stepAbort.signal,
        keepExisting: vt.turnUsedAnnotateScreen,
      })
    : null;
  st.visualStreamer = visualStreamer;
        try {
          response = await callModel({
            preset: ctx.preset,
            creds: ctx.creds,
            systemPrompt: liveSplitPrompt.staticPrefix,
            systemPromptDynamic: liveSplitPrompt.dynamicTail || undefined,
            promptCacheKey: livePromptCacheKey,
            messages: runtimeState.liveMessages,
            tools: ctx.tools,
            thinkingLevelOverride: vt.liveThinkingLevel,
            liveVoiceMode: !stepExecutionMode,
            signal: stepAbort.signal,
            onFirstByteRetry: (attempt, timeoutMs) => {
              if (stepAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return;
              logEvent({
                level: "warn",
                module: "llm",
                event: "llm.first_byte_retry",
                sessionId: ctx.callSessionId ?? ctx.traceSessionId,
                runId: ctx.callRunId,
                turnId: vt.voiceTurnId,
                step,
                mode: ctx.liveTraceMode,
                ok: false,
                durationMs: Date.now() - liveLlmStartedAt,
                msg: `Live LLM stalled ${Math.round(timeoutMs / 1000)}s before first byte; re-dialing (attempt ${attempt})`,
                data: { provider: ctx.preset.id, model: ctx.activeModelName, attempt, timeoutMs },
              });
              realtimeLiveStatus.set("重连思考中…");
              syncLiveCursorState("thinking", {
                label: "重连思考中…",
                keepDetached: vt.turnUsedSpatialMouse,
              });
            },
            onTextDelta: (delta) => {
              if (stepAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return;
              clearSlowThinkTimers();
              if (!liveLlmFirstDeltaAt) liveLlmFirstDeltaAt = Date.now();
              speech.pushDelta(delta);
              visualStreamer?.pushDelta(delta);
            },
            onToolCallStart: (toolName) => {
              if (stepAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return;
              clearSlowThinkTimers();
              if (!liveLlmFirstDeltaAt) liveLlmFirstDeltaAt = Date.now();
              speech.markToolCallStarted(toolName);
              visualStreamer?.markToolCallStarted(toolName);
              // Keep the calm "说话中…" status while Halo is still narrating before a visible
              // desktop action, instead of flashing a premature "点击/快捷键" spinner mid-sentence.
              if (
                isVisibleDesktopActionTool(toolName) &&
                (speech.hasEnqueuedSpeech() || isLocalSpeechBusy())
              ) {
                return;
              }
              const label = friendlyToolStatus(toolName);
              realtimeLiveStatus.set(label);
              setCursorStatus(label, undefined, "spinner", undefined, {
                keepDetached: vt.turnUsedSpatialMouse,
              });
            },
            onToolCallDelta: (toolName, partialArgsJson, index) => {
              if (stepAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return;
              liveSpecCursor.onToolCallDelta(toolName, partialArgsJson, index);
            },
            onToolCallReady: (tc) => {
              if (stepAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return;
              clearSlowThinkTimers();
              if (!liveLlmFirstDeltaAt) liveLlmFirstDeltaAt = Date.now();
              liveSpecCursor.dispose();
              voiceActionQueue.enqueueFromStream(tc);
            },
          });
        } catch (callErr) {
          liveSpecCursor.dispose();
          voiceActionQueue.haltPending();
          if (
            vt.voiceTakeoverPaused ||
            stepAbort.signal.reason === "human_takeover" ||
            vt.turnAbort.signal.reason === "human_takeover"
          ) {
            speech.cancel();
            visualStreamer?.cancel();
            if (ctx.activeSpeech === speech) ctx.activeSpeech = null;
            vt.pauseVoiceTurnForTakeover();
            return "break";
          }
          // Explicit steering interrupted the in-flight LLM stream: keep task & plan intact and
          // immediately loop to consume `liveTurnSteers` with a fresh screen observation!
          if (
            !vt.turnAbort.signal.aborted &&
            stepAbort.signal.aborted &&
            stepAbort.signal.reason === "steered" &&
            ctx.activeTurnRunId === vt.myTurnRunId
          ) {
            speech.cancel();
            visualStreamer?.cancel();
            if (ctx.activeSpeech === speech) ctx.activeSpeech = null;
            return "continue";
          }
          if (
            !stepAbort.signal.aborted &&
            ctx.activeTurnRunId === vt.myTurnRunId &&
            isContextOverflowError(callErr)
          ) {
            liveLlmCompacted = true;
            logEvent({
              level: "warn",
              module: "llm",
              event: "llm.context_overflow_retry",
              sessionId: ctx.callSessionId ?? ctx.traceSessionId,
              runId: ctx.callRunId,
              turnId: vt.voiceTurnId,
              step,
              mode: ctx.liveTraceMode,
              msg: `Live context overflow on ${ctx.activeModelName || ctx.preset.id}; compacting`,
            });
            realtimeLiveStatus.set("整理上下文…");
            syncLiveCursorState("thinking", {
              label: "整理上下文…",
              keepDetached: vt.turnUsedSpatialMouse,
            });
            const forced = await compactConversationIfNeeded({
              preset: ctx.preset,
              creds: ctx.creds,
              baseSystemPrompt,
              messages: runtimeState.liveMessages,
              existingSummary: runtimeState.liveMemorySummary,
              compactedCount: runtimeState.liveCompactedCount,
              originalGoal: ctx.liveVoiceOriginalGoal,
              plan: liveTaskPlan(),
              signal: stepAbort.signal,
              force: true,
              compactionTimeoutMs: 7_000,
            });
            if (forced.usage) {
              if (ctx.callSessionId) {
                recordSessionTokenUsage(ctx.callSessionId, forced.usage, ctx.activeModelName, {
                  baseUrl: resolveEffectiveBaseUrl(ctx.preset, ctx.creds),
                  defaultBaseUrl: ctx.preset.defaultBaseUrl,
                  providerId: ctx.preset.id,
                });
              } else {
                ctx.pendingUsage.push({ usage: forced.usage, model: ctx.activeModelName });
              }
            }
            if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return "break";
            if (stepAbort.signal.aborted && stepAbort.signal.reason === "steered") {
              speech.cancel();
              visualStreamer?.cancel();
              if (ctx.activeSpeech === speech) ctx.activeSpeech = null;
              return "continue";
            }
            runtimeState.liveMessages = forced.messages;
            runtimeState.liveMemorySummary = forced.memorySummary;
            runtimeState.liveCompactedCount = forced.compactedCount;
            schedulePersistContinuousConversation();
            syncLiveCursorState("thinking", {
              label: buildPlanProgressLabel("思考中…"),
              keepDetached: vt.turnUsedSpatialMouse,
            });
            const retryBundle = createStepSpeech();
            speech = retryBundle.speech;
            getStreamingId = retryBundle.getStreamingId;
            beatRecord = retryBundle.beatRecord;
            ctx.activeSpeech = speech;
            visualStreamer = stepExecutionMode
              ? new ExecutionVisualNoteStreamer({
                  signal: stepAbort.signal,
                  keepExisting: vt.turnUsedAnnotateScreen,
                })
              : null;
            st.visualStreamer = visualStreamer;
            const retryVoiceSplit = buildSplitSystemPrompt(
              vt.cachedPromptParts.staticPrefix,
              runtimeState.liveMemorySummary,
              {
                originalGoal: ctx.liveVoiceOriginalGoal,
                plan: liveTaskPlan(),
                extraDynamicSections: vt.cachedPromptParts.dynamicSections,
              },
            );
            response = await callModel({
              preset: ctx.preset,
              creds: ctx.creds,
              systemPrompt: retryVoiceSplit.staticPrefix,
              systemPromptDynamic: retryVoiceSplit.dynamicTail,
              messages: runtimeState.liveMessages,
              tools: ctx.tools,
              thinkingLevelOverride: vt.liveThinkingLevel,
              signal: stepAbort.signal,
              onTextDelta: (delta) => {
                if (stepAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return;
                speech.pushDelta(delta);
                visualStreamer?.pushDelta(delta);
              },
              onToolCallStart: (toolName) => {
                if (stepAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return;
                speech.markToolCallStarted(toolName);
                visualStreamer?.markToolCallStarted(toolName);
                const label = friendlyToolStatus(toolName);
                realtimeLiveStatus.set(label);
                setCursorStatus(label, undefined, "spinner", undefined, {
                  keepDetached: vt.turnUsedSpatialMouse,
                });
              },
            });
          } else {
            visualStreamer?.cancel();
            if (!stepAbort.signal.aborted) {
              logEvent({
                level: "error",
                module: "llm",
                event: "llm.call_error",
                sessionId: ctx.callSessionId ?? ctx.traceSessionId,
                runId: ctx.callRunId,
                turnId: vt.voiceTurnId,
                step,
                mode: ctx.liveTraceMode,
                ok: false,
                durationMs: Date.now() - liveLlmStartedAt,
                msg: `Live model call failed (${ctx.preset.id}/${ctx.activeModelName})`,
                data: { provider: ctx.preset.id, model: ctx.activeModelName, thinkingLevel: vt.liveThinkingLevel },
                error: callErr,
              });
            }
            throw callErr;
          }
        } finally {
          clearSlowThinkTimers();
          vt.turnAbort.signal.removeEventListener("abort", onTurnAbortForStep);
          if (ctx.activeStepAbort === stepAbort) ctx.activeStepAbort = null;
        }

  Object.assign(st, {
    response, liveLlmStartedAt, liveLlmFirstDeltaAt, liveLlmCompacted,
    speech, getStreamingId, beatRecord, visualStreamer,
  });
  return "ok";
}
