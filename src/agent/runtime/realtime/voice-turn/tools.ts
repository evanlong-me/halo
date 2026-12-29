import { batch, signal } from "nsh";
import { settings } from "../../../../llm/providers";
import { isLocalSpeakerActive, isLocalSpeechBusy, realtimeLiveMuted, realtimeLiveStatus, resetLiveCursorStateCache, syncLiveCursorState, waitForLocalSpeechBacklogBelow, waitForLocalSpeechIdle } from "../../../live";
import { clearCursorActivitiesByPrefix, clearCursorActivity, CURSOR_PRIORITY, retainSpatialCursorDwell, setCursorActivity } from "../../../cursor/status";
import { shouldShowExecutionVisualReply, showSilentVisualFallbackNote } from "../../../cursor/fallback-note";
import { setSessionDuration, TRAJECTORY_TOOLS } from "../../../memory/sessions";
import { isSubstantiveActionTool } from "../../../memory/flow";
import { executeTool } from "../../executors";
import { cursorHintForTool, friendlyToolStatus, type GuiActionTraceMeta } from "../../prompt-builder";
import { type ToolExecOutcome, appendRecordedStep, appendTimeline, realtimeActionRunning, runtimeState, saveSessionOutcome } from "../../state";
import { LIVE_APP_LAUNCH_TOOLS, LIVE_GUI_MUTATION_TOOLS, LIVE_SPEAK_FIRST_GATED_TOOLS, LIVE_VISUAL_COMPANION_TOOLS, decidePreToolSpeechGate, isVisibleDesktopActionTool, isVisualTeardownToolCall, MAX_CONCURRENT_TOOLS, partitionToolCallBatch, runWithConcurrencyLimit } from "../../tool-policy";
import type { RealtimeSessionCtx } from "../context";
import type { VoiceTurnCtx } from "./context";

