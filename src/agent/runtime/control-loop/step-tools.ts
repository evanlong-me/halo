import { batch, signal, Storage } from "nsh";
import { Window } from "nsh/desktop";
import { callModel, formatFriendlyError, warmUpProviderTls, type ChatMessage, type ImageAttachment, type TokenUsage, type ToolCall } from "../../../llm/protocol";
import { getBackgroundProvider, getControlProvider, getDecisionProvider, hasCredentialsAuth, isProviderUsingOAuth, isVoiceInteractionMode, resolveEffectiveBaseUrl, settings, type MouseSpeed } from "../../../llm/providers";
import { Native, type CapturedScreen, type CompositeDisplayLayout, type ProtectedWindowInfo, type ScreenCaptureResult } from "../../../native";
import { judgeLiveInterruptIntent, judgePostActionVisualOutcome, judgeTurnExecutionLane } from "../../decision/router";
import { classifyExecutionPromptLane, DualSpeedExecutionController } from "../../decision/dual-speed";
import { SpeculativeCursorController } from "../../cursor/speculative";
import {
  beginLocalPttPress, cancelLocalPttTurn, classifyRealtimeInterruption, commitLocalPttRelease,
  formatLiveVideoStreamTelemetry, interruptLocalSpeech, isAsrTranscribingOrQueued, isLiveActionCancelIntent,
  isLocalSpeakerActive, isLocalSpeechBusy, isLocalUserSpeaking, isRealtimeActivelyBusy,
  LiveSpeechBeatScheduler, LiveVisualSyncController, LocalSpeechPipeline, nextLocalTurnGen,
  parseSemanticVoiceDirective, realtimeLiveActive, realtimeLiveConnecting, realtimeLiveMuted,
  realtimeLivePausedInfo, realtimeLiveStatus, realtimePttHolding, realtimePttStandby, realtimeSessionMode,
  resetLiveCursorStateCache, startLocalLiveSession, stopLocalLiveSession, syncLiveCursorState,
  toggleLocalLiveMute, waitForLocalSpeechBacklogBelow, waitForLocalSpeechIdle, type LocalRealtimeMode,
} from "../../live";
import {
  beginSpatialCursorAction, clearAllCursorActivities, clearCursorActivitiesByPrefix, clearCursorActivity,
  CURSOR_PRIORITY, dispatchCursorCommand, endSpatialCursorAction, flashCursorStatus, invalidateCursorSyncCache,
  releaseSpatialCursorDwell, retainSpatialCursorDwell, scheduleSpatialCursorDwellRelease, setCursorActivity,
  setCursorCircleHoldActive,
} from "../../cursor/status";
import { circleVirtualCursorAt, clearVirtualCursorAll, clearVirtualCursorCircleOnly, hideVirtualCursor, refreshVirtualCursorCircleHold, resolveTargetCoords, setCursorStatus, triggerCursorPointFromTag } from "../../cursor/coords";
import { shouldShowExecutionVisualReply, showSilentVisualFallbackNote } from "../../cursor/fallback-note";
import { HandMotorBus, isSoftLiftCapableTool, type BrushWeight } from "../../cursor/hand-bus";
import { StreamingActionQueue } from "../../tools/action-queue";
import { getToolsForMode, type ExecutionToolsetGroup } from "../../tools/catalog";
import { buildEffectiveSystemPrompt, buildSplitSystemPrompt, compactConversationIfNeeded, IMAGE_PRUNE_HIGH_WATER, isContextOverflowError, refineCompactedSummaryAsync, sanitizeMessageHistory, type PlanStepStatus, type TaskPlanStep } from "../../memory/context";
import {
  activeAgent, activeAgentId, agents, appendSessionPrompt, buildReplayPrompt, buildTrajectoryHintForPrompt,
  clearAllAgents, clearEphemeralAgent, closeActiveAgent, createAgent, createEphemeralAgent, deleteAgent,
  findAgentById, generateSessionId, isSessionPersisted, promoteEphemeralAgent, recordSessionTokenUsage,
  resetSessionTokenUsage, selectAgent, setSessionDuration, TRAJECTORY_TOOLS, updateAgent,
  type RecordedStep, type TimelineItem,
} from "../../memory/sessions";
import { workspaceContextVersion } from "../../memory/live-sync";
import { schedulePostTaskEvolution, scheduleRealtimeCallEvolution } from "../../memory/evolution";
import { markUserInteraction } from "../../memory/proactive";
import { decideTaskRouting, isSubstantiveActionTool, parseSoftResetIntent, selectHomeReusableWorkflows, shouldPersistTaskAsAction, upsertWorkingMemoryEcho, type WorkingMemoryEcho } from "../../memory/flow";
import { playSfx } from "../../voice/sfx";
import { isTtsReady, outcomeSpeaking, parsePointTag, parseTimingTag, parseVoiceToneTag, resolveBeatClauseInstruct, speakTextIfReady, stopVoiceAll, StreamingSpeechChunker, voiceNotice, waitForStandaloneSpeechIdle, type ParsedPointTag, type SpeechTimingMode } from "../../voice";
import { createRunId, createTurnId, logEvent, patchActiveLogContext, queryLogs, setActiveLogContext, summarizeToolArgsForLog } from "../../system/logger";
import { resolveActionGuard, shouldConfirmHumanTakeover } from "../action-guard";
import { captureObservationMessage, formatCompositeLayoutSummary, formatProtectedWindowsNotice } from "../capture";
import { appendMissingToolPlaceholders, formatTurnContextAnchor, getAppAwareMemoryHintForApp, getLiveContextSession, recordTaskEcho, schedulePersistContinuousConversation } from "../conversation-store";
import { executeTool } from "../executors";
import { buildAbnormalDisconnectNotice, buildGuiTraceEntry, buildNaturalToolLeadIn, buildPlanProgressLabel, buildSystemPrompt, buildSystemPromptParts, cursorHintForTool, extractSpokenSummary, friendlyToolStatus, recordGuiTraceAsync, resolveEffectiveActionSpeed, type GuiActionTraceMeta, shouldAutoContinueUnfinishedPlan } from "../prompt-builder";
import { assessToolRisk } from "../action-guard";
import { grabLiveSharedScreenFrame } from "../capture";
import { normalizeBrushWeight, type ScreenAnnotationStyle } from "../../cursor/coords";
import { type ToolExecOutcome } from "../state";
import { LIVE_APP_LAUNCH_TOOLS } from "../tool-policy";
import { activeReplayStepIndex, agentStatus, agentStatusText, appendRecordedStep, appendTimeline, completedReplaySteps, controlInputGuard, HUMAN_TAKEOVER_CONFIRM_POLLS, HUMAN_TAKEOVER_GUARDED_TOOLS, HUMAN_TAKEOVER_INSTANT_SWEEP_PX, HUMAN_TAKEOVER_THRESHOLD_PX, HUMAN_TAKEOVER_WATCH_INTERVAL_MS, liveTaskPlan, liveTimeline, nextId, replayStage, resetRunTransientState, runtimeState, saveSessionOutcome, sleepAbortable, updateTimelineTitle } from "../state";
import { decidePreToolSpeechGate, isConcurrentSafeTool, isGuiStateMutationTool, isVisibleDesktopActionTool, isVisualTeardownToolCall, MAX_CONCURRENT_TOOLS, partitionToolCallBatch, runWithConcurrencyLimit } from "../tool-policy";
import type { ControlLoopCtx } from "./context";

