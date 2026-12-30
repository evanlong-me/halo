import { signal } from "nsh";
import { type ChatMessage } from "../../../../llm/protocol";
import { getDecisionProvider, isVoiceInteractionMode, settings } from "../../../../llm/providers";
import { Native } from "../../../../native";
import { judgeTurnExecutionLane } from "../../../decision/router";
import { classifyExecutionPromptLane, DualSpeedExecutionController } from "../../../decision/dual-speed";
import { LiveSpeechBeatScheduler, LiveVisualSyncController } from "../../../live";
import { setCursorCircleHoldActive } from "../../../cursor/status";
import { InputGuard } from "../../../cursor/input-guard";
import { HandMotorBus } from "../../../cursor/hand-bus";
import { getToolsForMode } from "../../../tools/catalog";
import { buildTrajectoryHintForPrompt } from "../../../memory/sessions";
import { workspaceContextVersion } from "../../../memory/live-sync";
import { captureLiveSharedScreenMessage, isExplicitScreenQuery } from "../../capture";
import { annotateInterruptedAssistantHistory, formatTurnContextAnchor } from "../../conversation-store";
import { buildSystemPrompt, buildSystemPromptParts, buildTurnRecallContext } from "../../prompt-builder";
import { runtimeState } from "../../state";
import type { RealtimeSessionCtx } from "../context";
import type { VoiceTurnCtx } from "./context";

