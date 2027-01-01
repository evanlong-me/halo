/**
 * Unified Proactive Context & Initiative Engine for Halo's Autonomous Agent.
 *
 * Always-on (no legacy "半主动" mode toggle):
 *  - L1 Contextual Quick Suggestions: The instant the user opens Halo, read zero-vision metadata
 *    (frontmost app + clipboard fingerprint + current focus) in <30ms and surface 3 tailored actions.
 *  - L2 Silent Background Prep: Quietly prepare 1 lightweight draft/insight in the background for
 *    high-signal moments (copied stack trace, long foreign text, or late-night fatigue) governed by a
 *    strict Silence Budget (2h cooldown per kind, auto-backoff after 2 ignores, 15m auto-expiry).
 */

import { Storage, signal } from "nsh";
import { L, resolvedLanguage, type ResolvedLanguage } from "../../i18n";
import { callModel } from "../../llm/protocol";
import { getBackgroundProvider, hasCredentialsAuth, settings } from "../../llm/providers";
import { Native } from "../../native";
import {
  clearCursorActivity,
  CURSOR_PRIORITY,
  flashCursorStatus,
  setCursorActivity,
} from "../cursor/status";
import { memoryProfile } from "./index";

export interface PullSuggestion {
  label: string;
  hint: string;
  prompt?: string;
}

export type AmbientCardKind = "clipboard_error" | "clipboard_text" | "late_night";

export interface AmbientCard {
  id: string;
  kind: AmbientCardKind;
  title: string;
  draft: string;
  actionPrompt: string;
  createdAt: number;
  expiresAt: number;
}

export interface SilenceBudgetRecord {
  lastShownAt: number;
  ignoredCount: number;
}

export type SilenceBudgetState = Partial<Record<AmbientCardKind, SilenceBudgetRecord>>;

export const DEFAULT_QUICK_PROMPTS: PullSuggestion[] = [
  { label: "查看当前系统资源占用与最耗电应用", hint: "系统" },
  { label: "总结我当前屏幕上打开的内容", hint: "总结" },
  { label: "整理桌面上的截屏与临时文件", hint: "整理" },
];

export function getDefaultQuickPrompts(): PullSuggestion[] {
  return [
    {
      label: L("查看当前系统资源占用与最耗电应用", "Inspect current CPU, memory, and battery usage"),
      hint: L("系统", "System"),
    },
    {
      label: L("总结我当前屏幕上打开的内容", "Summarize what is currently open on my screen"),
      hint: L("总结", "Summary"),
    },
    {
      label: L("整理桌面上的截屏与临时文件", "Organize screenshots and temporary files on Desktop"),
      hint: L("整理", "Tidy"),
    },
  ];
}

const BUDGET_STORAGE_KEY = "halo.proactive.budget.v1";
const BASE_COOLDOWN_MS = 2 * 60 * 60 * 1000; // 2 hours
const BACKOFF_COOLDOWN_MS = 12 * 60 * 60 * 1000; // 12 hours after 2 consecutive ignores
const AMBIENT_CARD_TTL_MS = 15 * 60 * 1000; // 15 minutes
const POLL_INTERVAL_MS = 12_000;
const LATE_NIGHT_ACTIVE_MS = 2.5 * 60 * 60 * 1000; // 2.5 hours continuous late-night work
const LATE_NIGHT_RECENT_INTERACTION_MS = 45 * 60 * 1000; // require recent user activity within 45m
const SILENT_PREP_TIMEOUT_MS = 12_000;

const DEV_APP_RE =
  /\b(code|cursor|xcode|terminal|iterm|warp|ghostty|zed|intellij|webstorm|pycharm|antigravity|windsurf)\b/i;
const BROWSER_APP_RE = /\b(safari|chrome|arc|edge|firefox|brave|dia|zen)\b/i;
const ERROR_CLIPBOARD_RE =
  /(traceback \(most recent call last\)|uncaught\s+\w*error|typeerror:|syntaxerror:|referenceerror:|panic:|panicked at|fatal error|exit code [1-9]|command failed|error\[e\d+\]|error ts\d+:|exception in thread|goroutine \d+|econnrefused|enotfound|\berr_[a-z0-9_]+\b|500 internal server error|502 bad gateway|\bat\s+\S+:\d+:\d+)/i;
