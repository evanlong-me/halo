import { signal } from "nsh";
import { type ToolCall } from "../../../../llm/protocol";
import { getBackgroundProvider, hasCredentialsAuth, isVoiceInteractionMode, resolveEffectiveBaseUrl, settings } from "../../../../llm/providers";
import { nextLocalTurnGen, realtimeLiveStatus, syncLiveCursorState } from "../../../live";
import { normalizeBrushWeight } from "../../../cursor/coords";
import { isSoftLiftCapableTool } from "../../../cursor/hand-bus";
import { buildSplitSystemPrompt, compactConversationIfNeeded, refineCompactedSummaryAsync, sanitizeMessageHistory } from "../../../memory/context";
import { recordSessionTokenUsage } from "../../../memory/sessions";
import { workspaceContextVersion } from "../../../memory/live-sync";
import { logEvent, patchActiveLogContext } from "../../../system/logger";
import { captureLiveSharedScreenMessage, grabLiveSharedScreenFrame } from "../../capture";
import { schedulePersistContinuousConversation } from "../../conversation-store";
import { executeTool } from "../../executors";
import { buildSystemPrompt, buildSystemPromptParts } from "../../prompt-builder";
import { type ToolExecOutcome, liveTaskPlan, runtimeState } from "../../state";
import { LIVE_APP_LAUNCH_TOOLS, isVisibleDesktopActionTool, isVisualTeardownToolCall } from "../../tool-policy";
import type { RealtimeSessionCtx } from "../context";
import type { VoiceTurnCtx } from "./context";

