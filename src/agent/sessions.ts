import { Storage, signal } from "nsh";
import type { ChatMessage } from "../llm/client";
import type { AgentMode } from "../llm/providers";
import { stripImagesForStorage } from "./context";

export interface TimelineItem {
  id: string;
  kind: "user" | "assistant" | "tool" | "system";
  title: string;
  detail?: string;
  ok?: boolean;
  timestamp?: number;
}

/**
 * A meaningful, reusable desktop action or visual preview step learned during an Agent run
 * (mouse clicks/drags/scrolls, typing/hotkeys, app/URL navigation, and screen/UI previews).
 * Stored in order so the user can inspect and one-click replay the learned workflow later
 * (e.g., repeating a tax-filing or multi-form submission sequence).
 */
export interface RecordedStep {
  id: string;
  kind:
    | "move"
    | "click"
    | "drag"
    | "scroll"
    | "type"
    | "hotkey"
    | "open"
    | "preview"
    | "shell"
    | "script"
    | "clipboard"
    | "wait";
  label: string;
  tool: string;
  args: Record<string, unknown>;
  logicalX?: number;
  logicalY?: number;
  logicalX2?: number;
  logicalY2?: number;
  app?: string;
  windowTitle?: string;
  timestamp: number;
}

export interface AgentSession {
  id: string;
  title: string;
  mode: AgentMode;
  createdAt: number;
  updatedAt: number;
  /** Comprehensive count of reusable mouse/input/navigation & preview steps (NOT internal LLM iterations). */
  stepCount: number;
  recordedSteps: RecordedStep[];
  timeline: TimelineItem[];
  messages: ChatMessage[];
  memorySummary: string;
  compactedCount: number;
}

const STORAGE_KEY = "halo.agents.v1";
const MAX_SAVED_AGENTS = 60;
const MAX_TIMELINE_PER_AGENT = 200;
const MAX_RECORDED_STEPS_PER_AGENT = 120;
const MAX_STORAGE_BYTES = 3_500_000;

export const agents = signal<AgentSession[]>([]);
export const activeAgentId = signal<string | null>(null);
export const agentsLoaded = signal(false);

export function activeAgent(): AgentSession | null {
  const id = activeAgentId();
  if (!id) return null;
  return agents().find((a) => a.id === id) ?? null;
}