const URL_ONLY_RE = /^https?:\/\/\S{8,500}$/i;

export const pullSuggestions = signal<PullSuggestion[]>([]);
export const ambientCard = signal<AmbientCard | null>(null);

let silenceBudget: SilenceBudgetState = {};
let monitorTimer: ReturnType<typeof setInterval> | null = null;
let lastClipboardFingerprint = "";
let lateNightStartAt: number | null = null;
let lastUserInteractionAt = Date.now();
let prepInFlight = false;
let lastSuggestionContext: Parameters<typeof buildContextualSuggestions>[0] | null = null;
let lastSuggestionLang: ResolvedLanguage | null = null;

export function markUserInteraction(nowMs = Date.now()): void {
  lastUserInteractionAt = nowMs;
}

export function getLastUserInteractionAt(): number {
  return lastUserInteractionAt;
}

function fingerprintText(text: string): string {
  const clean = text.trim();
  if (!clean) return "";
  return `${clean.length}:${clean.slice(0, 64)}:${clean.slice(-32)}`;
}

export function isLikelyEnglishLongText(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 120 || clean.length > 6000) return false;
  if (URL_ONLY_RE.test(clean) || ERROR_CLIPBOARD_RE.test(clean)) return false;
  const asciiLetters = (clean.match(/[A-Za-z]/g) ?? []).length;
  const cjkChars = (clean.match(/[\u4e00-\u9fff]/g) ?? []).length;
  return asciiLetters >= 80 && asciiLetters / clean.length >= 0.55 && cjkChars < 12;
}

export function isLikelyErrorClipboard(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 24 || clean.length > 8000) return false;
  return ERROR_CLIPBOARD_RE.test(clean);
}

/**
 * Pure deterministic L1 Pull-Proactive suggestion generator (0ms, 0 LLM tokens).
 * Prioritizes actionable clipboard / active-app / focus signals and pads to 3 crisp rows.
 */
export function buildContextualSuggestions(ctx: {
  frontmostApp?: string;
  windowTitle?: string;
  clipboardText?: string;
  currentFocus?: string;
  hour?: number;
  activeAmbientKind?: AmbientCardKind | null;
}): PullSuggestion[] {
  const out: PullSuggestion[] = [];
  const seen = new Set<string>();
  const push = (item: PullSuggestion) => {
    if (out.length >= 3 || seen.has(item.label)) return;
    seen.add(item.label);
    out.push(item);
  };

  const clip = (ctx.clipboardText ?? "").trim();
  const app = (ctx.frontmostApp ?? "").trim();
  const focus = (ctx.currentFocus ?? "").trim();
  const ambientKind = ctx.activeAmbientKind ?? null;

  // Avoid duplicating the exact clipboard CTA when L2 already surfaced a richer AI ambient card above
  if (isLikelyErrorClipboard(clip) && ambientKind !== "clipboard_error") {
    push({
      label: L("排查剪贴板里的报错并给出修复方案", "Diagnose the error in clipboard and suggest a fix"),
      hint: L("排错", "Debug"),
      prompt: `请分析我剪贴板里的这段报错信息，直接定位根因并给出修复步骤：\n\n${clip.slice(0, 2400)}`,
    });
  } else if (URL_ONLY_RE.test(clip)) {
    push({
      label: L("读取剪贴板链接并提炼要点存入知识库", "Read the copied link and save key points to notes"),
      hint: L("阅读", "Read"),
      prompt: `请使用 web_fetch 读取这个网页，提炼核心要点给我，并用 kb_save 沉淀到知识库：${clip}`,
    });
  } else if (isLikelyEnglishLongText(clip) && ambientKind !== "clipboard_text") {
    push({
      label: L("整理剪贴板英文内容为自然中文要点", "Summarize copied text into concise bullet points"),
      hint: L("翻译", "Digest"),
      prompt: `请把我剪贴板里的这段英文整理成简洁自然的中文要点：\n\n${clip.slice(0, 3000)}`,
    });
  } else if (clip.length >= 260 && clip.length <= 8000 && ambientKind !== "clipboard_text") {
    push({
      label: L("提炼剪贴板里的长文本核心要点", "Extract key takeaways from copied text"),
      hint: L("提炼", "Extract"),
      prompt: `请帮我提炼剪贴板里这段内容的核心结论与待办：\n\n${clip.slice(0, 3000)}`,
    });
  }

  if (DEV_APP_RE.test(app)) {
    push({
      label: L("结合当前开发界面协助排查或推进", "Help debug or advance work in the active IDE"),
      hint: L("开发", "Code"),
    });
  } else if (BROWSER_APP_RE.test(app)) {
    push({
      label: L("总结当前浏览页面要点并存入知识库", "Summarize the active webpage and save to local notes"),
      hint: L("网页", "Web"),
    });
  }

  if (focus && (ctx.hour === undefined || ctx.hour >= 6)) {
    const shortFocus = focus.slice(0, 18);
    push({
      label: L(`继续推进「${shortFocus}」`, `Continue "${shortFocus}"`),
      hint: L("近况", "Focus"),
      prompt: `结合我近期重点「${focus}」和当前屏幕状态，帮我看看下一步最该推进什么。`,
    });
  }

  for (const fallback of getDefaultQuickPrompts()) {
    push(fallback);
  }
  return out;
}