export async function executeVoiceTurnTools(
  ctx: RealtimeSessionCtx,
  vt: VoiceTurnCtx,
  st: any,
): Promise<"ok" | "break" | "continue"> {
  const {
    step, stepBeatId, advanceBeatForStep, executeVoiceToolWithVisualSync,
    stepExecutionMode, stepSpeedChoice, response, voiceActionQueue,
    speech, triggerSilentToolBridgeIfNeeded, cleanReply,
  } = st;
        // Settled speech-action gate ("先想完、说稳、再动手"):
        // Under default `speak_first` (or explicit `wait_for_speech` / teardown), waits calmly
        // with progress-aware tracking and a brief natural breath settle until active narration
        // completes before committing visible desktop mutations (page flips, clicks, typing).
        const effectiveTimingMode = speech.getEffectiveTimingMode();
        const priorBeatSpeechBusy = vt.turnSpeechSchedulerLocal.hasQueuedWorkBeforeBeat(stepBeatId);
        const priorOrCurrentSpeechActive = speech.hasEnqueuedSpeech() || isLocalSpeechBusy();
        const preToolGate = decidePreToolSpeechGate({
          timingMode: effectiveTimingMode,
          toolCalls: response.toolCalls,
          hasEnqueuedSpeechInThisStep: speech.hasEnqueuedSpeech(),
          hasHeldVisualSpeechInThisStep: speech.hasHeldVisualSpeech(),
          priorOrCurrentSpeechBusy: priorOrCurrentSpeechActive,
          priorBeatSpeechBusy,
          executionMode: stepExecutionMode,
        });
        if (
          preToolGate === "wait_idle" &&
          !vt.turnAbort.signal.aborted &&
          ctx.activeTurnRunId === vt.myTurnRunId
        ) {
          if (isLocalSpeakerActive() && !realtimeLiveMuted()) {
            realtimeLiveStatus.set("说话中…");
            syncLiveCursorState("speaking", { keepDetached: vt.turnUsedSpatialMouse });
          }
          await waitForLocalSpeechIdle(180_000, vt.turnAbort.signal, {
            minGraceMs: 260,
            settleQuietMs: 260,
          });
          if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return "break";
        } else if (
          preToolGate === "wait_audio_start_or_backlog" &&
          !vt.turnAbort.signal.aborted &&
          ctx.activeTurnRunId === vt.myTurnRunId
        ) {
          if (speech.hasEnqueuedSpeech() && !isLocalSpeakerActive()) {
            await speech.waitForAudioStart(900, vt.turnAbort.signal);
          }
          await waitForLocalSpeechBacklogBelow(1400, 2600, 6000, vt.turnAbort.signal);
          if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) return "break";
        }

        ctx.isExecutingTools = true;
        ctx.turnHasSpokenOrActed = true;
        resetLiveCursorStateCache();
        realtimeActionRunning.set(true);
        let ranGuiMutation = false;
        let ranHoverTool = false;
        let ranAppLaunchTool = false;
        let spokeToolTextInBatch = false;
        let voiceRanSweepWithImage = false;
        let batchGuiTrace: GuiActionTraceMeta | null = null;
        let batchGuiOk = true;
        const frontmostBeforeBatch = runtimeState.lastFrontmostApp;

        const voiceToolGroups = partitionToolCallBatch(response.toolCalls);
        let voiceProcessed = 0;

        for (const group of voiceToolGroups) {
          if (vt.voiceTakeoverPaused || vt.turnAbort.signal.reason === "human_takeover") {
            voiceActionQueue.haltPending();
            vt.pauseVoiceTurnForTakeover(response.toolCalls.slice(voiceProcessed));
            return "break";
          }
          if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) {
            vt.pushMissingToolPlaceholders(response.toolCalls.slice(voiceProcessed), { cancelled: true });
            return "break";
          }
          // If the user spoke a live steering instruction while an earlier tool in this batch ran,
          // stop running obsolete remaining tools in the batch so Halo reacts immediately!
          if (voiceProcessed > 0 && ctx.liveTurnSteers.length > 0) {
            vt.pushMissingToolPlaceholders(response.toolCalls.slice(voiceProcessed), {
              skipped: true,
              note: "User gave a live steering update; skipped remaining batched tools to respond immediately.",
            });
            break;
          }

          if (group.parallel && group.calls.length >= 2) {
            realtimeLiveStatus.set(`并行查询 (${group.calls.length})…`);
            clearCursorActivity("fg_task");
            for (const tc of group.calls) {
              const hint = cursorHintForTool(tc.name, tc.arguments) ?? friendlyToolStatus(tc.name);
              setCursorActivity({
                id: `tool:${tc.id}`,
                label: hint,
                mode: "spinner",
                priority: CURSOR_PRIORITY.FOREGROUND_TASK,
                keepDetached: vt.turnUsedSpatialMouse,
                isWork: true,
              });
            }
            const settled = await runWithConcurrencyLimit(
              group.calls,
              MAX_CONCURRENT_TOOLS,
              async (tc) => {
                const clearBridge = triggerSilentToolBridgeIfNeeded(tc);
                try {
                  if (isSubstantiveActionTool(tc.name)) {
                    ctx.ensureVoiceTrajectory();
                  }
                  const outcome = await executeTool(tc.name, tc.arguments, vt.turnAbort.signal, {
                    skipCursorHint: true,
                  });
                  return { tc, outcome, error: null as unknown };
                } catch (err) {
                  return { tc, outcome: null as ToolExecOutcome | null, error: err };
                } finally {
                  clearBridge();
                  clearCursorActivity(`tool:${tc.id}`);
                }
              },
            );
            clearCursorActivitiesByPrefix("tool:");
            if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) {
              vt.pushMissingToolPlaceholders(response.toolCalls.slice(voiceProcessed), {
                cancelled: true,
              });
              return "break";
            }
            batch(() => {
              for (const entry of settled) {
                const { tc, outcome, error } = entry;
                if (error || !outcome) {
                  const errMsg = error instanceof Error ? error.message : String(error ?? "Tool failed");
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
                  continue;
                }
                appendTimeline({
                  kind: "tool",
                  title: outcome.summary,
                  ok: outcome.ok,
                });
                runtimeState.liveMessages.push({
                  role: "tool",
                  toolCallId: tc.id,
                  toolName: tc.name,
                  content: outcome.content,
                  images: outcome.images,
                });
              }
              if (ctx.callSessionId) {
                setSessionDuration(ctx.callSessionId, vt.getLiveSessionDurationMs());
              }
            });
            ctx.pruneOldScreenImages();
            voiceProcessed += group.calls.length;
            continue;
          }

          const tc = group.calls[0];
          const i = voiceProcessed;
          voiceProcessed += 1;

          const voiceStreamedPromise = voiceActionQueue.getPromise(tc.id);

          if (!tc.name || tc.parseError) {
            runtimeState.liveMessages.push({
              role: "tool",
              toolCallId: tc.id,
              toolName: tc.name || "unknown",
              content: JSON.stringify({ error: tc.parseError || "Invalid tool call" }),
            });
            continue;
          }
          try {
            let outcome: ToolExecOutcome;
            let voiceReadyToStartMs = 0;
            let voiceExecutionMs = 0;
            if (voiceStreamedPromise) {
              const settled = await voiceStreamedPromise;
              if (vt.voiceTakeoverPaused || vt.turnAbort.signal.reason === "human_takeover") {
                voiceActionQueue.haltPending();
                vt.pauseVoiceTurnForTakeover(response.toolCalls.slice(i));
                return "break";
              }
              if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) {
                vt.pushMissingToolPlaceholders(response.toolCalls.slice(i), { cancelled: true });
                return "break";
              }
              voiceReadyToStartMs = settled.timing.readyToStartMs;
              voiceExecutionMs = settled.timing.executionMs;
              if (settled.status === "cancelled") {
                vt.pushMissingToolPlaceholders(response.toolCalls.slice(i), { cancelled: true });
                return "break";
              }
              if (settled.status === "error") {
                throw settled.error ?? new Error("Streamed voice tool failed");
              }
              outcome = settled.value!;
            } else {
              // Inter-tool speech beat gate (Voice Mode only; Execution Mode fires with 0ms wait)
              if (
                !stepExecutionMode &&
                spokeToolTextInBatch &&
                (LIVE_VISUAL_COMPANION_TOOLS.has(tc.name) ||
                  isVisualTeardownToolCall(tc.name, tc.arguments) ||
                  ((effectiveTimingMode === "speak_first" || effectiveTimingMode === "visual_first") &&
                    LIVE_SPEAK_FIRST_GATED_TOOLS.has(tc.name)))
              ) {
                await waitForLocalSpeechIdle(180_000, vt.turnAbort.signal, {
                  minGraceMs: 260,
                  settleQuietMs: 260,
                });
                if (vt.voiceTakeoverPaused || vt.turnAbort.signal.reason === "human_takeover") {
                  voiceActionQueue.haltPending();
                  vt.pauseVoiceTurnForTakeover(response.toolCalls.slice(i));
                  return "break";
                }
                if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) {
                  vt.pushMissingToolPlaceholders(response.toolCalls.slice(i), { cancelled: true });
                  return "break";
                }
              }
              if (isVisibleDesktopActionTool(tc.name)) {
                advanceBeatForStep("next_beat_tool_action");
              }
              if (isSubstantiveActionTool(tc.name)) {
                ctx.ensureVoiceTrajectory();
              }
              const tVoiceExec0 = Date.now();
              const clearBridge = triggerSilentToolBridgeIfNeeded(tc);
              try {
                outcome = await executeVoiceToolWithVisualSync(tc);
              } finally {
                clearBridge();
              }
              voiceExecutionMs = Math.max(0, Date.now() - tVoiceExec0);
              if (vt.voiceTakeoverPaused || vt.turnAbort.signal.reason === "human_takeover") {
                voiceActionQueue.haltPending();
                vt.pauseVoiceTurnForTakeover(response.toolCalls.slice(i + 1));
                return "break";
              }
              if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) {
                vt.pushMissingToolPlaceholders(response.toolCalls.slice(i), { cancelled: true });
                return "break";
              }
            }
            vt.voiceInputGuard.recordConfirmedCommand({
              id: tc.id,
              tool: tc.name,
              summary: outcome.summary,
              ok: outcome.ok,
              readyToStartMs: voiceReadyToStartMs,
              executionMs: voiceExecutionMs,
            });
            if (outcome.ok && LIVE_GUI_MUTATION_TOOLS.has(tc.name)) {
              ranGuiMutation = true;
              vt.voiceHasRunGuiAction = true;
              vt.ensureVoiceTakeoverWatcher();
              if (tc.name === "screen_sweep_sample" && Boolean(outcome.images?.length)) {
                voiceRanSweepWithImage = true;
              }
              batchGuiOk = outcome.ok;
              batchGuiTrace = outcome.guiTrace ?? { tool: tc.name };
              if (LIVE_APP_LAUNCH_TOOLS.has(tc.name)) {
                ranAppLaunchTool = true;
              }
            }
            if (
              tc.name.startsWith("mouse_") ||
              tc.name === "annotate_screen" ||
              tc.name === "screen_sweep_sample"
            ) {
              vt.turnUsedSpatialMouse = true;
              retainSpatialCursorDwell();
            }
            if (outcome.ok && tc.name === "mouse_move") {
              ranHoverTool = true;
            }
            // Post-visual natural speech handoff ("画完/写完再自然衔接说话")
            if (outcome.ok && LIVE_VISUAL_COMPANION_TOOLS.has(tc.name)) {
              if (tc.name === "annotate_screen") {
                const requestedStyle = String(tc.arguments.style ?? "").trim().toLowerCase();
                if (requestedStyle === "clear" || requestedStyle === "erase") {
                  vt.lastWrittenNoteText = "";
                  vt.turnUsedAnnotateScreen = false;
                } else {
                  vt.turnUsedAnnotateScreen = true;
                  if (typeof tc.arguments.text === "string" && tc.arguments.text.trim()) {
                    vt.lastWrittenNoteText = tc.arguments.text.trim();
                  }
                }
              }
              if (speech.hasHeldVisualSpeech()) {
                const released = await speech.releaseHeldVisualSpeech();
                if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) {
                  vt.pushMissingToolPlaceholders(response.toolCalls.slice(i + 1), { cancelled: true });
                  return "break";
                }
                if (released) {
                  spokeToolTextInBatch = true;
                  ctx.turnHasSpokenOrActed = true;
                  const spokenFull = speech.getSpokenText() || cleanReply;
                  ctx.lastSpokenTurnState = {
                    turnGen: speech.turnGen,
                    clauses: speech.getEnqueuedClauses(),
                    fullText: spokenFull,
                    startedAt: Date.now(),
                  };
                  if (spokenFull) {
                    runtimeState.liveRealtimeTranscriptBuffer.push({ role: "assistant", text: spokenFull });
                    if (ctx.callSessionId) {
                      saveSessionOutcome(ctx.callSessionId, spokenFull);
                    }
                  }
                }
              }
              if (outcome.spokenText) {
                const spokeToolText = await speech.speakImmediate(outcome.spokenText);
                if (vt.turnAbort.signal.aborted || ctx.activeTurnRunId !== vt.myTurnRunId) {
                  vt.pushMissingToolPlaceholders(response.toolCalls.slice(i + 1), { cancelled: true });
                  return "break";
                }
                if (spokeToolText) {
                  spokeToolTextInBatch = true;
                  ctx.turnHasSpokenOrActed = true;
                  ctx.lastSpokenTurnState = {
                    turnGen: speech.turnGen,
                    clauses: speech.getEnqueuedClauses(),
                    fullText: outcome.spokenText,
                    startedAt: Date.now(),
                  };
                  appendTimeline({ kind: "assistant", title: outcome.spokenText });
                  runtimeState.liveRealtimeTranscriptBuffer.push({ role: "assistant", text: outcome.spokenText });
                  if (ctx.callSessionId) {
                    saveSessionOutcome(ctx.callSessionId, outcome.spokenText);
                  }
                } else if (!settings().autoSpeakOutcome) {
                  appendTimeline({ kind: "assistant", title: outcome.spokenText });
                  runtimeState.liveRealtimeTranscriptBuffer.push({ role: "assistant", text: outcome.spokenText });
                  if (ctx.callSessionId) {
                    saveSessionOutcome(ctx.callSessionId, outcome.spokenText);
                  }
                  if (
                    shouldShowExecutionVisualReply({
                      voiceMode: false,
                      replyText: outcome.spokenText,
                      lastWrittenNoteText: vt.lastWrittenNoteText,
                    })
                  ) {
                    const shown = await showSilentVisualFallbackNote(outcome.spokenText, {
                      keepExisting: true,
                    });
                    if (shown) {
                      vt.lastWrittenNoteText = outcome.spokenText;
                    }
                  }
                }
              }
            }
            appendTimeline({
              kind: "tool",
              title: outcome.summary,
              ok: outcome.ok,
            });
            if (outcome.ok && outcome.recordedStep && TRAJECTORY_TOOLS.has(outcome.recordedStep.tool)) {
              const sid = ctx.ensureVoiceTrajectory();
              appendRecordedStep(sid, outcome.recordedStep);
            }
            if (ctx.callSessionId) {
              setSessionDuration(ctx.callSessionId, vt.getLiveSessionDurationMs());
            }

            runtimeState.liveMessages.push({
              role: "tool",
              toolCallId: tc.id,
              toolName: tc.name,
              content: outcome.content,
              images: outcome.images,
            });
            ctx.pruneOldScreenImages();
          } catch (err) {
            if (
              (err instanceof Error && err.message === "__HUMAN_TAKEOVER__") ||
              vt.voiceTakeoverPaused ||
              vt.turnAbort.signal.reason === "human_takeover"
            ) {
              voiceActionQueue.haltPending();
              vt.pauseVoiceTurnForTakeover(response.toolCalls.slice(i));
              return "break";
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

        // Safety net: if any held visual narration remained unreleased after the batch (e.g. a
        // paired board_annotate errored), release it cleanly unless the turn was aborted.
        if (
          speech.hasHeldVisualSpeech() &&
          !vt.turnAbort.signal.aborted &&
          ctx.activeTurnRunId === vt.myTurnRunId
        ) {
          const released = await speech.releaseHeldVisualSpeech();
          if (released) {
            ctx.turnHasSpokenOrActed = true;
            const spokenFull = speech.getSpokenText() || cleanReply;
            if (spokenFull) {
              ctx.lastSpokenTurnState = {
                turnGen: speech.turnGen,
                clauses: speech.getEnqueuedClauses(),
                fullText: spokenFull,
                startedAt: Date.now(),
              };
            }
          }
        }


  Object.assign(st, {
    ranGuiMutation, ranHoverTool, ranAppLaunchTool, voiceRanSweepWithImage,
    batchGuiTrace, batchGuiOk, frontmostBeforeBatch,
  });
  return "ok";
}
