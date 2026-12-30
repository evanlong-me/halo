import { isAvailable as desktopAvailable } from "nsh/desktop";
import { Native } from "../../native";
import { isVoiceInteractionMode, settings } from "../../llm/providers";
import { parsePointTag, parseTimingTag, parseVoiceToneTag } from "../voice";
import { beginSpatialCursorAction, clearCursorActivity, CURSOR_PRIORITY, dispatchCursorCommand, endSpatialCursorAction, retainSpatialCursorDwell, setCursorActivity, setCursorCircleHoldActive } from "./status";
import { runtimeState } from "../runtime/state";
import { logEvent } from "../system/logger";

export function weightedScreenNoteLen(s: string): number {
  let w = 0;
  for (const ch of s) {
    if (/\s/.test(ch)) {
      w += 0.35;
    } else if (ch.charCodeAt(0) <= 0x7f) {
      w += 0.55;
    } else {
      w += 1.0;
    }
  }
  return w;
}

export function splitLongScreenNoteSegment(segment: string, maxWeighted: number): string[] {
  const trimmed = segment.trim();
  if (!trimmed) return [];
  if (weightedScreenNoteLen(trimmed) <= maxWeighted) return [trimmed];

  const chars = Array.from(trimmed);
  const out: string[] = [];
  let start = 0;

  while (start < chars.length) {
    let acc = 0;
    let idx = start;
    let lastSentenceBreak = -1;
    let lastClauseBreak = -1;

    while (idx < chars.length) {
      const ch = chars[idx];
      const w = /\s/.test(ch) ? 0.35 : ch.charCodeAt(0) <= 0x7f ? 0.55 : 1.0;
      if (acc + w > maxWeighted && idx > start) break;
      acc += w;
      idx += 1;
      const nextCh = chars[idx] ?? "";
      const isSentence =
        /[。！？!?；;]/.test(ch) ||
        (ch === "." && (!nextCh || /\s/.test(nextCh) || !/[0-9A-Za-z]/.test(nextCh)));
      const isClause = /[，,、：:\s]/.test(ch);
      if (acc >= maxWeighted * 0.35) {
        if (isSentence) lastSentenceBreak = idx;
        else if (isClause) lastClauseBreak = idx;
      }
    }

    const cut =
      idx >= chars.length
        ? chars.length
        : lastSentenceBreak > start
          ? lastSentenceBreak
          : lastClauseBreak > start
            ? lastClauseBreak
            : Math.max(start + 1, idx);

    const chunk = chars.slice(start, cut).join("").trim();
    if (chunk) out.push(chunk);
    start = cut;
    while (start < chars.length && /\s/.test(chars[start])) start += 1;
  }

  return out;
}

/**
 * Strips control tags & Markdown formatting cleanly for on-screen glass notes.
 * When `maxChars` is omitted, preserves the full readable text without truncation.
 */