export async function loadProactiveBudget(): Promise<void> {
  try {
    const raw = await Storage.getItem(BUDGET_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object") {
        silenceBudget = parsed as SilenceBudgetState;
      }
    }
  } catch {
    // Non-fatal
  }
}

function persistBudget(): void {
  void Storage.setItem(BUDGET_STORAGE_KEY, JSON.stringify(silenceBudget)).catch(() => undefined);
}

/**
 * Silence Budget gate: enforces 2h base cooldown per kind, backing off to 12h after 2 ignores.
 */
export function canEmitAmbientKind(
  kind: AmbientCardKind,
  nowMs = Date.now(),
  budget: SilenceBudgetState = silenceBudget,
): boolean {
  const rec = budget[kind];
  if (!rec) return true;
  const cooldown = rec.ignoredCount >= 2 ? BACKOFF_COOLDOWN_MS : BASE_COOLDOWN_MS;
  return nowMs - rec.lastShownAt >= cooldown;
}

export function dismissAmbientCard(markIgnored = true, nowMs = Date.now()): void {
  const card = ambientCard();
  ambientCard.set(null);
  if (!card || !markIgnored) return;
  const prev = silenceBudget[card.kind] ?? { lastShownAt: 0, ignoredCount: 0 };
  silenceBudget = {
    ...silenceBudget,
    [card.kind]: {
      lastShownAt: nowMs,
      ignoredCount: prev.ignoredCount + 1,
    },
  };
  persistBudget();
}

export function acceptAmbientCard(): AmbientCard | null {
  const card = ambientCard();
  ambientCard.set(null);
  if (!card) return null;
  silenceBudget = {
    ...silenceBudget,
    [card.kind]: {
      lastShownAt: Date.now(),
      ignoredCount: 0,
    },
  };
  persistBudget();
  return card;
}

export function pruneExpiredAmbientCard(nowMs = Date.now()): void {
  const card = ambientCard();
  if (card && card.expiresAt <= nowMs) {
    ambientCard.set(null);
  }
}

export function resetProactiveStateForTests(): void {
  silenceBudget = {};
  ambientCard.set(null);
  lastSuggestionContext = null;
  lastSuggestionLang = null;
  pullSuggestions.set([]);
  lastClipboardFingerprint = "";
  lateNightStartAt = null;
}

