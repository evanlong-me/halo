import { signal } from "nsh";
import { type ChatMessage } from "../../../../llm/protocol";
import { settings } from "../../../../llm/providers";
import { Native } from "../../../../native";
import { SpeculativeCursorController } from "../../../cursor/speculative";
import { isLocalSpeakerActive, isLocalSpeechBusy, LocalSpeechPipeline, realtimeLiveStatus, resetLiveCursorStateCache, syncLiveCursorState } from "../../../live";
import { resolveTargetCoords, triggerCursorPointFromTag } from "../../../cursor/coords";
import { StreamingActionQueue } from "../../../tools/action-queue";
import { setSessionDuration } from "../../../memory/sessions";
import { isSubstantiveActionTool } from "../../../memory/flow";
import { assessToolRisk } from "../../action-guard";
import { buildPlanProgressLabel, resolveEffectiveActionSpeed } from "../../prompt-builder";
import { type ToolExecOutcome, appendTimeline, realtimeActionRunning, updateTimelineTitle } from "../../state";
import { canStreamExecuteVoiceTool, isConcurrentSafeTool, isVisibleDesktopActionTool } from "../../tool-policy";
import type { RealtimeSessionCtx } from "../context";
import type { VoiceTurnCtx } from "./context";

export function prepareVoiceTurnStream(
  ctx: RealtimeSessionCtx,
  vt: VoiceTurnCtx,
  st: any,
): void {
  const {
    step, stepBeatId, advanceBeatForStep, executeVoiceToolWithVisualSync,
    stepExecutionMode, stepSpeedChoice, stepAbort,
  } = st;
        // Avoid flashing "思考中…" on every fast continuous step; only show it if an LLM call
        // genuinely takes >420ms before the first text or tool delta arrives.
        let slowThinkHintTimer: ReturnType<typeof setTimeout> | null = null;
        if (step > 0 && !isLocalSpeakerActive()) {
          const planHint = buildPlanProgressLabel("继续推进…");
          slowThinkHintTimer = setTimeout(() => {
            slowThinkHintTimer = null;
            if (!stepAbort.signal.aborted && ctx.activeTurnRunId === vt.myTurnRunId && !ctx.isExecutingTools) {
              realtimeLiveStatus.set(planHint);
              syncLiveCursorState("thinking", { label: planHint, keepDetached: vt.turnUsedSpatialMouse });
            }
          }, 420);
        }

        const createStepSpeech = () => {
          let streamingAssistantId: string | null = null;
          const beatRecord = {
            timelineId: null as string | null,
            convMsgRef: null as Extract<ChatMessage, { role: "assistant" }> | null,
            hasToolCalls: false,
          };
          vt.stepBeatRecords.set(stepBeatId, beatRecord);
          // Settled thought-speech-action cadence (`speak_first` default):
          // streams spoken clauses immediately as tokens arrive while holding visible desktop
          // actions until cloud streaming settles and active speech lands cleanly (unless the
          // model explicitly emits `[TIMING:visual_first]` or `[TIMING:act_first]`).
          const speech = new LocalSpeechPipeline({
            turnGen: ctx.activeSharedTurnGen,
            stepIndex: step,
            beatId: stepBeatId,
            scheduler: vt.turnSpeechSchedulerLocal,
            defaultDroppable: false,
            contextHint: vt.spokenText,
            initialTimingMode: "speak_first",
            deferPrematureCompletion: ctx.tools.length > 0,
            isSpeakerActive: isLocalSpeakerActive,
            onFirstClause: () => {
              advanceBeatForStep("next_beat_speech");
            },
            onClauseSuperseded: ({ beatId, dispatchedText }) => {
              const rec = vt.stepBeatRecords.get(beatId);
              if (!rec || !rec.hasToolCalls) return;
              const actual = dispatchedText.trim();
              if (rec.timelineId && actual) {
                updateTimelineTitle(rec.timelineId, actual);
              }
              if (rec.convMsgRef) {
                rec.convMsgRef.text = actual
                  ? `${actual} [后续过场口播已随新动作自然收口]`
                  : "[本步过场口播已随新动作自然收口]";
              }
            },
            onDisplayText: (display) => {
              if (stepAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return;
              if (!streamingAssistantId) {
                streamingAssistantId = appendTimeline({ kind: "assistant", title: display });
              } else {
                updateTimelineTitle(streamingAssistantId, display);
              }
              beatRecord.timelineId = streamingAssistantId;
            },
            onPoint: (point) => {
              if (stepAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return;
              resetLiveCursorStateCache();
              const sid = ctx.ensureVoiceTrajectory();
              triggerCursorPointFromTag(point, undefined, sid, "normalized");
              setSessionDuration(sid, vt.getLiveSessionDurationMs());
            },
            onSpeakingStart: () => {
              if (!stepAbort.signal.aborted && ctx.activeTurnRunId === vt.myTurnRunId) {
                // Mark that speech was accepted; actual "说话中… / 正在说话…" UI & cursor state is
                // driven by real CoreAudio playback (`poll.speaking`), never faked before sound starts.
                ctx.turnHasSpokenOrActed = true;
              }
            },
          });
          return { speech, getStreamingId: () => streamingAssistantId, beatRecord };
        };

        let { speech, getStreamingId, beatRecord } = createStepSpeech();
        ctx.activeSpeech = speech;

        let response;
        const liveLlmStartedAt = Date.now();
        let liveLlmFirstDeltaAt = 0;
        let liveLlmCompacted = false;

        // Streaming ActionQueue in Realtime Voice Mode:
        // Only allows non-visible bookkeeping tools to overlap SSE streaming; all visible desktop
        // actions wait until cloud thinking settles and `decidePreToolSpeechGate` confirms speech
        // has landed cleanly so hands never jump ahead of the mouth.
        let voiceStreamSawReadOnly = false;
        const voiceActionQueue = new StreamingActionQueue<ToolExecOutcome>({
          signal: stepAbort.signal,
          canStreamExecute: (tc) => {
            if (isConcurrentSafeTool(tc.name)) {
              voiceStreamSawReadOnly = true;
              return false;
            }
            return canStreamExecuteVoiceTool({
              toolCall: tc,
              sawReadOnlyInStream: voiceStreamSawReadOnly,
              hasLiveTurnSteers: ctx.liveTurnSteers.length > 0,
              requiresConfirmation: assessToolRisk(tc.name, tc.arguments).requiresConfirmation,
              executionMode: stepExecutionMode,
            });
          },
          executor: async (tc) => {
            if (isVisibleDesktopActionTool(tc.name)) {
              advanceBeatForStep("next_beat_stream_action");
            }
            ctx.isExecutingTools = true;
            ctx.turnHasSpokenOrActed = true;
            realtimeActionRunning.set(true);
            if (isSubstantiveActionTool(tc.name)) {
              ctx.ensureVoiceTrajectory();
            }
            return await executeVoiceToolWithVisualSync(tc, () => voiceActionQueue.haltPending());
          },
        });

        const clearSlowThinkTimers = () => {
          if (slowThinkHintTimer) {
            clearTimeout(slowThinkHintTimer);
            slowThinkHintTimer = null;
          }
        };

        const liveSpecCursor = new SpeculativeCursorController({
          canPreMove: () =>
            !stepAbort.signal.aborted &&
            !vt.turnAbort.signal.aborted &&
            !vt.voiceTakeoverPaused &&
            ctx.activeTurnRunId === vt.myTurnRunId &&
            (stepExecutionMode || (!isLocalSpeechBusy() && !speech.hasEnqueuedSpeech())) &&
            !voiceActionQueue.hasStreamedActions,
          performPreMove: async (target) => {
            const resolved = resolveTargetCoords({
              x: target.x,
              y: target.y,
              coordinateSpace: target.coordinateSpace,
              screen: target.screen,
            });
            const useLogical = resolved.coordinateSpace !== "image";
            await Native.mouseAction({
              action: "move",
              x: resolved.coordinateSpace === "image" ? target.x : resolved.logicalX,
              y: resolved.coordinateSpace === "image" ? target.y : resolved.logicalY,
              coordinateSpace: useLogical ? "logical" : "image",
              imageWidth: !useLogical ? resolved.screenMeta?.imageWidth : undefined,
              imageHeight: !useLogical ? resolved.screenMeta?.imageHeight : undefined,
              logicalOriginX: !useLogical ? resolved.screenMeta?.logicalOriginX : undefined,
              logicalOriginY: !useLogical ? resolved.screenMeta?.logicalOriginY : undefined,
              logicalWidth: !useLogical ? resolved.screenMeta?.logicalWidth : undefined,
              logicalHeight: !useLogical ? resolved.screenMeta?.logicalHeight : undefined,
              speed: resolveEffectiveActionSpeed(),
              skipAxProbe: true,
            });
          },
        });


  Object.assign(st, {
    createStepSpeech,
    speech,
    getStreamingId,
    beatRecord,
    response,
    liveLlmStartedAt,
    liveLlmFirstDeltaAt,
    liveLlmCompacted,
    voiceActionQueue,
    clearSlowThinkTimers,
    liveSpecCursor,
  });
}