function nextAgentId(): string {
  return `agent_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

function makeTitle(prompt: string): string {
  const firstLine = prompt.trim().split(/\r?\n/)[0] ?? "";
  return firstLine.length > 36 ? `${firstLine.slice(0, 36)}…` : firstLine || "新对话";
}

function prepareForDisk(list: AgentSession[]): AgentSession[] {
  const trimmed = list.slice(0, MAX_SAVED_AGENTS).map((a) => ({
    ...a,
    timeline: a.timeline.slice(-MAX_TIMELINE_PER_AGENT),
    recordedSteps: a.recordedSteps.slice(-MAX_RECORDED_STEPS_PER_AGENT),
    messages: stripImagesForStorage(a.messages),
  }));

  let candidate = trimmed;
  while (candidate.length > 1) {
    const raw = JSON.stringify(candidate);
    if (raw.length <= MAX_STORAGE_BYTES) {
      return candidate;
    }
    candidate = candidate.slice(0, candidate.length - 1);
  }
  return candidate;
}

let persistChain: Promise<void> = Promise.resolve();

export function persistAgents(list: AgentSession[]): Promise<void> {
  const snapshot = prepareForDisk(list);
  persistChain = persistChain
    .then(async () => {
      await Storage.setItem(STORAGE_KEY, JSON.stringify(snapshot));
    })
    .catch((err) => {
      console.warn("Failed to persist agents:", err);
    });
  return persistChain;
}

export async function loadAgents(): Promise<void> {
  try {
    const raw = await Storage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const valid: AgentSession[] = parsed
          .filter((item): item is AgentSession => Boolean(item && typeof item.id === "string"))
          .map((item) => {
            const steps: RecordedStep[] = Array.isArray(item.recordedSteps)
              ? item.recordedSteps
              : [];
            return {
              id: item.id,
              title: typeof item.title === "string" ? item.title : "未命名 Agent",
              mode: (
                item.mode === "realtime"
                  ? "realtime"
                  : "control"
              ) as AgentMode,
              createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
              updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : Date.now(),
              recordedSteps: steps,
              stepCount: steps.length,
              timeline: Array.isArray(item.timeline) ? item.timeline : [],
              messages: Array.isArray(item.messages) ? item.messages : [],
              memorySummary: typeof item.memorySummary === "string" ? item.memorySummary : "",
              compactedCount: typeof item.compactedCount === "number" ? item.compactedCount : 0,
            };
          })
          .sort((a, b) => b.updatedAt - a.updatedAt);
        agents.set(valid);
      }
    }
  } catch (err) {
    console.warn("Failed to load agents:", err);
  } finally {
    agentsLoaded.set(true);
  }
}

export function createAgent(prompt: string, mode: AgentMode): AgentSession {
  const now = Date.now();
  const session: AgentSession = {
    id: nextAgentId(),
    title: makeTitle(prompt),
    mode,
    createdAt: now,
    updatedAt: now,
    stepCount: 0,
    recordedSteps: [],
    timeline: [],
    messages: [],
    memorySummary: "",
    compactedCount: 0,
  };
  const next = [session, ...agents()].slice(0, MAX_SAVED_AGENTS);
  agents.set(next);
  activeAgentId.set(session.id);
  void persistAgents(next);
  return session;
}

export function updateAgent(
  id: string,
  updater: (session: AgentSession) => AgentSession,
): AgentSession | null {
  let updated: AgentSession | null = null;
  const next = agents()
    .map((s) => {
      if (s.id !== id) return s;
      const res = updater(s);
      updated = {
        ...res,
        stepCount: res.recordedSteps.length,
      };
      return updated;
    })
    .sort((a, b) => b.updatedAt - a.updatedAt);

  if (updated) {
    agents.set(next);
    void persistAgents(next);
  }
  return updated;
}

export function selectAgent(id: string): AgentSession | null {
  const found = agents().find((a) => a.id === id) ?? null;
  if (found) {
    activeAgentId.set(found.id);
  }
  return found;
}

export function closeActiveAgent(): void {
  activeAgentId.set(null);
}

export function deleteAgent(id: string): void {
  const next = agents().filter((a) => a.id !== id);
  agents.set(next);
  if (activeAgentId() === id) {
    activeAgentId.set(null);
  }
  void persistAgents(next);
}

/**
 * Formats an Agent's learned mouse/input/preview steps into a structured reusable SOP prompt
 * so Halo can replay the exact workflow (e.g. recurring tax filing / form submissions) cleanly.
 */
export function buildReplayPrompt(session: AgentSession): string {
  const lines = session.recordedSteps.map((step, i) => {
    const loc =
      typeof step.logicalX === "number" && typeof step.logicalY === "number"
        ? ` @(logical ${Math.round(step.logicalX)}, ${Math.round(step.logicalY)})`
        : "";
    const appCtx = step.app ? ` [${step.app}]` : "";
    const argsStr = Object.keys(step.args).length > 0 ? ` args=${JSON.stringify(step.args)}` : "";
    return `${i + 1}. [${step.kind}] ${step.label}${appCtx}${loc}${argsStr}`;
  });

  return [
    `请复用我之前教你的操作流程「${session.title}」，按以下已记录的操作与预览步骤依次执行；如果页面坐标有轻微偏移请结合界面智能微调，关键表单确认无误后再提交：`,
    ...lines,
  ].join("\n");
}

export function formatRelativeTime(ts: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 7) return `${diffDay} 天前`;
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
