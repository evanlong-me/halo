import { Storage } from "nsh";
import type { ChatMessage, ToolCall } from "../../llm/protocol";
import { sanitizeMessageHistory } from "../memory/context";
import { buildAppAwareMemoryHint } from "../memory/knowledge";
import { searchMemories } from "../memory";
import { findAgentById } from "../memory/sessions";
import { upsertWorkingMemoryEcho, type WorkingMemoryEcho } from "../memory/flow";
import { liveTaskPlan, CONVERSATION_MAX_PERSISTED_MSGS, CONVERSATION_MAX_TOOL_CHARS, CONVERSATION_STORAGE_KEY, runtimeState } from "./state";

export function getAppAwareMemoryHintForApp(frontmostApp: string): string {
  const clean = frontmostApp.trim();
  if (!clean || clean.length < 2) return "";
  const memHits = searchMemories(clean, { limit: 3 });
  return buildAppAwareMemoryHint(
    clean,
    memHits.map((m) => ({ content: m.content, category: m.category })),
  );
}

/**
 * Sessionless execution context — strictly decoupled from read-only UI inspection
 * (`activeAgentId` / `openAgent`). Only bound by actual executions, never by browsing history.
 */

export function formatTurnContextAnchor(appName?: string, nowMs = Date.now()): string {
  const d = new Date(nowMs);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const cleanApp = (appName ?? "").trim();
  const appPart =
    cleanApp && cleanApp.toLowerCase() !== "halo" && cleanApp.toLowerCase() !== "desktop"
      ? ` · ${cleanApp}`
      : "";
  return `[${hh}:${mm}${appPart}]`;
}

export function serializeConversationForStorage(): string {
  const sanitized = sanitizeMessageHistory(runtimeState.liveMessages);
  // Keep recent tail without heavy base64 images so disk state stays tiny (<35KB)
  const tail = sanitized.slice(-CONVERSATION_MAX_PERSISTED_MSGS).map((m): ChatMessage => {
    if (m.role === "user") {
      return { role: "user", text: m.text.slice(0, 4000) };
    }
    if (m.role === "assistant") {
      return {
        role: "assistant",
        text: m.text.slice(0, 4000),
        toolCalls: m.toolCalls,
      };
    }
    return {
      role: "tool",
      toolCallId: m.toolCallId,
      toolName: m.toolName,
      content: m.content.slice(0, CONVERSATION_MAX_TOOL_CHARS),
    };
  });
  const cleanedTail = sanitizeMessageHistory(tail);
  return JSON.stringify({
    version: 1,
    updatedAt: Date.now(),
    memorySummary: runtimeState.liveMemorySummary.slice(0, 6000),
    compactedCount: runtimeState.liveCompactedCount,
    messages: cleanedTail,
  });
}

export function schedulePersistContinuousConversation(): void {
  if (runtimeState.conversationPersistenceSuppressed) return;
  if (runtimeState.persistConvTimer) clearTimeout(runtimeState.persistConvTimer);
  runtimeState.persistConvTimer = setTimeout(() => {
    runtimeState.persistConvTimer = null;
    if (runtimeState.conversationPersistenceSuppressed) return;
    try {
      const payload = serializeConversationForStorage();
      void Storage.setItem(CONVERSATION_STORAGE_KEY, payload).catch(() => undefined);
    } catch {
      // Non-fatal persistence failure
    }
  }, 350);
}

/**
 * Hydrates Halo's single continuous conversation (rolling summary + recent text turns)
 * from local Storage on startup so restarts never wipe ongoing context.
 */
