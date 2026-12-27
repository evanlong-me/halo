import { signal } from "nsh";
import { formatFriendlyError } from "../../../llm/protocol";
import { isVoiceInteractionMode } from "../../../llm/providers";
import { isLocalSpeakerActive, realtimeLiveActive, realtimeLiveMuted, realtimeLivePausedInfo, realtimeLiveStatus, realtimeSessionMode, syncLiveCursorState } from "../../live";
import { clearCursorActivitiesByPrefix, clearCursorActivity, flashCursorStatus, releaseSpatialCursorDwell, scheduleSpatialCursorDwellRelease } from "../../cursor/status";
import { setSessionDuration, updateAgent } from "../../memory/sessions";
import { playSfx } from "../../voice/sfx";
import { voiceNotice } from "../../voice";
import { logEvent } from "../../system/logger";
import { buildAbnormalDisconnectNotice } from "../prompt-builder";
import { appendTimeline, realtimeActionRunning, runtimeState } from "../state";
import type { RealtimeSessionCtx } from "./context";
import { createVoiceTurnCtx } from "./voice-turn-context";
import { setupVoiceTurnObservation } from "./voice-turn-setup";
import { prepareVoiceTurnStep } from "./voice-turn-prep";
import { prepareVoiceTurnStream } from "./voice-turn-stream";
import { executeVoiceTurnModelCall } from "./voice-turn-call";
import { handleVoiceTurnReply } from "./voice-turn-reply";
import { executeVoiceTurnTools } from "./voice-turn-tools";
import { settleVoiceTurnStep } from "./voice-turn-settle";

