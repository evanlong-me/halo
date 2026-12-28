import { Native } from "../../native";
import { setCursorStatus } from "../cursor/coords";
import { sanitizeMessageHistory } from "../memory/context";
import {
  activeAgent,
  appendSessionPrompt,
  buildReplayPrompt,
  findAgentById,
  selectAgent,
  TRAJECTORY_TOOLS,
  updateAgent,
  type RecordedStep,
} from "../memory/sessions";
import {
  realtimeLiveActive,
  realtimeLiveConnecting,
  stopLocalLiveSession,
} from "../live";
import { captureObservationMessage } from "./capture";
import { getLiveContextSession } from "./conversation-store";
import { runLoop } from "./control-loop";
import { buildPlanProgressLabel } from "./prompt-builder";
import { agentStatus, agentStatusText, appendTimeline, runtimeState } from "./state";
import { startTask } from "./tasks";

export async function retryLastTask(): Promise<void> {
  if (agentStatus() === "running") return;
  const session = getLiveContextSession() ?? activeAgent();
  if (!session) {
    if (runtimeState.lastFailedTaskPrompt) {
      await startTask(runtimeState.lastFailedTaskPrompt, { forceNewTask: true });
    }
    return;
  }
  runtimeState.liveContextSessionId = session.id;
  selectAgent(session.id);
  const runId = ++runtimeState.activeRunId;
  agentStatus.set("running");
  agentStatusText.set("重新观察屏幕…");
  setCursorStatus("重试中…", undefined, "spinner");

  await Native.resetCursorTracking().catch(() => undefined);
  if (runId !== runtimeState.activeRunId) return;

  runtimeState.liveMessages = sanitizeMessageHistory(runtimeState.liveMessages);
  if (runtimeState.liveMessages.length === 0) {
    const initialMsg = await captureObservationMessage(
      `User request: ${session.prompt || session.title}`,
    );
    if (runId !== runtimeState.activeRunId) return;
    runtimeState.liveMessages.push(initialMsg);
  } else {
    const refreshMsg = await captureObservationMessage(
      "[重试恢复] 上一步请求或执行出错，以下是当前最新屏幕状态，请接着继续完成任务。",
    );
    if (runId !== runtimeState.activeRunId) return;
    runtimeState.liveMessages.push(refreshMsg);
  }
  void runLoop(runId, session.id);
}

export function getReplayableCachedSteps(steps: RecordedStep[]): RecordedStep[] {
  return steps.filter((step) => Boolean(step.tool) && TRAJECTORY_TOOLS.has(step.tool));
}

/**
 * Resolves the spoken broadcast text at the end of a one-click trajectory replay.
 * Always prefers the genuine outcome captured when the task was recorded; falls back to
 * a natural spoken completion sentence derived from the original demand if empty.
 */
export function resolveReplaySpokenOutcome(
  session: { title: string; prompt: string; lastOutcome: string },
  stepCount: number,
): string {
  const saved = session.lastOutcome?.trim();
  if (saved) return saved;
  const rawDemand = (session.prompt || session.title || "这个任务").trim();
  const cleanDemand = rawDemand.replace(/[。？！?!\s]+$/g, "");
  return stepCount > 0
    ? `搞定了，${cleanDemand}已经按步骤帮你执行完了。`
    : `搞定了，${cleanDemand}已经处理好了。`;
}

export async function replayAgentSteps(sessionId: string): Promise<void> {
  if (agentStatus() === "running") return;
  const source = findAgentById(sessionId);
  if (!source) return;

  if (realtimeLiveActive() || realtimeLiveConnecting()) {
    await stopLocalLiveSession();
  }

  selectAgent(source.id);
  updateAgent(source.id, (prev) => ({
    ...prev,
    replayCount: (prev.replayCount ?? 0) + 1,
  }));
  const originalIntent = source.prompt || source.title;
  const semanticPlaybook = buildReplayPrompt(source);

  await startTask(originalIntent, {
    replaceSessionId: source.id,
    executionPrompt: semanticPlaybook,
    isReplay: true,
    hideMainWindow: true,
  });
}

export async function resumeTask(followUpNote?: string): Promise<void> {
  if (agentStatus() !== "paused") return;
  const session = getLiveContextSession() ?? activeAgent();
  if (!session) return;
  runtimeState.liveContextSessionId = session.id;
  selectAgent(session.id);

  const runId = ++runtimeState.activeRunId;
  agentStatus.set("running");
  agentStatusText.set("重新观察屏幕并恢复…");
  setCursorStatus(buildPlanProgressLabel("恢复执行…"), undefined, "spinner");

  await Native.resetCursorTracking().catch(() => undefined);
  if (runId !== runtimeState.activeRunId) return;

  runtimeState.liveMessages = sanitizeMessageHistory(runtimeState.liveMessages);
  const cleanNote = followUpNote?.trim() ?? "";
  if (cleanNote) {
    runtimeState.liveOriginalGoal = appendSessionPrompt(
      runtimeState.liveOriginalGoal || session.prompt,
      cleanNote,
    );
    updateAgent(session.id, (prev) => ({
      ...prev,
      prompt: appendSessionPrompt(prev.prompt, cleanNote),
      updatedAt: Date.now(),
    }));
    appendTimeline({ kind: "user", title: `补充：${cleanNote}` });
  }

  const resumePrompt = cleanNote
    ? `[恢复执行] 用户暂停接管后已点击继续，并补充指示：「${cleanNote}」。以下是最新屏幕状态，请结合已有进度继续完成任务：`
    : "[恢复执行] 用户刚刚手动接管操作后已点击继续。以下是当前最新屏幕状态，请检查屏幕变化并接着完成剩余步骤：";

  const obsMsg = await captureObservationMessage(resumePrompt);
  if (runId !== runtimeState.activeRunId) return;

  runtimeState.liveMessages.push(obsMsg);
  void runLoop(runId, session.id);
}
