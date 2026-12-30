import { signal } from "nsh";
import { getDecisionProvider } from "../../../../llm/providers";
import { Native } from "../../../../native";
import { judgePostActionVisualOutcome } from "../../../decision/router";
import { formatLiveVideoStreamTelemetry, isLocalSpeakerActive, realtimeLiveMuted, syncLiveCursorState } from "../../../live";
import { clearCursorActivitiesByPrefix, clearCursorActivity } from "../../../cursor/status";
import { setCursorStatus } from "../../../cursor/coords";
import { grabLiveSharedScreenFrame, shouldDedupeLiveScreenFrame } from "../../capture";
import { buildGuiTraceEntry, buildPlanProgressLabel, recordGuiTraceAsync } from "../../prompt-builder";
import { realtimeActionRunning, runtimeState } from "../../state";
import type { RealtimeSessionCtx } from "../context";
import type { VoiceTurnCtx } from "./context";

export async function settleVoiceTurnStep(
  ctx: RealtimeSessionCtx,
  vt: VoiceTurnCtx,
  st: any,
): Promise<"ok" | "break" | "continue"> {
  const {
    step, stepBeatId, stepExecutionMode, stepSpeedChoice, response,
    ranGuiMutation, ranHoverTool, ranAppLaunchTool, voiceRanSweepWithImage,
    batchGuiTrace, batchGuiOk, frontmostBeforeBatch, stepToolSig,
  } = st;
        // Event-driven post-action freshness barrier (zero hardcoded fixed sleep):
        //  - After GUI mutations: returns settled high-clarity SCStream frame + change telemetry.
        //  - After non-GUI-mutation tools (mouse_move, wait, run_shell, get_ui_tree, etc.): runs
        //    a fast change-driven live check and pushes the latest real-time frame whenever the
        //    screen actually changed, so the model never operates on stale visuals.
        if (
          ranGuiMutation &&
          !voiceRanSweepWithImage &&
          ctx.effectiveVision &&
          !vt.turnAbort.signal.aborted &&
          ctx.activeTurnRunId === vt.myTurnRunId
        ) {
          setCursorStatus("同步画面…", undefined, "spinner", undefined, {
            keepDetached: vt.turnUsedSpatialMouse,
          });
          const freshFrame = await grabLiveSharedScreenFrame({
            requireFreshAfterAction: true,
            freshWaitBudgetMs: ranAppLaunchTool
              ? stepExecutionMode
                ? 520
                : 780
              : stepExecutionMode
                ? 220
                : 380,
            liveVoiceFast: true,
          });
          if (freshFrame?.frameHash) ctx.lastFedFrameHash = freshFrame.frameHash;
          if (freshFrame?.frontmostApp) ctx.lastFedFrontmostApp = freshFrame.frontmostApp;
          if (freshFrame) {
            vt.turnVisualSyncLocal?.onFrameAnchored(freshFrame.frontmostApp, freshFrame.streamSeq);
          }
          if (batchGuiTrace) {
            recordGuiTraceAsync(
              buildGuiTraceEntry({
                mode: "live",
                turnId: vt.myTurnRunId,
                step,
                ok: batchGuiOk,
                ...batchGuiTrace,
                frontmostBefore: frontmostBeforeBatch || undefined,
                frontmostAfter: freshFrame?.frontmostApp || runtimeState.lastFrontmostApp || undefined,
                frameSource: freshFrame?.frameSource,
                frameAgeMs: freshFrame?.frameAgeMs,
                captureMs: freshFrame?.captureMs,
                frameHash: freshFrame?.frameHash,
                screenChanged: freshFrame?.screenChanged,
                roiChanged: freshFrame?.roiChanged,
              }),
              {
                sessionId: ctx.callSessionId ?? ctx.traceSessionId,
                runId: ctx.callRunId,
                turnId: vt.voiceTurnId,
              },
            );
          }
          if (
            freshFrame &&
            !vt.turnAbort.signal.aborted &&
            ctx.activeTurnRunId === vt.myTurnRunId &&
            runtimeState.liveMessages.length > 0
          ) {
            const frontmostChanged =
              Boolean(freshFrame.frontmostApp) &&
              Boolean(frontmostBeforeBatch) &&
              freshFrame.frontmostApp !== frontmostBeforeBatch;
            const effectivelyChanged =
              freshFrame.screenChanged || freshFrame.roiChanged || frontmostChanged;
            if (effectivelyChanged) {
              vt.repeatedToolStreak = 0;
            }
            vt.voiceInputGuard.annotateLatestScreenChange(effectivelyChanged);
            vt.turnDualSpeed.recordStepOutcome({
              ranGuiMutation: true,
              screenChanged: effectivelyChanged,
              hadToolError: !batchGuiOk,
              toolSignature: stepToolSig,
            });
            if (stepExecutionMode && getDecisionProvider().configured && !vt.turnAbort.signal.aborted) {
              void (async () => {
                const pulse = await Native.screenStreamPulse().catch(() => null);
                const verdict = await judgePostActionVisualOutcome({
                  sessionId: ctx.callSessionId ?? ctx.traceSessionId,
                  goal: ctx.liveVoiceOriginalGoal || vt.spokenText,
                  toolName: batchGuiTrace?.tool || "gui_action",
                  toolSummary: batchGuiTrace?.label || batchGuiTrace?.tool || "desktop action",
                  pulse,
                  signal: vt.turnAbort.signal,
                }).catch(() => null);
                if (verdict?.confident) {
                  vt.turnDualSpeed.applyDecisionVisualVerdict(verdict.verdict);
                }
              })();
            }

            const lastIdx = runtimeState.liveMessages.length - 1;
            const lastMsg = runtimeState.liveMessages[lastIdx];
            if (lastMsg && lastMsg.role === "tool") {
              const voiceRuntimeNote = vt.voiceInputGuard.formatTemporalContext({
                frontmostApp: freshFrame.frontmostApp || runtimeState.lastFrontmostApp,
                frontmostWindow: freshFrame.frontmostWindow,
                cursorX: runtimeState.lastCursorPos?.x,
                cursorY: runtimeState.lastCursorPos?.y,
                frameAgeMs: freshFrame.frameAgeMs,
                frameSource: freshFrame.frameSource,
                runStartedAtMs: vt.turnStartedAt,
              });
              const shiftNote = vt.turnVisualSyncLocal?.consumePendingShiftNote();
              const streamNote = formatLiveVideoStreamTelemetry({
                motionActive: freshFrame.motionActive,
                quietMs: freshFrame.quietMs,
                lastChangeRatio: freshFrame.lastChangeRatio,
                externalShiftNote: shiftNote,
              });
              runtimeState.liveMessages[lastIdx] = {
                ...lastMsg,
                content: `${lastMsg.content}\n[Live screen frame: ${freshFrame.metaLine}]${streamNote ? `\n${streamNote}` : ""}\n${voiceRuntimeNote}`,
                images: freshFrame.images,
              };
              ctx.pruneOldScreenImages();
            }
          }
        } else if (
          !ranGuiMutation &&
          ctx.effectiveVision &&
          !vt.turnAbort.signal.aborted &&
          ctx.activeTurnRunId === vt.myTurnRunId &&
          runtimeState.liveMessages.length > 0
        ) {
          const lastIdx = runtimeState.liveMessages.length - 1;
          const lastMsg = runtimeState.liveMessages[lastIdx];
          const batchAlreadyHasImage =
            lastMsg?.role === "tool" && Array.isArray(lastMsg.images) && lastMsg.images.length > 0;
          if (lastMsg && lastMsg.role === "tool" && !batchAlreadyHasImage) {
            const deltaFrame = await grabLiveSharedScreenFrame({
              maxFrameAgeMs: ranHoverTool ? undefined : 350,
              requireFreshAfterAction: ranHoverTool,
              freshWaitBudgetMs: ranHoverTool ? 280 : undefined,
              liveVoiceFast: true,
            });
            if (
              deltaFrame &&
              deltaFrame.images.length > 0 &&
              !vt.turnAbort.signal.aborted &&
              ctx.activeTurnRunId === vt.myTurnRunId
            ) {
              vt.turnDualSpeed.recordStepOutcome({
                ranGuiMutation: false,
                hadToolError: !batchGuiOk,
                toolSignature: stepToolSig,
              });
              const historyHasImage = runtimeState.liveMessages.some(
                (m) => m.role !== "assistant" && Array.isArray(m.images) && m.images.length > 0,
              );
              const canDedupe =
                !ranHoverTool &&
                shouldDedupeLiveScreenFrame({
                  prevFrameHash: ctx.lastFedFrameHash,
                  prevFrontmostApp: ctx.lastFedFrontmostApp,
                  nextFrameHash: deltaFrame.frameHash,
                  nextFrontmostApp: deltaFrame.frontmostApp,
                  forceIncludeImage: false,
                  historyHasImage,
                });
              if (deltaFrame.frameHash) ctx.lastFedFrameHash = deltaFrame.frameHash;
              if (deltaFrame.frontmostApp) ctx.lastFedFrontmostApp = deltaFrame.frontmostApp;
              vt.turnVisualSyncLocal?.onFrameAnchored(deltaFrame.frontmostApp, deltaFrame.streamSeq);
              const shiftNote = vt.turnVisualSyncLocal?.consumePendingShiftNote();
              const streamNote = formatLiveVideoStreamTelemetry({
                motionActive: deltaFrame.motionActive,
                quietMs: deltaFrame.quietMs,
                lastChangeRatio: deltaFrame.lastChangeRatio,
                externalShiftNote: shiftNote,
              });
              const frameSuffix = canDedupe ? " [screen unchanged; reusing prior live frame]" : "";
              runtimeState.liveMessages[lastIdx] = {
                ...lastMsg,
                content: `${lastMsg.content}\n[Live screen frame: ${deltaFrame.metaLine}${frameSuffix}]${streamNote ? `\n${streamNote}` : ""}`,
                ...(canDedupe ? {} : { images: deltaFrame.images }),
              };
              if (!canDedupe) {
                ctx.pruneOldScreenImages();
              }
            }
          }
        }

        if (ctx.activeTurnRunId === vt.myTurnRunId) {
          ctx.isExecutingTools = false;
          realtimeActionRunning.set(false);
          clearCursorActivity("fg_task");
          clearCursorActivitiesByPrefix("tool:");
          if (isLocalSpeakerActive() && !realtimeLiveMuted()) {
            syncLiveCursorState("speaking", { keepDetached: vt.turnUsedSpatialMouse });
          } else {
            syncLiveCursorState("thinking", {
              label: buildPlanProgressLabel("思考中…"),
              keepDetached: vt.turnUsedSpatialMouse,
            });
          }
        }

  return "ok";
}