/**
 * Reactive Quick Commands selector for HomeEmptySection.
 * Automatically re-localizes cached suggestions whenever the active UI language changes,
 * so switching between Chinese and English updates the Home HUD immediately without waiting
 * for the next window focus event.
 */
export function getReactivePullSuggestions(): PullSuggestion[] {
  const lang = resolvedLanguage();
  const raw = pullSuggestions();
  if (raw.length === 0) {
    return getDefaultQuickPrompts();
  }
  if (lastSuggestionLang !== null && lastSuggestionLang !== lang) {
    return buildContextualSuggestions(lastSuggestionContext ?? {});
  }
  if (
    lang === "en" &&
    raw.length === DEFAULT_QUICK_PROMPTS.length &&
    raw.every((item, idx) => item.label === DEFAULT_QUICK_PROMPTS[idx]?.label)
  ) {
    return getDefaultQuickPrompts();
  }
  return raw;
}

/**
 * Refreshes L1 Pull-Proactive suggestions on window focus (fast, zero-vision, zero-LLM).
 */
export async function refreshPullSuggestions(): Promise<PullSuggestion[]> {
  pruneExpiredAmbientCard();

  try {
    const [front, clip] = await Promise.all([
      Native.getFrontmostInfo().catch(() => null),
      Native.clipboardRead().catch(() => null),
    ]);
    const ctx: Parameters<typeof buildContextualSuggestions>[0] = {
      frontmostApp: front?.appName,
      windowTitle: front?.windowTitle,
      clipboardText: clip?.text,
      currentFocus: settings().memoryEnabled ? memoryProfile().currentFocus : "",
      hour: new Date().getHours(),
      activeAmbientKind: ambientCard()?.kind ?? null,
    };
    const lang = resolvedLanguage();
    const suggestions = buildContextualSuggestions(ctx);
    lastSuggestionContext = ctx;
    lastSuggestionLang = lang;
    pullSuggestions.set(suggestions);
    return suggestions;
  } catch {
    lastSuggestionContext = {};
    lastSuggestionLang = resolvedLanguage();
    const fallback = getDefaultQuickPrompts();
    pullSuggestions.set(fallback);
    return fallback;
  }
}

