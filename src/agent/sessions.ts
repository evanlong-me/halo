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

export interface AgentSession {
  id: string;
  title: string;
  mode: AgentMode;
  createdAt: number;
  updatedAt: number;
  stepCount: number;
  timeline: TimelineItem[];
  messages: ChatMessage[];
  memorySummary: string;
  compactedCount: number;
}

const STORAGE_KEY = "halo.agents.v1";
const MAX_SAVED_AGENTS = 60;
const MAX_TIMELINE_PER_AGENT = 200;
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
    messages: stripImagesForStorage(a.messages),
  }));

  // Ensure total serialized JSON stays safely under Storage's 5 MB quota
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
          .map((item) => ({
            id: item.id,
            title: typeof item.title === "string" ? item.title : "未命名 Agent",
            mode: (item.mode === "guide" ? "guide" : "control") as AgentMode,
            createdAt: typeof item.createdAt === "number" ? item.createdAt : Date.now(),
            updatedAt: typeof item.updatedAt === "number" ? item.updatedAt : Date.now(),
            stepCount: typeof item.stepCount === "number" ? item.stepCount : 0,
            timeline: Array.isArray(item.timeline) ? item.timeline : [],
            messages: Array.isArray(item.messages) ? item.messages : [],
            memorySummary: typeof item.memorySummary === "string" ? item.memorySummary : "",
            compactedCount: typeof item.compactedCount === "number" ? item.compactedCount : 0,
          }))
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
      updated = updater(s);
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