export function formatSilentVisualFallbackText(rawText: string, maxChars?: number): string {
  const stripped = parseVoiceToneTag(parseTimingTag(parsePointTag(rawText).spokenText).cleanText)
    .cleanText
    .replace(/```[\s\S]*?```/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*_#>]+/g, "")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n")
    .trim();
  if (!stripped) return "";
  if (typeof maxChars !== "number" || !Number.isFinite(maxChars) || stripped.length <= maxChars) {
    return stripped;
  }
  return `${stripped.slice(0, Math.max(24, maxChars - 1)).trimEnd()}…`;
}

/**
 * Splits long assistant text into multiple comfortable, non-truncated on-screen glass cards
 * along paragraph, bullet-line, and sentence boundaries.
 */
export function splitScreenNoteCards(
  rawText: string,
  opts?: { maxWeightedChars?: number; maxLines?: number; maxCards?: number },
): string[] {
  const cleaned = formatSilentVisualFallbackText(rawText);
  if (!cleaned) return [];
  const budget = Math.max(60, Math.min(260, opts?.maxWeightedChars ?? 135));
  const maxLines = Math.max(2, Math.min(12, opts?.maxLines ?? 5));
  const maxCards = Math.max(1, Math.min(12, opts?.maxCards ?? 8));

  const pieces: string[] = [];
  for (const line of cleaned.split("\n")) {
    pieces.push(...splitLongScreenNoteSegment(line, budget));
  }
  if (pieces.length === 0) return [];

  const cards: string[] = [];
  let curLines: string[] = [];
  let curWeight = 0;

  for (const piece of pieces) {
    const pw = weightedScreenNoteLen(piece);
    if (curLines.length > 0 && (curLines.length >= maxLines || curWeight + pw + 2 > budget)) {
      cards.push(curLines.join("\n"));
      curLines = [];
      curWeight = 0;
    }
    curLines.push(piece);
    curWeight += pw + 2;
  }
  if (curLines.length > 0) {
    cards.push(curLines.join("\n"));
  }

  // Merge tiny orphan trailing card into previous card when comfortable
  if (cards.length >= 2) {
    const lastW = weightedScreenNoteLen(cards[cards.length - 1]);
    const prevW = weightedScreenNoteLen(cards[cards.length - 2]);
    const prevLines = cards[cards.length - 2].split("\n").length;
    if (lastW < 16 && prevW + lastW <= budget * 1.24 && prevLines < maxLines + 1) {
      const tail = cards.pop()!;
      cards[cards.length - 1] = `${cards[cards.length - 1]}\n${tail}`;
    }
  }

  if (cards.length > maxCards) {
    const tail = cards.splice(maxCards - 1).join("\n");
    cards.push(tail);
  }

  return cards;
}

/**
 * Computes comfortable human reading hold time (seconds) based on total text length & card count.
 * Scales generously (8s..45s), complemented by native hover-to-pause in `halo-cursor`.
 */
export function computeAdaptiveNoteHoldSeconds(rawText: string, cardCount = 1): number {
  let units = 0;
  for (const ch of rawText) {
    if (/\s/.test(ch)) units += 0.2;
    else if (ch.charCodeAt(0) <= 0x7f) units += 0.45;
    else units += 1.0;
  }
  const extraCards = Math.max(0, cardCount - 1);
  return Math.max(8, Math.min(45, Math.round((5.5 + units / 6.5 + extraCards * 1.8) * 10) / 10));
}

export function estimateFallbackNoteCardHeight(cardText: string, noteW: number, fontSize: number): number {
  const innerW = Math.max(100, noteW - 32);
  const lineH = fontSize * 1.44;
  let totalLines = 0;
  for (const rawLine of cardText.split("\n")) {
    if (!rawLine) {
      totalLines += 1;
      continue;
    }
    let colPx = 0;
    let linesHere = 1;
    for (const ch of rawLine) {
      const adv = ch.charCodeAt(0) <= 0x7f ? fontSize * 0.56 : fontSize * 1.0;
      if (colPx + adv > innerW) {
        colPx = adv;
        linesHere += 1;
      } else {
        colPx += adv;
      }
    }
    totalLines += linesHere;
  }
  return Math.max(1, totalLines) * lineH + 34;
}

/**
 * Decides whether Execution Mode should render an on-screen glass note for a reply text.
 * Skips Voice Mode, empty/tag-only replies, and replies already substantially written as a text note.
 */
export function shouldShowExecutionVisualReply(opts: {
  voiceMode: boolean;
  replyText: string;
  lastWrittenNoteText?: string;
}): boolean {
  if (opts.voiceMode) return false;
  const cleanedReply = formatSilentVisualFallbackText(opts.replyText);
  if (!cleanedReply) return false;
  const prevRaw = opts.lastWrittenNoteText ?? "";
  if (!prevRaw.trim()) return true;

  const norm = (s: string) => s.replace(/[\s\p{P}]+/gu, "").toLowerCase();
  const normReply = norm(cleanedReply);
  if (!normReply) return false;
  const normPrev = norm(formatSilentVisualFallbackText(prevRaw));
  if (!normPrev) return true;

  if (normPrev === normReply || normPrev.includes(normReply)) {
    return false;
  }
  if (normReply.includes(normPrev) && normPrev.length / normReply.length >= 0.7) {
    return false;
  }
  return true;
}

export function estimateAutoAnimateCardRevealMs(text: string): number {
  const totalU16 = text.length;
  if (totalU16 === 0) return 260;
  const stepScalars = totalU16 > 80 ? 3 : totalU16 > 36 ? 2 : 1;
  const ticks = Math.ceil(totalU16 / stepScalars);
  return Math.max(260, Math.min(2_200, ticks * 18 + 220));
}

export function sleepRevealMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Automatic visual fallback when "自动播报语音" is disabled:
 * renders full readable text directly on screen via `Native.annotateScreen` (`style: "text"`)
 * across one or more frosted-glass cards with adaptive reading hold time (and hover-to-pause).
 */
export async function showSilentVisualFallbackNote(
  rawText: string,
  opts?: {
    anchorX?: number;
    anchorY?: number;
    holdSeconds?: number;
    keepExisting?: boolean;
    speed?: "instant" | "fast" | "balanced" | "cinematic";
    signal?: AbortSignal;
  },
): Promise<boolean> {
  if (isVoiceInteractionMode()) return false;
  const cards = splitScreenNoteCards(rawText);
  if (cards.length === 0) return false;
  const activeScreen = runtimeState.lastCaptureScreens[0] ?? runtimeState.lastCaptureMeta;
  const originX = activeScreen?.logicalOriginX ?? 0;
  const originY = activeScreen?.logicalOriginY ?? 0;
  const dispW = Math.max(640, activeScreen?.logicalWidth ?? 1440);
  const dispH = Math.max(480, activeScreen?.logicalHeight ?? 900);
  const noteW = Math.min(420, Math.max(280, Math.round(dispW * 0.28)));
  const fontSize = 17;
  const gap = 12;
  const minX = originX + 36;
  const maxX = Math.max(minX, originX + dispW - noteW - 36);
  const minY = originY + 56;
  const maxY = Math.max(minY + 120, originY + dispH - 56);

  const rawX =
    typeof opts?.anchorX === "number" && Number.isFinite(opts.anchorX)
      ? opts.anchorX
      : runtimeState.lastCursorPos
        ? runtimeState.lastCursorPos.x + 28
        : originX + dispW * 0.58;
  const rawY =
    typeof opts?.anchorY === "number" && Number.isFinite(opts.anchorY)
      ? opts.anchorY
      : cards.length > 1
        ? originY + Math.max(72, dispH * 0.14)
        : runtimeState.lastCursorPos
          ? runtimeState.lastCursorPos.y - 36
          : originY + dispH * 0.22;
  const baseX = Math.round(Math.max(minX, Math.min(maxX, rawX)));
  const baseY = Math.round(Math.max(minY, Math.min(maxY - 90, rawY)));
  const preferLeft = baseX + noteW * 0.5 > originX + dispW * 0.5;
  const holdSeconds =
    typeof opts?.holdSeconds === "number" && Number.isFinite(opts.holdSeconds)
      ? Math.max(2.5, Math.min(60, opts.holdSeconds))
      : computeAdaptiveNoteHoldSeconds(cards.join("\n"), cards.length);
  const speed = opts?.speed ?? "instant";

  const spatialToken = beginSpatialCursorAction("写字中…");
  runtimeState.activeAnnotateScreenDepth += 1;
  let curX = baseX;
  let curY = baseY;
  let colIdx = 0;
  let anyShown = false;
  try {
    for (let i = 0; i < cards.length; i += 1) {
      const cardText = cards[i];
      const estH = estimateFallbackNoteCardHeight(cardText, noteW, fontSize);
      if (i > 0 && curY + estH > maxY) {
        colIdx += 1;
        const shift = (noteW + gap) * colIdx;
        if (preferLeft) {
          curX = baseX - shift >= minX ? Math.round(baseX - shift) : Math.round(Math.min(maxX, baseX + noteW + gap));
        } else {
          curX = baseX + shift <= maxX ? Math.round(baseX + shift) : Math.round(Math.max(minX, baseX - noteW - gap));
        }
        curY = baseY;
      }

      const res = await Native.annotateScreen({
        x: curX,
        y: Math.round(curY),
        style: "text",
        text: cardText,
        width: noteW,
        color: "ink",
        fontSize,
        holdSeconds,
        keepExisting: Boolean(opts?.keepExisting) || i > 0,
        speed,
        logicalOriginX: originX,
        logicalOriginY: originY,
        logicalWidth: dispW,
        logicalHeight: dispH,
      });
      if (res?.ok === false || res?.cancelled) {
        logEvent({
          level: "warn",
          module: "gui",
          event: "gui.visual_reply_cancelled",
          ok: false,
          msg: `Execution visual reply cancelled on card ${i + 1}/${cards.length}`,
          data: { cards: cards.length, cardIndex: i, cancelled: Boolean(res?.cancelled) },
        });
        break;
      }
      anyShown = true;
      curY += estH + gap;
      if (i < cards.length - 1 && desktopAvailable) {
        await sleepRevealMs(estimateAutoAnimateCardRevealMs(cardText), opts?.signal);
        if (opts?.signal?.aborted) break;
      }
    }
    if (anyShown) {
      runtimeState.lastAnnotateScreenAt = Date.now();
      setCursorCircleHoldActive(true);
      logEvent({
        level: "debug",
        module: "gui",
        event: "gui.visual_reply",
        ok: true,
        msg: `Displayed execution visual reply (${cards.length} card(s), ${rawText.length} chars, ${holdSeconds}s)`,
        data: { cards: cards.length, chars: rawText.length, holdSeconds },
      });
      return true;
    }
    return false;
  } catch (err) {
    logEvent({
      level: "warn",
      module: "gui",
      event: "gui.visual_reply_error",
      ok: false,
      msg: "Failed to display execution visual reply",
      error: err,
    });
    return anyShown;
  } finally {
    runtimeState.activeAnnotateScreenDepth = Math.max(0, runtimeState.activeAnnotateScreenDepth - 1);
    endSpatialCursorAction(spatialToken);
  }
}

/**
 * Grabs a real-time full-screen frame from Halo's persistent SCStream at a single
 * consistent crisp native resolution (up to 1920px 1:1 logical, JPEG 0.84) with ZERO resolution
 * flipping, ZERO window shielding, ZERO display hiding, and ZERO hash-based frame withholding.
 */