async function runSilentAmbientTick(isBusy: () => boolean): Promise<void> {
  pruneExpiredAmbientCard();
  if (isBusy() || prepInFlight || ambientCard() !== null) {
    return;
  }

  const now = Date.now();
  const hour = new Date(now).getHours();

  // 1. Gentle late-night fatigue awareness (23:00 - 04:00, continuous activity > 2.5h & active recently)
  if (hour >= 23 || hour < 4) {
    if (lateNightStartAt === null) {
      lateNightStartAt = now;
    } else if (
      now - lateNightStartAt >= LATE_NIGHT_ACTIVE_MS &&
      now - lastUserInteractionAt <= LATE_NIGHT_RECENT_INTERACTION_MS &&
      canEmitAmbientKind("late_night", now)
    ) {
      const name = settings().memoryEnabled ? memoryProfile().preferredName.trim() : "";
      const greetZh = name ? `${name}，` : "";
      const greetEn = name ? `${name}, ` : "";
      ambientCard.set({
        id: `amb_${now}`,
        kind: "late_night",
        title: L("夜深了，注意休息", "Late night — time to wrap up?"),
        draft: L(
          `${greetZh}已经连续忙挺久了，需要我帮你把当前进展总结存进知识库然后收尾吗？`,
          `${greetEn}you've been working for a while. Want me to summarize your progress into notes so you can call it a day?`,
        ),
        actionPrompt: "帮我总结一下当前屏幕上的工作进展并存入知识库，方便明天接着做。",
        createdAt: now,
        expiresAt: now + AMBIENT_CARD_TTL_MS,
      });
      silenceBudget = {
        ...silenceBudget,
        late_night: {
          lastShownAt: now,
          ignoredCount: silenceBudget.late_night?.ignoredCount ?? 0,
        },
      };
      persistBudget();
      return;
    }
  } else {
    lateNightStartAt = null;
  }

  // 2. High-signal clipboard silent prep (error stack or long English text)
  const clipRes = await Native.clipboardRead().catch(() => null);
  const clipText = clipRes?.text?.trim() ?? "";
  const fp = fingerprintText(clipText);
  if (!fp || fp === lastClipboardFingerprint) return;
  lastClipboardFingerprint = fp;

  const isErr = isLikelyErrorClipboard(clipText);
  const isEn = !isErr && isLikelyEnglishLongText(clipText);
  if (!isErr && !isEn) return;

  const kind: AmbientCardKind = isErr ? "clipboard_error" : "clipboard_text";
  if (!canEmitAmbientKind(kind, now)) return;

  const { preset, creds } = getBackgroundProvider();
  if (!hasCredentialsAuth(preset, creds)) return;

  prepInFlight = true;
  setCursorActivity({
    id: "bg_proactive",
    label: isErr ? "后台分析报错…" : "后台摘要剪贴板…",
    mode: "spinner",
    priority: CURSOR_PRIORITY.BACKGROUND_SILENT,
    isWork: true,
  });
  const prepAbort = new AbortController();
  const prepTimer = setTimeout(() => prepAbort.abort("proactive_timeout"), SILENT_PREP_TIMEOUT_MS);
  try {
    const prompt = isErr
      ? `用户刚复制了一段报错信息。请用 1~2 句极其精炼的中文点出最可能的原因与首要排查动作（不超过 80 字，不要寒暄）：\n\n${clipText.slice(0, 1800)}`
      : `用户刚复制了一段英文内容。请用 1~2 句精炼中文概括核心意思（不超过 80 字，不要寒暄）：\n\n${clipText.slice(0, 1800)}`;

    const res = await callModel({
      preset,
      creds,
      systemPrompt: "你是 Halo 的静默分忧预备引擎，输出极短、直接、有帮助的中文摘要。",
      messages: [{ role: "user", text: prompt }],
      tools: [],
      thinkingLevelOverride: "minimal",
      signal: prepAbort.signal,
    });
    const draft = res.text.trim().replace(/\s+/g, " ").slice(0, 110);
    if (!draft) return;

    ambientCard.set({
      id: `amb_${Date.now()}`,
      kind,
      title: isErr ? "刚复制的报错 · 已备好排查方向" : "刚复制的英文 · 核心要点",
      draft,
      actionPrompt: isErr
        ? `请基于这段报错给我完整修复方案：\n\n${clipText.slice(0, 2400)}`
        : `请把这段英文完整整理成清晰中文笔记：\n\n${clipText.slice(0, 3000)}`,
      createdAt: Date.now(),
      expiresAt: Date.now() + AMBIENT_CARD_TTL_MS,
    });
    silenceBudget = {
      ...silenceBudget,
      [kind]: {
        lastShownAt: Date.now(),
        ignoredCount: silenceBudget[kind]?.ignoredCount ?? 0,
      },
    };
    persistBudget();
    // Brief, non-intrusive cursor whisper so the user knows Halo finished preparing the insight
    // even while the main panel is hidden.
    flashCursorStatus(isErr ? "已备好报错排查 · 唤起查看" : "已备好英文要点 · 唤起查看", 2400);
  } catch {
    // Silent prep must never bother the user
  } finally {
    clearTimeout(prepTimer);
    prepInFlight = false;
    clearCursorActivity("bg_proactive");
  }
}

export function startProactiveMonitor(isBusy: () => boolean): void {
  if (monitorTimer) return;
  // Seed initial clipboard fingerprint so stale pre-launch clipboard content never triggers an immediate LLM call.
  void Native.clipboardRead()
    .then((res) => {
      const fp = fingerprintText(res?.text?.trim() ?? "");
      if (fp && !lastClipboardFingerprint) {
        lastClipboardFingerprint = fp;
      }
    })
    .catch(() => undefined);
  monitorTimer = setInterval(() => {
    void runSilentAmbientTick(isBusy);
  }, POLL_INTERVAL_MS);
}

export function stopProactiveMonitor(): void {
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
}