export async function prepareVoiceTurnStep(
  ctx: RealtimeSessionCtx,
  vt: VoiceTurnCtx,
  step: number,
): Promise<any | "break" | "continue"> {
        if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return "break";
        ctx.activeStepIndex = step;
        const stepBeatId = ++vt.turnBeatSeq;
        vt.activeVoiceBeatId = stepBeatId;
        let stepSupersededOlder = false;
        let voiceStepMutatedScreen = false;
        let voiceStepLaunchedApp = false;
        const advanceBeatForStep = (reason: string) => {
          if (step > 0 && !stepSupersededOlder) {
            stepSupersededOlder = true;
            vt.turnSpeechSchedulerLocal.supersedeOlderBeats(stepBeatId, reason);
          }
        };

        const executeVoiceToolWithVisualSync = async (
          tc: ToolCall,
          onDriftHalt?: () => void,
        ): Promise<ToolExecOutcome> => {
          if (vt.turnVisualSyncLocal && isVisibleDesktopActionTool(tc.name)) {
            const guard = await vt.turnVisualSyncLocal.checkPreActionGuard({
              toolName: tc.name,
              stepAlreadyMutatedScreen: voiceStepMutatedScreen,
              batchLaunchedApp: voiceStepLaunchedApp,
            });
            if (!guard.allow) {
              onDriftHalt?.();
              vt.turnSpeechSchedulerLocal.supersedeOlderBeats(stepBeatId, "visual_drift_guard");
              const fresh = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 250 });
              if (fresh) {
                if (fresh.frameHash) ctx.lastFedFrameHash = fresh.frameHash;
                if (fresh.frontmostApp) ctx.lastFedFrontmostApp = fresh.frontmostApp;
                vt.turnVisualSyncLocal.onFrameAnchored(fresh.frontmostApp, fresh.streamSeq);
              }
              return {
                ok: false,
                summary: "画面已变化，已暂停盲操作并同步最新画面",
                content: JSON.stringify({
                  ok: false,
                  visualDrift: true,
                  kind: guard.kind,
                  reason: guard.reason,
                  currentFrontmostApp: fresh?.frontmostApp || guard.pulse?.frontmostApp || runtimeState.lastFrontmostApp,
                }),
                images: fresh?.images,
              };
            }
          }
          const trackSelfVisual = Boolean(vt.turnVisualSyncLocal && isVisibleDesktopActionTool(tc.name));
          if (trackSelfVisual) vt.turnVisualSyncLocal!.beginSelfAction(tc.name);
          try {
            const runVoiceMotor = () => executeTool(tc.name, tc.arguments, vt.turnAbort.signal);
            let res: ToolExecOutcome;
            if (isVisibleDesktopActionTool(tc.name)) {
              const busOutcome = await vt.turnHandBusLocal.enqueue({
                id: tc.id,
                beatId: vt.activeVoiceBeatId,
                toolName: tc.name,
                label: typeof tc.arguments.label === "string" ? tc.arguments.label : undefined,
                weight: normalizeBrushWeight(tc.arguments.weight),
                softLiftCapable: isSoftLiftCapableTool(tc.name),
                interruptible: true,
                execute: runVoiceMotor,
              });
              if (busOutcome.status === "error") throw busOutcome.error;
              if (busOutcome.status === "superseded" || busOutcome.status === "aborted") {
                const fresh = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 250 });
                return {
                  ok: false,
                  summary: "实时画面或语音指令已更新，已平滑收手并同步最新画面",
                  content: JSON.stringify({ ok: false, superseded: true }),
                  images: fresh?.images,
                };
              }
              res = busOutcome.value!;
              if (busOutcome.softLifted) {
                const fresh = await grabLiveSharedScreenFrame({ maxFrameAgeMs: 250 });
                if (fresh) {
                  if (fresh.frameHash) ctx.lastFedFrameHash = fresh.frameHash;
                  if (fresh.frontmostApp) ctx.lastFedFrontmostApp = fresh.frontmostApp;
                  vt.turnVisualSyncLocal?.onFrameAnchored(fresh.frontmostApp, fresh.streamSeq);
                }
                res = {
                  ...res,
                  summary: `${res.summary}（中途平滑收锋）`,
                  images: fresh?.images ?? res.images,
                };
              }
            } else {
              res = await runVoiceMotor();
            }
            if (res.ok && isVisibleDesktopActionTool(tc.name)) {
              voiceStepMutatedScreen = true;
              if (LIVE_APP_LAUNCH_TOOLS.has(tc.name)) voiceStepLaunchedApp = true;
              if (tc.name === "annotate_screen") {
                vt.turnVisualSyncLocal?.markAnnotationActive(!isVisualTeardownToolCall(tc.name, tc.arguments));
              }
            }
            return res;
          } finally {
            if (trackSelfVisual) {
              vt.turnVisualSyncLocal!.endSelfAction({ updatedFrontmostApp: runtimeState.lastFrontmostApp });
            }
          }
        };
        patchActiveLogContext({
          sessionId: ctx.callSessionId ?? ctx.traceSessionId,
          runId: ctx.callRunId,
          turnId: vt.voiceTurnId,
          step,
        });
        if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return "break";

        // Hot-refresh live model / thinking level / provider credentials if user changed Agent Settings mid-session
        const prevVision = ctx.effectiveVision;
        ctx.refreshLiveControlProvider();
        vt.liveThinkingLevel = ctx.thinkingLevel;

        // Hot-refresh live Skills / MCP tools / Agent prompt when workspace, vision, mode, or unlocked toolsets change
        const curLiveCtxVer = workspaceContextVersion();
        const curAutoSpeak = settings().autoSpeakOutcome;
        if (
          curLiveCtxVer !== vt.cachedPromptContextVersion ||
          curAutoSpeak !== vt.cachedAutoSpeakOutcome ||
          ctx.effectiveVision !== prevVision ||
          runtimeState.activeToolsetChangedFlag
        ) {
          vt.cachedPromptContextVersion = curLiveCtxVer;
          vt.cachedAutoSpeakOutcome = curAutoSpeak;
          ctx.lastLiveToolsContextVersion = curLiveCtxVer;
          runtimeState.activeToolsetChangedFlag = false;
          ctx.tools = ctx.buildLiveTools(ctx.liveVoiceOriginalGoal || vt.spokenText, curAutoSpeak);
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
        }

        if (ctx.liveTurnSteers.length > 0) {
          vt.voiceInputGuard.invalidate("voice_steer");
          // Advance turnGen after consuming a mid-task user steer so any earlier barge-in
          // never mutes Halo's reply to the user's new guidance!
          ctx.activeSharedTurnGen = nextLocalTurnGen();
          const mergedSteer = ctx.liveTurnSteers.splice(0, ctx.liveTurnSteers.length).join("\n");
          realtimeLiveStatus.set("按引导调整…");
          syncLiveCursorState("thinking", {
            label: "按引导调整…",
            keepDetached: vt.turnUsedSpatialMouse,
          });
          const steerObs = await captureLiveSharedScreenMessage(
            `[用户中途实时修改/调整指令 — 必须立即采纳，直接修改剩余步骤并调用 update_plan 热更新计划，严禁拒绝或反问]: ${mergedSteer}`,
            {
              maxFrameAgeMs: 300,
            },
          );
          if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return "break";
          if (steerObs.frameHash) ctx.lastFedFrameHash = steerObs.frameHash;
          if (steerObs.frontmostApp) ctx.lastFedFrontmostApp = steerObs.frontmostApp;
          vt.turnVisualSyncLocal?.onFrameAnchored(steerObs.frontmostApp || runtimeState.lastFrontmostApp, steerObs.streamSeq);
          runtimeState.liveMessages.push(steerObs.msg);
          ctx.pruneOldScreenImages();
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
        }

        // Full Agent long-task context hygiene: heal tool pairs + zero-latency local rolling compaction
        // in real-time voice mode (eliminates 5-7s synchronous LLM compaction stalls & cache thrashing!).
        runtimeState.liveMessages = sanitizeMessageHistory(runtimeState.liveMessages);
        const baseSystemPrompt = vt.cachedBaseSystemPrompt;
        const compacted = await compactConversationIfNeeded({
          preset: ctx.preset,
          creds: ctx.creds,
          baseSystemPrompt,
          messages: runtimeState.liveMessages,
          existingSummary: runtimeState.liveMemorySummary,
          compactedCount: runtimeState.liveCompactedCount,
          originalGoal: ctx.liveVoiceOriginalGoal,
          plan: liveTaskPlan(),
          signal: vt.turnAbort.signal,
          preferLocalSummary: true,
        });
        if (compacted.usage) {
          if (ctx.callSessionId) {
            recordSessionTokenUsage(ctx.callSessionId, compacted.usage, ctx.activeModelName, {
              baseUrl: resolveEffectiveBaseUrl(ctx.preset, ctx.creds),
              defaultBaseUrl: ctx.preset.defaultBaseUrl,
              providerId: ctx.preset.id,
            });
          } else {
            ctx.pendingUsage.push({ usage: compacted.usage, model: ctx.activeModelName });
          }
        }
        if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return "break";
        runtimeState.liveMessages = compacted.messages;
        if (compacted.compacted) {
          runtimeState.liveMemorySummary = compacted.memorySummary;
          runtimeState.liveCompactedCount = compacted.compactedCount;
          schedulePersistContinuousConversation();
          logEvent({
            level: "info",
            module: "session",
            event: "context.compacted",
            sessionId: ctx.callSessionId ?? ctx.traceSessionId,
            runId: ctx.callRunId,
            turnId: vt.voiceTurnId,
            step,
            mode: ctx.liveTraceMode,
            ok: true,
            msg: `Auto-compacted live long-task context (${compacted.compactedCount} msgs archived)`,
            data: {
              compactedCount: compacted.compactedCount,
              remainingMessages: runtimeState.liveMessages.length,
              summaryChars: runtimeState.liveMemorySummary.length,
            },
          });
          // Quietly refine the rolling summary with the background model slot (zero foreground stall!)
          if (compacted.archivedTranscript) {
            const bg = getBackgroundProvider();
            if (hasCredentialsAuth(bg.preset, bg.creds)) {
              const myRefineSeq = ++vt.compactionRefineSeq;
              const prevSummarySnapshot = runtimeState.liveMemorySummary;
              void refineCompactedSummaryAsync({
                preset: bg.preset,
                creds: bg.creds,
                originalGoal: ctx.liveVoiceOriginalGoal,
                existingSummary: prevSummarySnapshot,
                archivedTranscript: compacted.archivedTranscript,
                signal: vt.turnAbort.signal,
              }).then((refined) => {
                if (
                  refined?.summary &&
                  myRefineSeq === vt.compactionRefineSeq &&
                  !vt.turnAbort.signal.aborted &&
                  ctx.activeTurnRunId === vt.myTurnRunId
                ) {
                  runtimeState.liveMemorySummary = refined.summary;
                  schedulePersistContinuousConversation();
                }
                if (refined?.usage) {
                  const bgModelName = (bg.creds.model || bg.preset.defaultBackgroundModel || bg.preset.defaultModel).trim();
                  if (ctx.callSessionId) {
                    recordSessionTokenUsage(ctx.callSessionId, refined.usage, bgModelName, {
                      baseUrl: resolveEffectiveBaseUrl(bg.preset, bg.creds),
                      defaultBaseUrl: bg.preset.defaultBaseUrl,
                      providerId: bg.preset.id,
                    });
                  } else {
                    ctx.pendingUsage.push({ usage: refined.usage, model: bgModelName });
                  }
                }
              });
            }
          }
        }

        const stepExecutionMode = !isVoiceInteractionMode();
        const stepSpeedChoice = vt.turnDualSpeed.resolveThinkingLevel({
          executionMode: stepExecutionMode,
          fastThinkingLevel: ctx.fastThinkingLevel,
          deepThinkingLevel: ctx.thinkingLevel,
        });
        vt.liveThinkingLevel = stepSpeedChoice.level;
        const stepEscalationNote = vt.turnDualSpeed.consumeEscalationNote();
        const livePromptCacheKey = `halo:continuous:${stepExecutionMode ? "exec" : "voice"}`;

        const doomLoopNudge =
          vt.repeatedToolStreak >= 5
            ? "[System hint: the last several identical actions did not change the screen or kept failing. Pause briefly, reassess the live screen, and try a different approach or ask the user if needed.]"
            : "";
        // In Execution Mode, avoid repeating `originalGoal` in the moving trailing `[Runtime Context]`
        // so normal fast steps keep `dynamicTail === ""` and hit 100% Append-Only Prefix KV-Cache!
        const liveSplitPrompt = buildSplitSystemPrompt(
          vt.cachedPromptParts.staticPrefix,
          runtimeState.liveMemorySummary,
          {
            originalGoal: stepExecutionMode ? "" : ctx.liveVoiceOriginalGoal,
            plan: liveTaskPlan(),
            extraDynamicSections: [
              ...vt.cachedPromptParts.dynamicSections,
              stepEscalationNote,
              doomLoopNudge,
            ].filter(Boolean),
          },
        );

        // Per-step AbortController linked to `turnAbort` so mid-thinking Steering can abort ONLY
        // this stale LLM call and seamlessly re-enter the loop without destroying the task or plan!
        const stepAbort = new AbortController();
        ctx.activeStepAbort = stepAbort;
        const onTurnAbortForStep = () => stepAbort.abort(vt.turnAbort.signal.reason || "turn_aborted");
        vt.turnAbort.signal.addEventListener("abort", onTurnAbortForStep, { once: true });


  return {
    step, stepBeatId, advanceBeatForStep, executeVoiceToolWithVisualSync,
    baseSystemPrompt, compacted, stepExecutionMode, stepSpeedChoice,
    livePromptCacheKey, liveSplitPrompt, stepAbort, onTurnAbortForStep,
  };
}
