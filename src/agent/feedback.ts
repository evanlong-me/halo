import { signal } from "nsh";
import { haloFetch } from "../llm/network";
import { getBackgroundProvider, getControlProvider, settings } from "../llm/providers";
import { Native } from "../native";
import {
  logEvent,
  queryLogs,
  redactString,
  sanitizeEntryForCloud,
  type HaloLogEntry,
} from "./logger";
import { mcpServers } from "./mcp";
import { activeAgentId, findAgentById } from "./sessions";
import { getCurrentVersionSummary } from "./updater";
import { isAsrReady, isTtsReady } from "./voice";

export type FeedbackCategory =
  | "bug"
  | "gui_accuracy"
  | "voice"
  | "model"
  | "performance"
  | "other";

export type FeedbackSource = "user_manual" | "agent_prefilled";

export interface FeedbackEnvironmentSummary {
  appVersion: string;
  appBuild: number | null;
  packageVersion: string | null;
  packageBuild: number | null;
  nshVersion: string;
  osName: "macOS";
  osVersion: string;
  osBuild: string;
  arch: string;
  locale: string;
}

export interface FeedbackModelConfigSummary {
  controlProvider: string;
  controlModel: string;
  controlThinkingLevel: string;
  visionEnabled: boolean;
  backgroundProvider: string;
  backgroundModel: string;
  asrReady: boolean;
  ttsReady: boolean;
  ttsVoice: string;
  mcpServerCount: number;
}

export interface FeedbackSessionSummary {
  sessionId?: string;
  runId?: string;
  mode?: string;
  promptSummary?: string;
  stepCount?: number;
  lastOutcomeSummary?: string;
  hadUserCorrection?: boolean;
}

export interface FeedbackPayload {
  schemaVersion: 1;
  clientReportId: string;
  source: FeedbackSource;
  category: FeedbackCategory;
  title: string;
  description: string;
  contact?: string;
  session?: FeedbackSessionSummary;
  environment: FeedbackEnvironmentSummary;
  modelConfig: FeedbackModelConfigSummary;
  logs: {
    attached: boolean;
    truncated: boolean;
    totalMatched: number;
    entries: HaloLogEntry[];
  };
}

export interface FeedbackDraft {
  draftId: string;
  source: FeedbackSource;
  category: FeedbackCategory;
  title: string;
  description: string;
  contact: string;
  includeLogs: boolean;
  sessionId?: string;
  runId?: string;
  session?: FeedbackSessionSummary;
  environment: FeedbackEnvironmentSummary;
  modelConfig: FeedbackModelConfigSummary;
  logEntries: HaloLogEntry[];
  totalMatchedLogs: number;
  logsTruncated: boolean;
  estimatedBytes: number;
}

export interface PrepareFeedbackInput {
  sessionId?: string;
  source?: FeedbackSource;
  category?: FeedbackCategory;
  title?: string;
  description?: string;
  contact?: string;
  includeLogs?: boolean;
}

export interface FeedbackSubmitResult {
  ok: boolean;
  ticketId?: string;
  receivedAt?: string;
  error?: string;
}

export interface FeedbackAdapters {
  endpoint: string;
  fetchImpl: typeof fetch;
  readSystemVersionPlist: () => Promise<string>;
}

export const DEFAULT_FEEDBACK_ENDPOINT = "https://halo.evanlong.me/api/feedback";
const MAX_FEEDBACK_LOG_ENTRIES = 200;
const MAX_FEEDBACK_LOGS_BYTES = 180 * 1024;
const MAX_FEEDBACK_PAYLOAD_BYTES = 250 * 1024;

export interface FeedbackSubmittedReceipt {
  ticketId: string;
  title: string;
  submittedBy: "user" | "agent";
  receivedAt?: string;
}

export const pendingFeedbackDraft = signal<FeedbackDraft | null>(null);
export const feedbackSubmitting = signal<boolean>(false);
export const feedbackNotice = signal<{ ok: boolean; text: string; ticketId?: string } | null>(null);
export const feedbackWindowOpen = signal<boolean>(false);
export const feedbackRaiseSeq = signal<number>(0);
export const feedbackSubmittedReceipt = signal<FeedbackSubmittedReceipt | null>(null);

