import { signal } from "nsh";
import { callModel, type ChatMessage } from "../../../llm/protocol";
import { isVoiceInteractionMode, settings } from "../../../llm/providers";
import { Native } from "../../../native";
import { isLocalSpeakerActive, LocalSpeechPipeline, nextLocalTurnGen, parseSemanticVoiceDirective, realtimeLiveActive, realtimeLiveConnecting, realtimeLiveMuted, realtimeLiveStatus, realtimeSessionMode, syncLiveCursorState, waitForLocalSpeechIdle } from "../../live";
import { clearCursorActivity, CURSOR_PRIORITY, flashCursorStatus, setCursorActivity } from "../../cursor/status";
import { shouldShowExecutionVisualReply, showSilentVisualFallbackNote } from "../../cursor/fallback-note";
import { appendSessionPrompt } from "../../memory/sessions";
import { parsePointTag, parseVoiceToneTag, speakTextIfReady } from "../../voice";
import { grabLiveSharedScreenFrame } from "../capture";
import { steerTask, stopTask } from "../tasks";
import { agentStatus, agentStatusText, appendTimeline, liveTaskPlan, realtimeActionRunning, runtimeState, updateTimelineTitle } from "../state";
const SPOKEN_OUTPUT_NOTE =
  "Output plain natural spoken prose matching the user's language, without markdown, emojis, or bracket tags.";
import type { RealtimeSessionCtx } from "./context";
import { stopRealtimeLiveCall } from "./session";