export async function setupVoiceTurnObservation(
  ctx: RealtimeSessionCtx,
  vt: VoiceTurnCtx,
): Promise<boolean> {
      ctx.refreshLiveControlProvider();
      if (vt.turnOpts?.coalesceReplace && ctx.lastPushedUserMsgRef) {
        const dupIdx = runtimeState.liveMessages.lastIndexOf(ctx.lastPushedUserMsgRef);
        if (dupIdx >= 0) {
          runtimeState.liveMessages.splice(dupIdx, 1);
        }
        ctx.lastPushedUserMsgRef = null;
      }
      vt.interruptedSnippet = ctx.lastInterruptedAssistantSnippet;
      ctx.lastInterruptedAssistantSnippet = null;
      if (vt.interruptedSnippet || vt.turnOpts?.interruptedPivot) {
        runtimeState.liveMessages = annotateInterruptedAssistantHistory(runtimeState.liveMessages, vt.interruptedSnippet);
      }
      vt.turnAnchor = formatTurnContextAnchor(runtimeState.lastFrontmostApp);
      vt.turnGoalHint = ctx.liveVoiceOriginalGoal || vt.spokenText;
      vt.turnInitialExecMode = !isVoiceInteractionMode();
      vt.execTrajectoryHint = buildTurnRecallContext(vt.turnGoalHint, ctx.callSessionId);
      vt.promptBody = vt.resumingPausedVoiceTask && vt.pausedSnapshot
        ? `[恢复执行] 用户刚刚手动接管操作并已忙完，现在说「${vt.spokenText}」要求继续原任务「${vt.pausedSnapshot.goal}」。请结合当前最新屏幕状态与未完成计划接着往下做，不要重复已完成的步骤。`
        : vt.turnOpts?.interruptedPivot || vt.interruptedSnippet
          ? `${vt.turnAnchor} User interrupted you and switched direction (voice): ${vt.spokenText}`
          : `${vt.turnAnchor} User says (voice): ${vt.spokenText}`;
      vt.promptPrefix = vt.execTrajectoryHint ? `${vt.promptBody}\n\n${vt.execTrajectoryHint}` : vt.promptBody;
      vt.turnDualSpeed = new DualSpeedExecutionController({
        initialLane: classifyExecutionPromptLane(vt.turnGoalHint),
      });
      runtimeState.activeUnlockedToolGroups = ctx.liveUnlockedGroups;
      runtimeState.activeToolsetChangedFlag = false;
      const historyHasImage = runtimeState.liveMessages.some(
        (m) => m.role !== "assistant" && Array.isArray(m.images) && m.images.length > 0,
      );
      // Run Turn-1 Decision Model lane routing IN PARALLEL with SCStream frame grab (0ms extra stall!)
      const [obsRes, turnLaneDecision] = await Promise.all([
        captureLiveSharedScreenMessage(vt.promptPrefix, {
          maxFrameAgeMs: 300,
          prevFrameHash: ctx.lastFedFrameHash,
          prevFrontmostApp: ctx.lastFedFrontmostApp,
          forceIncludeImage:
            isExplicitScreenQuery(vt.spokenText) || Boolean(vt.resumingPausedVoiceTask),
          historyHasImage,
        }),
        vt.turnInitialExecMode && getDecisionProvider().configured
          ? judgeTurnExecutionLane({
              sessionId: ctx.callSessionId ?? ctx.traceSessionId,
              goal: vt.turnGoalHint,
              frontmostApp: runtimeState.lastFrontmostApp,
              signal: vt.turnAbort.signal,
            }).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (turnLaneDecision?.confident) {
        vt.turnDualSpeed.applyDecisionLaneVerdict(turnLaneDecision.lane);
      }
      if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return false;
      if (obsRes.frameHash) ctx.lastFedFrameHash = obsRes.frameHash;
      if (obsRes.frontmostApp) ctx.lastFedFrontmostApp = obsRes.frontmostApp;
      runtimeState.liveMessages.push(obsRes.msg);
      ctx.lastPushedUserMsgRef = obsRes.msg;
      ctx.pruneOldScreenImages();

      ctx.tools = ctx.buildLiveTools(vt.turnGoalHint, !vt.turnInitialExecMode);
      ctx.lastLiveToolsContextVersion = workspaceContextVersion();

      vt.liveThinkingLevel = ctx.thinkingLevel;
      vt.compactionRefineSeq = 0;
      vt.repeatedToolSig = "";
      vt.repeatedToolStreak = 0;
      vt.cachedPromptParts = buildSystemPromptParts(
        ctx.effectiveVision,
        true,
        ctx.liveVoiceOriginalGoal || vt.spokenText,
        ctx.callSessionId,
      );
      vt.cachedBaseSystemPrompt = buildSystemPrompt(
        ctx.effectiveVision,
        true,
        ctx.liveVoiceOriginalGoal || vt.spokenText,
        ctx.callSessionId,
      );
      vt.voiceInputGuard = new InputGuard();
      vt.voiceInputGuard.reset(vt.turnStartedAt);
      vt.cachedPromptContextVersion = workspaceContextVersion();
      vt.cachedAutoSpeakOutcome = settings().autoSpeakOutcome;
      vt.turnUsedAnnotateScreen = false;
      vt.lastWrittenNoteText = "";
      if (ctx.activeTurnScheduler) {
        ctx.activeTurnScheduler.cancelAll();
        ctx.activeTurnScheduler = null;
      }
      // Universal beat-aware shallow speech scheduler shared across ALL steps of this turn:
      // keeps active in-flight clause landing smoothly while naturally dropping stale queued
      // narration whenever Halo advances to a new action or spoken beat (typing, drawing, clicking).
      vt.turnSpeechSchedulerLocal = new LiveSpeechBeatScheduler({
        turnGen: ctx.activeSharedTurnGen,
        dispatchSink: async (turnGen, clause, voice, instruct) => {
          if (!settings().autoSpeakOutcome) {
            return false;
          }
          // Audio arbitration: never clobber an active concurrent side-channel reply
          // answering the user's live interruption while this background step runs.
          if (ctx.activeStepIndex >= 1 && ctx.isSideChannelAudioActive() && ctx.activeSideTurnGen !== turnGen) {
            return false;
          }
          if (ctx.activeSideTurnGen > 0 && !ctx.isSideChannelAudioActive()) {
            ctx.activeSideTurnGen = 0;
          }
          const res = await Native.voiceTtsEnqueue(turnGen, clause, voice, instruct);
          return res?.accepted !== false;
        },
      });
      vt.turnSpeechScheduler = vt.turnSpeechSchedulerLocal;
      ctx.activeTurnScheduler = vt.turnSpeechSchedulerLocal;
      vt.turnBeatSeq = 0;
      vt.activeVoiceBeatId = 0;
      vt.turnHandBusLocal = new HandMotorBus({
        softLiftSink: () => Native.softFinishActiveStroke().catch(() => undefined),
        hardAbortSink: () => Native.cancelActiveExecution().catch(() => undefined),
      });
      vt.turnHandBus = vt.turnHandBusLocal;
      ctx.activeTurnHandBus = vt.turnHandBusLocal;
      vt.turnVisualSyncLocal = ctx.effectiveVision
        ? new LiveVisualSyncController({
            onExternalSceneShift: () => {
              if (vt.activeVoiceBeatId > 0) {
                vt.turnSpeechSchedulerLocal.supersedeOlderBeats(vt.activeVoiceBeatId, "visual_scene_shift");
              }
            },
            onMidActionAnomaly: (anomaly) => {
              vt.turnHandBusLocal.supersedeOlderBeats(vt.activeVoiceBeatId + 1, {
                softLiftActive: true,
                reason: anomaly.summary,
              });
              if (vt.activeVoiceBeatId > 0) {
                vt.turnSpeechSchedulerLocal.supersedeOlderBeats(
                  vt.activeVoiceBeatId + 1,
                  "mid_action_anomaly",
                );
              }
            },
            onClearStaleAnnotation: () => {
              setCursorCircleHoldActive(false);
              void Native.annotateScreen({ x: 0, y: 0, style: "clear" }).catch(() => undefined);
            },
          })
        : null;
      vt.turnVisualSync = vt.turnVisualSyncLocal;
      vt.turnVisualSyncLocal?.onFrameAnchored(obsRes.frontmostApp || runtimeState.lastFrontmostApp, obsRes.streamSeq);
      vt.turnVisualSyncLocal?.start();
      vt.stepBeatRecords = new Map<
        number,
        {
          timelineId: string | null;
          convMsgRef: Extract<ChatMessage, { role: "assistant" }> | null;
          hasToolCalls: boolean;
        }
      >();
      if (vt.cachedPromptContextVersion !== ctx.lastLiveToolsContextVersion) {
        ctx.lastLiveToolsContextVersion = vt.cachedPromptContextVersion;
        ctx.tools = ctx.buildLiveTools("", !vt.turnInitialExecMode);
      }

  return true;
}