let receiptAutoCloseTimer: ReturnType<typeof setTimeout> | null = null;

function clearReceiptAutoCloseTimer(): void {
  if (receiptAutoCloseTimer) {
    clearTimeout(receiptAutoCloseTimer);
    receiptAutoCloseTimer = null;
  }
}

const defaultAdapters: FeedbackAdapters = {
  endpoint: DEFAULT_FEEDBACK_ENDPOINT,
  fetchImpl: (...args) => haloFetch(...args),
  readSystemVersionPlist: async () => {
    const res = await Native.fsReadText("/System/Library/CoreServices/SystemVersion.plist", 8192);
    return res.ok && res.exists ? res.content : "";
  },
};

let adapters: FeedbackAdapters = { ...defaultAdapters };
let cachedOsInfo: { osVersion: string; osBuild: string } | null = null;

export function setFeedbackAdaptersForTest(override: Partial<FeedbackAdapters> | null): void {
  adapters = override ? { ...defaultAdapters, ...override } : { ...defaultAdapters };
  cachedOsInfo = null;
}

export function resetFeedbackStateForTest(): void {
  clearReceiptAutoCloseTimer();
  pendingFeedbackDraft.set(null);
  feedbackSubmitting.set(false);
  feedbackNotice.set(null);
  feedbackWindowOpen.set(false);
  feedbackRaiseSeq.set(0);
  feedbackSubmittedReceipt.set(null);
  cachedOsInfo = null;
  adapters = { ...defaultAdapters };
}

function generateClientReportId(): string {
  const randHex = (len: number) => {
    let out = "";
    while (out.length < len) {
      out += Math.floor(Math.random() * 16).toString(16);
    }
    return out.slice(0, len);
  };
  return `${Date.now().toString(16).padStart(12, "0").slice(-8)}-${randHex(4)}-4${randHex(3)}-a${randHex(3)}-${randHex(12)}`;
}

export function parseMacOsSystemVersionPlist(xml: string): { osVersion: string; osBuild: string } {
  const readKey = (key: string): string => {
    const re = new RegExp(`<key>${key}<\\/key>\\s*<string>([^<]+)<\\/string>`, "i");
    const m = re.exec(xml);
    return m?.[1]?.trim() ?? "";
  };
  return {
    osVersion: readKey("ProductVersion") || "unknown",
    osBuild: readKey("ProductBuildVersion") || "unknown",
  };
}

export async function collectEnvironmentSummary(): Promise<FeedbackEnvironmentSummary> {
  const ver = getCurrentVersionSummary();
  if (!cachedOsInfo) {
    try {
      const xml = await adapters.readSystemVersionPlist();
      cachedOsInfo = parseMacOsSystemVersionPlist(xml);
    } catch {
      cachedOsInfo = { osVersion: "unknown", osBuild: "unknown" };
    }
  }
  let locale = "zh-CN";
  try {
    locale = Intl.DateTimeFormat().resolvedOptions().locale || "zh-CN";
  } catch {
    locale = "zh-CN";
  }
  return {
    appVersion: ver.shellVersion,
    appBuild: ver.shellBuild,
    packageVersion: ver.packageVersion,
    packageBuild: ver.packageBuild,
    nshVersion: ver.nshVersion,
    osName: "macOS",
    osVersion: cachedOsInfo.osVersion,
    osBuild: cachedOsInfo.osBuild,
    arch: "arm64",
    locale,
  };
}

export function collectModelConfigSummary(): FeedbackModelConfigSummary {
  const s = settings();
  const ctrl = getControlProvider();
  const bg = getBackgroundProvider();
  return {
    controlProvider: ctrl.preset.id,
    controlModel: (ctrl.creds.model || ctrl.preset.defaultModel || "").slice(0, 80),
    controlThinkingLevel: ctrl.creds.thinkingLevel || "minimal",
    visionEnabled: Boolean(ctrl.creds.visionEnabled),
    backgroundProvider: bg.preset.id,
    backgroundModel: (bg.creds.model || bg.preset.defaultModel || "").slice(0, 80),
    asrReady: isAsrReady(),
    ttsReady: isTtsReady(),
    ttsVoice: (s.localTtsVoice || "Vivian").slice(0, 40),
    mcpServerCount: mcpServers().filter((m) => m.enabled).length,
  };
}