export function attachSideChannelHandlers(ctx: RealtimeSessionCtx): void {
  const isSideChannelAudioActive = (): boolean =>
    Boolean(ctx.activeSideAbort) || (ctx.activeSideTurnGen > 0 && isLocalSpeakerActive());

  const estimateInterruptedExcerpt = (): string => {
    const activePartial =
      ctx.activeSideSpeech?.getDispatchedText().trim() ||
      ctx.activeSideSpeech?.getSpokenText().trim() ||
      ctx.activeSpeech?.getDispatchedText().trim() ||
      ctx.activeSpeech?.getSpokenText().trim() ||
      "";
    if (activePartial) return activePartial;
    if (ctx.lastSpokenTurnState && isLocalSpeakerActive()) {
      const elapsedSec = Math.max(0.2, (Date.now() - ctx.lastSpokenTurnState.startedAt) / 1000);
      // Approximate ~4.8 Chinese chars/sec spoken rate so history reflects what the user actually heard
      const estChars = Math.max(12, Math.min(ctx.lastSpokenTurnState.fullText.length, Math.round(elapsedSec * 4.8)));
      return ctx.lastSpokenTurnState.fullText.slice(0, estChars).trim();
    }
    return "";
  };

  const hasActiveRealtimeTask = (): boolean =>
    ctx.isTurnBusy && (ctx.isExecutingTools || ctx.activeStepIndex > 0 || liveTaskPlan().length > 0 || ctx.turnHasSpokenOrActed);

  const hasAnyActiveBackgroundTask = (): boolean =>
    hasActiveRealtimeTask() || agentStatus() === "running";

  const enqueueLiveSystemVoice = (text: string) => {
    const clean = text.trim();
    if (!clean || ctx.sessionAbort.signal.aborted) return;
    if (!isVoiceInteractionMode()) {
      flashCursorStatus(clean.slice(0, 14));
      return;
    }
    const voice = settings().localTtsVoice || "Vivian";
    void Native.voiceTtsEnqueue(ctx.activeSharedTurnGen, clean, voice, "").catch(() => undefined);
  };

  const speakShortAck = (text: string) => {
    const clean = text.trim();
    if (!clean || ctx.sessionAbort.signal.aborted) return;
    if (!isVoiceInteractionMode()) {
      flashCursorStatus(clean.slice(0, 14));
      return;
    }
    const ackGen = nextLocalTurnGen();
    ctx.activeSharedTurnGen = ackGen;
    const voice = settings().localTtsVoice || "Vivian";
    void Native.voiceStopSpeak()
      .catch(() => undefined)
      .then(() => {
        if (ctx.sessionAbort.signal.aborted) return;
        return Native.voiceTtsEnqueue(ackGen, clean, voice, "").catch(() => {
          void speakTextIfReady(clean, false);
        });
      });
  };

  const cancelSideChannelReply = (): boolean => {
    const wasRunning = Boolean(ctx.activeSideAbort || ctx.activeSideSpeech || ctx.activeSideTurnGen > 0);
    ctx.sideReplySeq += 1;
    ctx.activeSideTurnGen = 0;
    ctx.activeSideSpeech?.cancel();
    ctx.activeSideSpeech = null;
    ctx.activeSideAbort?.abort("interrupted");
    ctx.activeSideAbort = null;
    clearCursorActivity("rt_side_reply");
    return wasRunning;
  };

  /**
   * Concurrent side-channel reply for NORMAL interruptions (unrelated questions / chitchat /
   * screen commentary) while a background or multi-step task is running. Equipped with live
   * real-time screen frames and recent conversation context, while NEVER aborting or polluting
   * the active background task's plan or tool execution!
   */
  const runSideChannelReply = (spokenText: string) => {
    cancelSideChannelReply();
    const mySideId = ++ctx.sideReplySeq;
    const sideTurnGen = nextLocalTurnGen();
    ctx.activeSideTurnGen = sideTurnGen;
    const sideAbort = new AbortController();
    ctx.activeSideAbort = sideAbort;
    const onSessionAbort = () => sideAbort.abort("session_stopped");
    ctx.sessionAbort.signal.addEventListener("abort", onSessionAbort, { once: true });

    const bgTaskSummary = (
      ctx.liveVoiceOriginalGoal ||
      runtimeState.liveOriginalGoal ||
      agentStatusText() ||
      "正在执行的后台任务"
    ).slice(0, 120);

    setCursorActivity({
      id: "rt_side_reply",
      label: "快捷回复…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
      keepDetached: false,
      isWork: true,
    });
    realtimeLiveStatus.set("快捷回复…");

    void (async () => {
      ctx.refreshLiveControlProvider();
      let streamingId: string | null = null;
      const sideSpeech = new LocalSpeechPipeline({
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
        onSpeakingStart: () => {
          // Real CoreAudio playback (`poll.speaking`) drives the "正在说话…" waveform state;
          // side-channel enqueue acceptance simply clears the transient "快捷回复…" spinner.
          if (!sideAbort.signal.aborted && ctx.sideReplySeq === mySideId) {
            clearCursorActivity("rt_side_reply");
          }
        },
      });
      ctx.activeSideSpeech = sideSpeech;

      try {
        const recentTurns = runtimeState.liveRealtimeTranscriptBuffer
          .slice(-6)
          .map((t) => `${t.role === "user" ? "用户" : "Halo"}：${t.text.slice(0, 160)}`)
          .join("\n");
        const sideFrame = ctx.effectiveVision
          ? await grabLiveSharedScreenFrame({
              maxFrameAgeMs: 2000,
            })
          : null;
        if (sideAbort.signal.aborted || ctx.sideReplySeq !== mySideId) return;

        const sidePrompt = [
          "你是 Halo 的实时语音伴随对话通道。当前后台正在独立运行一项操作任务，用户在一边插话。",
          `当前后台任务：${bgTaskSummary}`,
          recentTurns ? `最近几句对话上下文：\n${recentTurns}` : "",
          "路由判断规则（完全基于自然语义理解，不要死板匹配关键词）：",
          "1. 如果用户表达了要**结束整个实时语音会话/道别/暂时没事了**（例如告别、先这样、不用了你歇着吧等），请**只在回复最开头输出 `[END_SESSION]`**，紧跟一句简短自然的道别（Halo 会在你说完后再自动挂断退出）。",
          "2. 如果用户其实是在**取消/停止**当前任务（但不一定是挂断会话），请**只在回复最开头输出 `[CANCEL_TASK]`**，系统会立刻帮你停掉任务，紧跟一句简短自然的回应（如「好，已经停下了」）。",
          "3. 如果用户其实是在**修改当前任务的步骤、要求、目标或操作方向**，请**只在回复最开头输出 `[STEER_TASK]`**，系统会立刻打断旧动作并把用户这句话交给主执行器热更新计划执行，紧跟一句简短自然的回应（如「好，马上改」）。严禁回复「正在进行中暂时没办法改」或反问用户重说！",
          "4. 如果只是纯闲聊、问时间/知识/屏幕信息且不影响后台任务，则不要加任何标签，像朋友一样自然陪聊即可。",
          !settings().autoSpeakOutcome
            ? "当前已关闭自动播报语音（静默模式）：回复将自动以屏幕文字标注形式呈现在屏幕上，请控制在 1 句精炼短语内。"
            : SPOKEN_OUTPUT_NOTE,
        ]
          .filter(Boolean)
          .join("\n\n");

        const sideUserMsg: ChatMessage = sideFrame && sideFrame.images.length > 0
          ? {
              role: "user",
              text: `${spokenText}\n${sideFrame.metaLine}`,
              images: sideFrame.images,
            }
          : { role: "user", text: spokenText };

        let sideControlBuffer = "";
        let sideControlResolved = false;
        let sideRequestedEndSession = false;
        const dispatchSideAction = (kind: "cancel" | "steer" | "end_session") => {
          if (kind === "end_session") {
            sideRequestedEndSession = true;
            return;
          }
          if (kind === "cancel") {
            ctx.liveTurnSteers.length = 0;
            liveTaskPlan.set([]);
            if (ctx.isTurnBusy || ctx.isExecutingTools || realtimeActionRunning()) {
              ctx.cancelLiveActionOnly();
            }
            if (agentStatus() === "running" || agentStatus() === "paused") {
              stopTask({ keepLiveCall: true });
            }
            flashCursorStatus("已停下");
          } else {
            if (ctx.isTurnBusy) {
              ctx.liveVoiceOriginalGoal = ctx.liveVoiceOriginalGoal
                ? appendSessionPrompt(ctx.liveVoiceOriginalGoal, spokenText)
                : spokenText;
              ctx.liveTurnSteers.push(spokenText);
              const steerSoftLifted = ctx.activeTurnHandBus?.supersedeOlderBeats(Number.MAX_SAFE_INTEGER, {
                softLiftActive: true,
                reason: "user_voice_steer",
              }).softLiftedActive;
              if (!steerSoftLifted) {
                void Native.cancelActiveExecution().catch(() => undefined);
              }
              ctx.activeSpeech?.cancel();
              ctx.activeSpeech = null;
              ctx.activeStepAbort?.abort("steered");
            } else if (agentStatus() === "running" || agentStatus() === "paused") {
              steerTask(spokenText);
            }
            flashCursorStatus("按引导调整…");
          }
        };

        const res = await callModel({
          preset: ctx.preset,
          creds: ctx.creds,
          systemPrompt: sidePrompt,
          messages: [sideUserMsg],
          tools: [],
          thinkingLevelOverride: ctx.creds.thinkingLevel,
          signal: sideAbort.signal,
          onTextDelta: (delta) => {
            if (sideAbort.signal.aborted || ctx.sideReplySeq !== mySideId) return;
            if (!sideControlResolved) {
              sideControlBuffer += delta;
              const parsed = parseSemanticVoiceDirective(sideControlBuffer, false);
              if (parsed.pending) {
                return;
              }
              sideControlResolved = true;
              if (parsed.directive === "cancel_task") {
                dispatchSideAction("cancel");
              } else if (parsed.directive === "steer_task") {
                dispatchSideAction("steer");
              } else if (parsed.directive === "end_session") {
                dispatchSideAction("end_session");
              }
              if (parsed.spokenText) sideSpeech.pushDelta(parsed.spokenText);
              return;
            }
            sideSpeech.pushDelta(delta);
          },
        });
        if (!sideControlResolved && sideControlBuffer) {
          const parsed = parseSemanticVoiceDirective(sideControlBuffer, true);
          if (parsed.directive === "cancel_task") {
            dispatchSideAction("cancel");
          } else if (parsed.directive === "steer_task") {
            dispatchSideAction("steer");
          } else if (parsed.directive === "end_session") {
            dispatchSideAction("end_session");
          }
          if (parsed.spokenText) sideSpeech.pushDelta(parsed.spokenText);
          sideControlResolved = true;
        }
        const finalDisplay = await sideSpeech.finish(false);
        if (sideAbort.signal.aborted || ctx.sideReplySeq !== mySideId) return;
        const cleanReply = (
          finalDisplay || parseVoiceToneTag(parsePointTag(res.text).spokenText).cleanText
        )
          .replace(/^\s*\[(?:CANCEL_TASK|STEER_TASK|END_SESSION)\]\s*/i, "")
          .trim();
        if (sideSpeech.hasEnqueuedSpeech() && cleanReply) {
          ctx.lastSpokenTurnState = {
            turnGen: sideTurnGen,
            clauses: sideSpeech.getEnqueuedClauses(),
            fullText: cleanReply,
            startedAt: Date.now(),
          };
        }
        if (cleanReply && !streamingId) {
          appendTimeline({ kind: "assistant", title: cleanReply });
        }
        if (cleanReply) {
          runtimeState.liveRealtimeTranscriptBuffer.push({ role: "assistant", text: cleanReply });
          if (
            !isVoiceInteractionMode() &&
            !sideAbort.signal.aborted &&
            ctx.sideReplySeq === mySideId &&
            shouldShowExecutionVisualReply({
              voiceMode: false,
              replyText: cleanReply,
            })
          ) {
            await showSilentVisualFallbackNote(cleanReply, { keepExisting: true });
          }
        }
        if (sideRequestedEndSession) {
          await waitForLocalSpeechIdle(10_000, sideAbort.signal, { minGraceMs: 260 });
          if (!sideAbort.signal.aborted && ctx.sideReplySeq === mySideId && (realtimeLiveActive() || realtimeLiveConnecting())) {
            await stopRealtimeLiveCall();
          }
        }
      } catch {
        // Silent on abort / transient side-channel failure so background task stays undisturbed
      } finally {
        ctx.sessionAbort.signal.removeEventListener("abort", onSessionAbort);
        if (ctx.activeSideSpeech === sideSpeech) ctx.activeSideSpeech = null;
        if (ctx.activeSideAbort === sideAbort) ctx.activeSideAbort = null;
        if (ctx.sideReplySeq === mySideId) {
          clearCursorActivity("rt_side_reply");
          if (realtimeLiveActive() && !ctx.isTurnBusy && agentStatus() !== "running") {
            syncLiveCursorState(
              realtimeLiveMuted()
                ? "muted"
                : realtimeSessionMode() === "ptt"
                  ? "ptt_standby"
                  : "listening",
            );
            if (realtimeSessionMode() === "ptt") {
              ctx.schedulePttAutoCloseIfIdle("side_reply_completed");
            }
          }
        }
      }
    })();
  };

  Object.assign(ctx.hooks, {
    isSideChannelAudioActive,
    estimateInterruptedExcerpt,
    hasActiveRealtimeTask,
    hasAnyActiveBackgroundTask,
    enqueueLiveSystemVoice,
    speakShortAck,
    cancelSideChannelReply,
    runSideChannelReply,
  });
}