export function attachVoiceTurnRunner(ctx: RealtimeSessionCtx): void {
  const runVoiceTurn = async (
    spokenText: string,
    myTurnRunId: number,
    turnOpts?: { interruptedPivot?: boolean; coalesceReplace?: boolean },
  ) => {
    if (ctx.sessionAbort.signal.aborted || ctx.activeTurnRunId !== myTurnRunId) return;
    const vt = await createVoiceTurnCtx(ctx, spokenText, myTurnRunId, turnOpts);
    if (!vt) return;
    try {
      const ok = await setupVoiceTurnObservation(ctx, vt);
      if (!ok) return;
      for (let step = 0; ; step++) {
        if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== myTurnRunId) break;
        const st = await prepareVoiceTurnStep(ctx, vt, step);
        if (st === "break") break;
        if (st === "continue") continue;
        prepareVoiceTurnStream(ctx, vt, st);
        const callRes = await executeVoiceTurnModelCall(ctx, vt, st);
        if (callRes === "break") break;
        if (callRes === "continue") continue;
        const replyRes = await handleVoiceTurnReply(ctx, vt, st);
        if (replyRes === "break") break;
        if (replyRes === "continue") continue;
        const toolsRes = await executeVoiceTurnTools(ctx, vt, st);
        if (toolsRes === "break") break;
        if (toolsRes === "continue") continue;
        const settleRes = await settleVoiceTurnStep(ctx, vt, st);
        if (settleRes === "break") break;
      }
    } catch (err) {
      if (!vt.turnAbort.signal.aborted && !ctx.sessionAbort.signal.aborted && ctx.activeTurnRunId === vt.myTurnRunId) {
        vt.turnErrored = true;
        const msg = formatFriendlyError(err);
        const disconnectAlert = buildAbnormalDisconnectNotice(err);
        logEvent({
          level: "error",
          module: "session",
          event: "session.voice_turn_error",
          sessionId: ctx.callSessionId ?? ctx.traceSessionId,
          runId: ctx.callRunId,
          turnId: vt.voiceTurnId,
          mode: ctx.liveTraceMode,
          ok: false,
          durationMs: Date.now() - vt.turnStartedAt,
          msg: `Voice turn failed: ${msg}`,
          error: err,
        });
        if (ctx.callSessionId) {
          updateAgent(ctx.callSessionId, (prev) => ({
            ...prev,
            lastRunId: ctx.callRunId,
            lastErrorSummary: msg.slice(0, 220),
          }));
        }
        playSfx("error");
        appendTimeline({ kind: "system", title: "语音回复出错", detail: msg, ok: false });
        voiceNotice.set({ ok: false, text: msg });
        flashCursorStatus("语音回复出错");
        if (isVoiceInteractionMode()) {
          ctx.enqueueLiveSystemVoice(disconnectAlert.spoken);
        }
      }
    } finally {
      if (runtimeState.activeUnlockedToolGroups === ctx.liveUnlockedGroups) {
        runtimeState.activeUnlockedToolGroups = null;
        runtimeState.activeToolsetChangedFlag = false;
      }
      vt.stopVoiceTakeoverWatcher();
      vt.turnVisualSync?.stop();
      ctx.sessionAbort.signal.removeEventListener("abort", vt.onSessionAbort);
      const turnElapsedMs = Math.max(0, Date.now() - vt.turnStartedAt);
      if (ctx.callSessionId) {
        ctx.sessionActiveDurationMs += turnElapsedMs;
        setSessionDuration(ctx.callSessionId, ctx.sessionActiveDurationMs);
      } else {
        // Turn completed without producing a trajectory -> discard its pending usage
        ctx.pendingUsage.length = 0;
      }
      ctx.lastTurnCompletedAt = Date.now();
      ctx.lastTurnCompletedApp = runtimeState.lastFrontmostApp;
      if (ctx.activeTurnRunId === vt.myTurnRunId) {
        if (ctx.activeTurnAbort === vt.turnAbort) ctx.activeTurnAbort = null;
        if (vt.turnHandBus && ctx.activeTurnHandBus === vt.turnHandBus) {
          if (vt.turnAbort.signal.aborted || vt.voiceTakeoverPaused) {
            vt.turnHandBus.hardAbort("turn_ended");
          }
          ctx.activeTurnHandBus = null;
        }
        if (vt.turnSpeechScheduler && ctx.activeTurnScheduler === vt.turnSpeechScheduler) {
          if (vt.turnAbort.signal.aborted || vt.voiceTakeoverPaused) {
            vt.turnSpeechScheduler.cancelAll();
            ctx.activeTurnScheduler = null;
          } else {
            vt.turnSpeechScheduler.disposeWhenIdle();
          }
        }
        ctx.activeSpeech = null;
        ctx.isTurnBusy = false;
        ctx.isExecutingTools = false;
        ctx.activeStepIndex = 0;
        realtimeActionRunning.set(false);
        clearCursorActivity("fg_task");
        clearCursorActivitiesByPrefix("tool:");
        if (realtimeLiveActive()) {
          if (vt.voiceTakeoverPaused) {
            const pausedInfo = realtimeLivePausedInfo();
            realtimeLiveStatus.set(
              pausedInfo?.statusLabel || "已暂停（手动接管）· 说「继续」恢复",
            );
            syncLiveCursorState("paused", {
              label: pausedInfo?.cursorLabel || "已暂停 · 说「继续」恢复",
              keepDetached: false,
              force: true,
            });
          } else if (realtimeLiveMuted()) {
            realtimeLiveStatus.set("已静音");
            syncLiveCursorState("muted", { keepDetached: vt.turnUsedSpatialMouse });
          } else if (isLocalSpeakerActive()) {
            realtimeLiveStatus.set("说话中…");
            syncLiveCursorState("speaking", { keepDetached: vt.turnUsedSpatialMouse });
          } else if (realtimeSessionMode() === "ptt") {
            realtimeLiveStatus.set("松手待命");
            syncLiveCursorState("ptt_standby");
          } else {
            realtimeLiveStatus.set("聆听中…");
            syncLiveCursorState("listening", { keepDetached: vt.turnUsedSpatialMouse });
          }
          if (realtimeSessionMode() === "ptt" && !vt.voiceTakeoverPaused) {
            ctx.schedulePttAutoCloseIfIdle(vt.turnErrored ? "turn_error" : "turn_completed");
          }
        }
        // Keep the simulated pointer stably parked for 4s after spatial actions (or until user
        // moves physical mouse) so hover controls/progress bars stay open & follow-ups stay seamless.
        if (vt.turnUsedSpatialMouse && !vt.turnAbort.signal.aborted) {
          scheduleSpatialCursorDwellRelease(4000);
        } else if (vt.turnAbort.signal.aborted) {
          releaseSpatialCursorDwell({ force: true });
        }
      }
    }
  };
  ctx.hooks.runVoiceTurn = runVoiceTurn;
}