function capCloudLogs(entries: HaloLogEntry[]): { entries: HaloLogEntry[]; truncated: boolean } {
  const sanitized = entries.slice(-MAX_FEEDBACK_LOG_ENTRIES).map(sanitizeEntryForCloud);
  let truncated = entries.length > sanitized.length;
  const kept: HaloLogEntry[] = [];
  let bytes = 2; // []

  // Keep the latest entries within MAX_FEEDBACK_LOGS_BYTES
  for (let i = sanitized.length - 1; i >= 0; i -= 1) {
    const item = sanitized[i]!;
    const itemBytes = JSON.stringify(item).length + 1;
    if (bytes + itemBytes > MAX_FEEDBACK_LOGS_BYTES) {
      truncated = true;
      break;
    }
    kept.push(item);
    bytes += itemBytes;
  }
  kept.reverse();
  return { entries: kept, truncated };
}

export function buildFeedbackPayload(draft: FeedbackDraft): FeedbackPayload {
  const attachedLogs = draft.includeLogs ? capCloudLogs(draft.logEntries) : { entries: [], truncated: false };
  const payload: FeedbackPayload = {
    schemaVersion: 1,
    clientReportId: draft.draftId,
    source: draft.source,
    category: draft.category,
    title: redactString(draft.title.trim() || "问题反馈", { maxLen: 120, anonymizePaths: true }),
    description: redactString(draft.description.trim(), { maxLen: 4000, anonymizePaths: true }),
    ...(draft.contact.trim()
      ? { contact: redactString(draft.contact.trim(), { maxLen: 120, anonymizePaths: true }) }
      : {}),
    ...(draft.session ? { session: draft.session } : {}),
    environment: draft.environment,
    modelConfig: draft.modelConfig,
    logs: {
      attached: draft.includeLogs && attachedLogs.entries.length > 0,
      truncated: draft.includeLogs ? draft.logsTruncated || attachedLogs.truncated : false,
      totalMatched: draft.includeLogs ? draft.totalMatchedLogs : 0,
      entries: attachedLogs.entries,
    },
  };

  // Final hard payload cap guard (250 KB)
  let serialized = JSON.stringify(payload);
  while (serialized.length > MAX_FEEDBACK_PAYLOAD_BYTES && payload.logs.entries.length > 10) {
    payload.logs.entries = payload.logs.entries.slice(Math.ceil(payload.logs.entries.length * 0.25));
    payload.logs.truncated = true;
    serialized = JSON.stringify(payload);
  }
  return payload;
}