export async function loadContinuousConversation(): Promise<void> {
  try {
    const raw = await Storage.getItem(CONVERSATION_STORAGE_KEY);
    if (!raw) return;
    // Never clobber an already active conversation created before async load resolved
    if (runtimeState.liveMessages.length > 0 || runtimeState.liveMemorySummary.trim().length > 0) return;
    const parsed = JSON.parse(raw) as {
      version?: number;
      memorySummary?: unknown;
      compactedCount?: unknown;
      messages?: unknown;
    };
    if (!parsed || typeof parsed !== "object") return;
    const loadedSummary = typeof parsed.memorySummary === "string" ? parsed.memorySummary : "";
    const loadedCompacted =
      typeof parsed.compactedCount === "number" && Number.isFinite(parsed.compactedCount)
        ? Math.max(0, Math.floor(parsed.compactedCount))
        : 0;
    const rawMsgs = Array.isArray(parsed.messages) ? (parsed.messages as ChatMessage[]) : [];
    const validMsgs = sanitizeMessageHistory(
      rawMsgs.filter(
        (m): m is ChatMessage =>
          Boolean(m && typeof m === "object") &&
          ((m.role === "user" && typeof m.text === "string") ||
            (m.role === "assistant" && typeof m.text === "string") ||
            (m.role === "tool" && typeof m.toolCallId === "string" && typeof m.content === "string")),
      ),
    );
    runtimeState.liveMessages = validMsgs;
    runtimeState.liveMemorySummary = loadedSummary;
    runtimeState.liveCompactedCount = loadedCompacted;
  } catch {
    // Corrupted or unavailable storage — start cleanly
  }
}

export function getContinuousConversationSnapshot(): {
  messageCount: number;
  memorySummary: string;
  compactedCount: number;
  messages: ChatMessage[];
} {
  return {
    messageCount: runtimeState.liveMessages.length,
    memorySummary: runtimeState.liveMemorySummary,
    compactedCount: runtimeState.liveCompactedCount,
    messages: [...runtimeState.liveMessages],
  };
}

export function getLiveContextSession() {
  return findAgentById(runtimeState.liveContextSessionId);
}

export function recordTaskEcho(entry: WorkingMemoryEcho): void {
  runtimeState.recentTaskEchoes = upsertWorkingMemoryEcho(runtimeState.recentTaskEchoes, entry);
}

/**
 * Resets per-run transient buffers (steers, active plan, correction flags) while PRESERVING
 * the single continuous conversation (`runtimeState.liveMessages`, `runtimeState.liveMemorySummary`, `runtimeState.liveCompactedCount`).
 */

export function appendMissingToolPlaceholders(
  remainingCalls: ToolCall[],
  reason: string,
): void {
  for (const tc of remainingCalls) {
    runtimeState.liveMessages.push({
      role: "tool",
      toolCallId: tc.id,
      toolName: tc.name,
      content: JSON.stringify({ interrupted: true, reason }),
    });
  }
}


export function annotateInterruptedAssistantHistory(
  messages: ChatMessage[],
  spokenExcerpt?: string | null,
): ChatMessage[] {
  const marker = "[说到这里被用户插话打断，后半段未播完已作废，直接响应新意图，不要续念旧内容]";
  const cleanExcerpt = (spokenExcerpt ?? "").trim();
  const next = [...messages];
  const lastIdx = next.length - 1;
  const last = lastIdx >= 0 ? next[lastIdx] : null;

  if (last && last.role === "assistant" && (!last.toolCalls || last.toolCalls.length === 0)) {
    if (last.text.includes("被用户插话打断") || last.text.includes("被用户打断")) {
      return next;
    }
    const base = cleanExcerpt || last.text.trim().slice(0, 60);
    next[lastIdx] = {
      ...last,
      text: base ? `${base}… ${marker}` : marker,
    };
    return next;
  }

  if (cleanExcerpt) {
    next.push({
      role: "assistant",
      text: `${cleanExcerpt}… ${marker}`,
    });
  }
  return next;
}

/**
 * Builds an explicit visibility notice whenever macOS reports on-screen windows marked
 * `NSWindowSharingNone` (`kCGWindowSharingNone`), such as WeChat Mac 4.x's main window.
 * macOS WindowServer omits those pixels from all ScreenCaptureKit frames, so warning the
 * vision model prevents clicking windows visible underneath and lets Halo explain cleanly.
 */

runtimeState.schedulePersistConversation = schedulePersistContinuousConversation;