export async function executeControlToolBatch(ctx: ControlLoopCtx, step: any): Promise<boolean> {
  const {
    advanceControlBeat, controlExecutionMode, controlTurnBeatId,
    executeControlToolWithVisualSync, response, streamActionQueue,
    controlSpeedChoice, traceTurnId,
  } = step;
      // Reset per-turn simultaneous-speech guard whenever a new tool batch begins
      ctx.spokeInPreviousToolTurn = false;
      let ranGuiMutationInBatch = false;
      let ranAppLaunchInBatch = false;
      let ranWaitInBatch = false;
      let capturedScreenAfterGuiMutation = false;
      let controlExecutedGuiCount = 0;
      let controlLastGuiToolName: string | undefined;
      let controlLastGuiToolArgs: Record<string, unknown> | undefined;
      let controlLastGuiHitRole: string | undefined;
      let controlBatchFrontmostChanged = false;
      let controlBatchGuiTrace: GuiActionTraceMeta | null = null;
      let controlBatchGuiOk = true;
      const controlFrontmostBefore = runtimeState.lastFrontmostApp;

      const toolGroups = partitionToolCallBatch(response.toolCalls);
      let processedCount = 0;

      for (const group of toolGroups) {
        if (ctx.signalRef.aborted || ctx.runId !== runtimeState.activeRunId) {
          appendMissingToolPlaceholders(
            response.toolCalls.slice(processedCount),
            "Task stopped by user before tool execution.",
          );
          if (ctx.runId === runtimeState.activeRunId) {
            batch(() => {
              agentStatus.set("idle");
              agentStatusText.set("已停止");
            });
          }
          return false;
        }

        // If the user sent a live steering edit mid-batch, skip obsolete remaining tools immediately!
        if (processedCount > 0 && runtimeState.livePendingSteers.length > 0) {
          appendMissingToolPlaceholders(
            response.toolCalls.slice(processedCount),
            "User updated the task mid-run; skipped remaining obsolete tools to adapt immediately.",
          );
          break;
        }

        // High-concurrency read-only tool group (parallel web_search / web_fetch / kb_search / get_ui_tree)
        if (group.parallel && group.calls.length >= 2) {
          batch(() => {
            if (replayStage() === "intent") {
              replayStage.set("steps");
            }
            agentStatusText.set(`并行执行 ${group.calls.length} 项查询…`);
          });
          // Register each concurrent tool as its own slot so the cursor displays ONE compact line + `+N` badge
          clearCursorActivity("fg_task");
          for (const tc of group.calls) {
            const hint = cursorHintForTool(tc.name, tc.arguments) ?? friendlyToolStatus(tc.name);
            setCursorActivity({
              id: `tool:${tc.id}`,
              label: hint,
              mode: "spinner",
              priority: CURSOR_PRIORITY.FOREGROUND_TASK,
              keepDetached: true,
              isWork: true,
            });
          }

          const settled = await runWithConcurrencyLimit(
            group.calls,
            MAX_CONCURRENT_TOOLS,
            async (tc) => {
              try {
                const res = await executeTool(tc.name, tc.arguments, ctx.signalRef, {
                  skipCursorHint: true,
                });
                return { tc, result: res, error: null as unknown };
              } catch (err) {
                return { tc, result: null as ToolExecOutcome | null, error: err };
              } finally {
                clearCursorActivity(`tool:${tc.id}`);
              }
            },
          );
          clearCursorActivitiesByPrefix("tool:");
          if (ctx.runId !== runtimeState.activeRunId) return false;

          batch(() => {
            for (const entry of settled) {
              const { tc, result, error } = entry;
              if (error || !result) {
                const msg = error instanceof Error ? error.message : String(error ?? "Tool execution failed");
                ctx.runHadToolFailure = true;
                appendTimeline({ kind: "tool", title: `${tc.name} 失败`, detail: msg, ok: false });
                runtimeState.liveMessages.push({
                  role: "tool",
                  toolCallId: tc.id,
                  toolName: tc.name,
                  content: JSON.stringify({ error: msg }),
                });
                continue;
              }
              if (tc.name === "capture_screen" && result.ok && ranGuiMutationInBatch) {
                capturedScreenAfterGuiMutation = true;
              }
              if (isSubstantiveActionTool(tc.name)) {
                ctx.runUsedSubstantiveTool = true;
                promoteEphemeralAgent(ctx.sessionId, "deep");
              }
              if (tc.name === "web_search" && result.ok) {
                ctx.runUsedWebSearch = true;
              } else if (tc.name === "web_fetch" && result.ok) {
                ctx.runUsedWebFetch = true;
                try {
                  const parsedFetch = JSON.parse(result.content) as {
                    title?: string;
                    url?: string;
                    content?: string;
                  };
                  if (parsedFetch.url && parsedFetch.content && ctx.runFetchedSources.length < 3) {
                    ctx.runFetchedSources.push({
                      title: parsedFetch.title || parsedFetch.url,
                      url: parsedFetch.url,
                      content: parsedFetch.content.slice(0, 12_000),
                    });
                  }
                } catch {
                  // Ignore non-JSON fetch output
                }
              }
              if (!result.ok) {
                ctx.runHadToolFailure = true;
              }
              appendTimeline({
                kind: "tool",
                title: result.summary,
                ok: result.ok,
              });
              runtimeState.liveMessages.push({
                role: "tool",
                toolCallId: tc.id,
                toolName: tc.name,
                content: result.content,
                images: result.images,
              });
            }
          });

          processedCount += group.calls.length;
          continue;
        }

        const tc = group.calls[0];
        const tcIdx = processedCount;
        processedCount += 1;

        const streamedPromise = streamActionQueue.getPromise(tc.id);

        if (!tc.name || tc.parseError) {
          const errDetail = tc.parseError || "Tool call name was empty";
          appendTimeline({
            kind: "tool",
            title: `${tc.name || "工具"} 参数解析失败`,
            detail: errDetail,
            ok: false,
          });
          runtimeState.liveMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name || "unknown",
            content: JSON.stringify({
              error: errDetail,
              hint: "Retry with valid JSON object arguments matching the tool schema.",
            }),
          });
          continue;
        }

        let result: ToolExecOutcome;
        let readyToStartMs = 0;
        let executionMs = 0;
        try {
          if (streamedPromise) {
            const settled = await streamedPromise;
            if (ctx.runId !== runtimeState.activeRunId) return false;
            readyToStartMs = settled.timing.readyToStartMs;
            executionMs = settled.timing.executionMs;
            if (settled.status === "cancelled") {
              appendMissingToolPlaceholders(
                response.toolCalls.slice(tcIdx),
                "Task stopped by user before tool execution.",
              );
              return false;
            }
            if (settled.status === "error") {
              throw settled.error ?? new Error("Streamed tool execution failed");
            }
            result = settled.value!;
          } else {
            batch(() => {
              if (replayStage() === "intent") {
                replayStage.set("steps");
              }
              agentStatusText.set(friendlyToolStatus(tc.name));
            });
            // Control Mode speech-action sync (Voice Mode only; Execution Mode fires with 0ms speech barrier):
            const activeCtrlSched = ctx.controlSpeechScheduler as LiveSpeechBeatScheduler | null;
            const controlSpeechActive =
              !controlExecutionMode &&
              (Boolean(activeCtrlSched?.hasPendingWork()) ||
                isLocalSpeechBusy() ||
                ctx.spokeInPreviousToolTurn ||
                outcomeSpeaking());
            if (
              !controlExecutionMode &&
              (isVisualTeardownToolCall(tc.name, tc.arguments) ||
                tc.arguments?.wait_for_speech === true ||
                (isVisibleDesktopActionTool(tc.name) && controlSpeechActive))
            ) {
              if (ctx.controlSpeechScheduler) {
                await waitForLocalSpeechIdle(180_000, ctx.signalRef, {
                  minGraceMs: 220,
                  settleQuietMs: 240,
                });
              } else if (ctx.spokeInPreviousToolTurn || outcomeSpeaking()) {
                await waitForStandaloneSpeechIdle(180_000, ctx.signalRef);
              }
              if (ctx.signalRef.aborted || ctx.runId !== runtimeState.activeRunId) {
                appendMissingToolPlaceholders(
                  response.toolCalls.slice(tcIdx),
                  "Task stopped by user before tool execution.",
                );
                return false;
              }
              if (isVisibleDesktopActionTool(tc.name)) {
                advanceControlBeat("control_action");
              }
            } else if (isVisibleDesktopActionTool(tc.name)) {
              advanceControlBeat("control_action");
            }
            const tExec0 = Date.now();
            result = await executeControlToolWithVisualSync(tc);
            executionMs = Math.max(0, Date.now() - tExec0);
            if (ctx.runId !== runtimeState.activeRunId) return false;
          }

          controlInputGuard.recordConfirmedCommand({
            id: tc.id,
            tool: tc.name,
            summary: result.summary,
            ok: result.ok,
            readyToStartMs,
            executionMs,
          });

          if (result.ok && isGuiStateMutationTool(tc.name)) {
            ranGuiMutationInBatch = true;
            ctx.hasRunGuiActionInRun = true;
            ctx.ensureTakeoverWatcher();
            controlExecutedGuiCount += 1;
            controlLastGuiToolName = tc.name;
            controlLastGuiToolArgs = tc.arguments;
            controlLastGuiHitRole = result.guiTrace?.hitRole;
            if (
              result.guiTrace?.windowApp &&
              controlFrontmostBefore &&
              result.guiTrace.windowApp !== controlFrontmostBefore
            ) {
              controlBatchFrontmostChanged = true;
            }
            capturedScreenAfterGuiMutation = tc.name === "screen_sweep_sample" && Boolean(result.images?.length);
            controlBatchGuiOk = result.ok;
            controlBatchGuiTrace = result.guiTrace ?? { tool: tc.name };
            if (LIVE_APP_LAUNCH_TOOLS.has(tc.name)) {
              ranAppLaunchInBatch = true;
            }
          } else if (tc.name === "capture_screen" && result.ok && ranGuiMutationInBatch) {
            capturedScreenAfterGuiMutation = true;
          } else if (tc.name === "wait") {
            ranWaitInBatch = true;
          }

          if (isSubstantiveActionTool(tc.name)) {
            ctx.runUsedSubstantiveTool = true;
            promoteEphemeralAgent(ctx.sessionId, "deep");
          }
          if (tc.name === "web_search" && result.ok) {
            ctx.runUsedWebSearch = true;
          } else if (tc.name === "web_fetch" && result.ok) {
            ctx.runUsedWebFetch = true;
            try {
              const parsedFetch = JSON.parse(result.content) as {
                title?: string;
                url?: string;
                content?: string;
              };
              if (parsedFetch.url && parsedFetch.content && ctx.runFetchedSources.length < 3) {
                ctx.runFetchedSources.push({
                  title: parsedFetch.title || parsedFetch.url,
                  url: parsedFetch.url,
                  content: parsedFetch.content.slice(0, 12_000),
                });
              }
            } catch {
              // Ignore non-JSON fetch output
            }
          }
          if (!result.ok) {
            ctx.runHadToolFailure = true;
          }

          if (tc.name === "annotate_screen" && result.ok) {
            const requestedStyle = String(tc.arguments.style ?? "").trim().toLowerCase();
            if (requestedStyle === "clear" || requestedStyle === "erase") {
              ctx.lastWrittenNoteText = "";
            } else {
              ctx.pointedToTarget = true;
              if (result.annotatedTarget) {
                ctx.lastAnnotatedTarget = result.annotatedTarget;
              }
              if (typeof tc.arguments.text === "string" && tc.arguments.text.trim()) {
                ctx.lastWrittenNoteText = tc.arguments.text.trim();
              }
            }
            if (result.spokenText) {
              saveSessionOutcome(ctx.sessionId, result.spokenText);
              appendTimeline({
                kind: "assistant",
                title: result.spokenText,
              });
              if (settings().autoSpeakOutcome) {
                ctx.spokeInPreviousToolTurn = true;
                ctx.speakControlBeat(result.spokenText, {
                  beatId: controlTurnBeatId,
                  droppable: false,
                  contextHint: runtimeState.liveOriginalGoal,
                  allowSystemFallback: ctx.forceSpeakOutcome,
                });
              } else if (
                shouldShowExecutionVisualReply({
                  voiceMode: false,
                  replyText: result.spokenText,
                  lastWrittenNoteText: ctx.lastWrittenNoteText,
                })
              ) {
                const shown = await showSilentVisualFallbackNote(result.spokenText, {
                  keepExisting: true,
                });
                if (shown) {
                  ctx.lastWrittenNoteText = result.spokenText;
                }
              }
            }
          }
          appendTimeline({
            kind: "tool",
            title: result.summary,
            ok: result.ok,
          });
          if (result.ok && result.recordedStep) {
            appendRecordedStep(ctx.sessionId, result.recordedStep);
          }

          runtimeState.liveMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: result.content,
            images: result.images,
          });
        } catch (err) {
          if (
            (err instanceof Error && err.message === "__HUMAN_TAKEOVER__") ||
            ctx.takeoverPausedInRun
          ) {
            streamActionQueue.haltPending();
            ctx.pauseControlRunForTakeover(response.toolCalls.slice(tcIdx));
            return false;
          }
          const errMsg = err instanceof Error ? err.message : String(err);
          appendTimeline({
            kind: "tool",
            title: `${tc.name} 失败`,
            detail: errMsg,
            ok: false,
          });
          runtimeState.liveMessages.push({
            role: "tool",
            toolCallId: tc.id,
            toolName: tc.name,
            content: JSON.stringify({ error: errMsg }),
          });
        }
      }

      if (ctx.takeoverPausedInRun && !ctx.signalRef.aborted && ctx.runId === runtimeState.activeRunId) {
        ctx.pauseControlRunForTakeover();
        return false;
      }

  Object.assign(step, {
    capturedScreenAfterGuiMutation, controlBatchGuiOk, controlBatchGuiTrace,
    controlFrontmostBefore, controlLastGuiToolName, ranAppLaunchInBatch,
    ranGuiMutationInBatch, ranWaitInBatch,
  });
  return true;
}