export async function prepareFeedbackDraft(input: PrepareFeedbackInput = {}): Promise<FeedbackDraft> {
  const targetSessionId =
    input.sessionId?.trim() || activeAgentId() || undefined;
  const sessionObj = findAgentById(targetSessionId);
  const resolvedId = sessionObj?.id ?? targetSessionId;

  const [env, logRes] = await Promise.all([
    collectEnvironmentSummary(),
    queryLogs({
      sessionId: resolvedId,
      minLevel: "debug",
      limit: MAX_FEEDBACK_LOG_ENTRIES,
      view: "entries",
      ...(resolvedId ? {} : { sinceMinutes: 60 }),
    }),
  ]);

  const capped = capCloudLogs(logRes.entries);
  const modelConfig = collectModelConfigSummary();

  const sessionSummary: FeedbackSessionSummary | undefined =
    sessionObj || resolvedId
      ? {
          ...(resolvedId ? { sessionId: resolvedId } : {}),
          ...(sessionObj?.lastRunId
            ? { runId: sessionObj.lastRunId }
            : logRes.runs[logRes.runs.length - 1]
              ? { runId: logRes.runs[logRes.runs.length - 1] }
              : {}),
          ...(sessionObj?.mode ? { mode: sessionObj.mode } : {}),
          ...(sessionObj?.prompt
            ? {
                promptSummary: redactString(sessionObj.prompt, {
                  maxLen: 240,
                  anonymizePaths: true,
                }),
              }
            : {}),
          ...(typeof sessionObj?.stepCount === "number" ? { stepCount: sessionObj.stepCount } : {}),
          ...(sessionObj?.lastOutcome
            ? {
                lastOutcomeSummary: redactString(sessionObj.lastOutcome, {
                  maxLen: 300,
                  anonymizePaths: true,
                }),
              }
            : {}),
          ...(sessionObj?.hadUserCorrection ? { hadUserCorrection: true } : {}),
        }
      : undefined;

  const autoDescription =
    input.description?.trim() ||
    (logRes.recentErrors.length > 0
      ? `最近报错摘要：\n${logRes.recentErrors
          .slice(-3)
          .map((e) => `- [${e.module}] ${e.msg}${e.errorMessage ? ` (${e.errorMessage})` : ""}`)
          .join("\n")}`
      : "");

  const draft: FeedbackDraft = {
    draftId: generateClientReportId(),
    source: input.source ?? "user_manual",
    category: input.category ?? (logRes.errorCount > 0 ? "bug" : "other"),
    title:
      input.title?.trim() ||
      (sessionObj?.title ? `任务异常：${sessionObj.title.slice(0, 40)}` : "使用问题反馈"),
    description: autoDescription,
    contact: input.contact?.trim() ?? "",
    includeLogs: input.includeLogs ?? true,
    sessionId: resolvedId,
    runId: sessionSummary?.runId,
    session: sessionSummary,
    environment: env,
    modelConfig,
    logEntries: capped.entries,
    totalMatchedLogs: logRes.matchedCount,
    logsTruncated: logRes.truncated || capped.truncated,
    estimatedBytes: 0,
  };

  draft.estimatedBytes = JSON.stringify(buildFeedbackPayload(draft)).length;
  clearReceiptAutoCloseTimer();
  feedbackSubmittedReceipt.set(null);
  feedbackNotice.set(null);
  pendingFeedbackDraft.set(draft);
  feedbackWindowOpen.set(true);
  feedbackRaiseSeq.set(feedbackRaiseSeq() + 1);
  return draft;
}

export function updatePendingFeedbackDraft(
  patch: Partial<Pick<FeedbackDraft, "title" | "description" | "category" | "contact" | "includeLogs">>,
): void {
  const prev = pendingFeedbackDraft();
  if (!prev) return;
  const next: FeedbackDraft = {
    ...prev,
    ...patch,
  };
  next.estimatedBytes = JSON.stringify(buildFeedbackPayload(next)).length;
  pendingFeedbackDraft.set(next);
}

export function cancelPendingFeedbackDraft(): void {
  clearReceiptAutoCloseTimer();
  pendingFeedbackDraft.set(null);
  feedbackSubmittedReceipt.set(null);
  feedbackNotice.set(null);
  feedbackSubmitting.set(false);
  feedbackWindowOpen.set(false);
}

export function closeFeedbackWindow(): void {
  if (feedbackSubmitting()) return;
  cancelPendingFeedbackDraft();
}

export async function submitPendingFeedbackDraft(opts?: {
  submittedBy?: "user" | "agent";
}): Promise<FeedbackSubmitResult> {
  const draft = pendingFeedbackDraft();
  if (!draft) {
    return { ok: false, error: "没有待提交的反馈草稿" };
  }
  if (feedbackSubmitting()) {
    return { ok: false, error: "正在提交中，请稍候" };
  }

  clearReceiptAutoCloseTimer();
  feedbackSubmitting.set(true);
  feedbackNotice.set(null);
  const startedAt = Date.now();
  const payload = buildFeedbackPayload(draft);
  const submittedBy = opts?.submittedBy ?? "user";

  try {
    const clientHeader = `desktop/${payload.environment.appVersion}+${payload.environment.appBuild ?? 0}`;
    const res = await adapters.fetchImpl(adapters.endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Halo-Client": clientHeader,
        "X-Idempotency-Key": payload.clientReportId,
      },
      body: JSON.stringify(payload),
    });

    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      ticketId?: string;
      receivedAt?: string;
      error?: string;
    } | null;

    if (!res.ok || !data?.ok) {
      const errCode = data?.error || `HTTP ${res.status}`;
      const friendly =
        res.status === 429
          ? "提交过于频繁，请稍后再试"
          : res.status === 413
            ? "日志体积超限，请取消附带日志后重试"
            : `提交失败（${errCode}）`;
      logEvent({
        level: "warn",
        module: "system",
        event: "feedback.submit_failed",
        sessionId: draft.sessionId,
        runId: draft.runId,
        ok: false,
        durationMs: Date.now() - startedAt,
        msg: `Feedback submit failed: ${errCode}`,
        data: { httpStatus: res.status, category: draft.category },
      });
      feedbackNotice.set({ ok: false, text: friendly });
      return { ok: false, error: friendly };
    }

    const ticketId = data.ticketId || draft.draftId.slice(0, 12);
    logEvent({
      level: "info",
      module: "system",
      event: "feedback.submitted",
      sessionId: draft.sessionId,
      runId: draft.runId,
      ok: true,
      durationMs: Date.now() - startedAt,
      msg: `Feedback submitted (${ticketId})`,
      data: {
        ticketId,
        category: draft.category,
        attachedLogs: payload.logs.entries.length,
        source: draft.source,
      },
    });
    pendingFeedbackDraft.set(null);
    feedbackSubmittedReceipt.set({
      ticketId,
      title: payload.title,
      submittedBy,
      receivedAt: data.receivedAt,
    });
    feedbackWindowOpen.set(true);
    feedbackRaiseSeq.set(feedbackRaiseSeq() + 1);
    clearReceiptAutoCloseTimer();
    receiptAutoCloseTimer = setTimeout(() => {
      receiptAutoCloseTimer = null;
      if (pendingFeedbackDraft() === null) {
        feedbackSubmittedReceipt.set(null);
        feedbackWindowOpen.set(false);
      }
    }, 2600);
    feedbackNotice.set({
      ok: true,
      text:
        submittedBy === "agent"
          ? `Halo 已代为提交反馈（编号 ${ticketId}）`
          : `反馈已提交（编号 ${ticketId}），感谢帮助改进 Halo`,
      ticketId,
    });
    return {
      ok: true,
      ticketId,
      receivedAt: data.receivedAt,
    };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    logEvent({
      level: "error",
      module: "system",
      event: "feedback.submit_error",
      sessionId: draft.sessionId,
      runId: draft.runId,
      ok: false,
      durationMs: Date.now() - startedAt,
      msg: "Feedback network error",
      error: err,
    });
    const friendly = `网络异常，反馈未能发出：${errMsg.slice(0, 80)}`;
    feedbackNotice.set({ ok: false, text: friendly });
    return { ok: false, error: friendly };
  } finally {
    feedbackSubmitting.set(false);
  }
}

/**
 * Submit feedback on the user's behalf ONLY after explicit user authorization.
 * Reuses the currently open floating feedback draft (applying any final edits),
 * or prepares a new pre-filled draft first so the floating dialog transparently
 * displays progress and the final ticket confirmation.
 */
export async function submitFeedbackOnUserBehalf(
  input: PrepareFeedbackInput & { userAuthorized: boolean },
): Promise<FeedbackSubmitResult> {
  if (!input.userAuthorized) {
    return { ok: false, error: "需要用户明确授权后才能代为提交反馈" };
  }
  const existing = pendingFeedbackDraft();
  if (existing) {
    const patch: Partial<Pick<FeedbackDraft, "title" | "description" | "category" | "contact" | "includeLogs">> = {};
    if (typeof input.title === "string" && input.title.trim()) patch.title = input.title.trim();
    if (typeof input.description === "string" && input.description.trim()) {
      patch.description = input.description.trim();
    }
    if (input.category) patch.category = input.category;
    if (typeof input.contact === "string") patch.contact = input.contact.trim();
    if (typeof input.includeLogs === "boolean") patch.includeLogs = input.includeLogs;
    if (Object.keys(patch).length > 0) {
      updatePendingFeedbackDraft(patch);
    }
    feedbackWindowOpen.set(true);
    feedbackRaiseSeq.set(feedbackRaiseSeq() + 1);
  } else {
    await prepareFeedbackDraft({
      ...input,
      source: input.source ?? "agent_prefilled",
    });
  }
  return submitPendingFeedbackDraft({ submittedBy: "agent" });
}
