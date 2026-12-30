import { isAvailable as desktopAvailable } from "nsh/desktop";
import { Native } from "../../native";
import { runtimeState } from "../runtime/state";
import { beginSpatialCursorAction, endSpatialCursorAction, setCursorCircleHoldActive } from "./status";
import {
  computeAdaptiveNoteHoldSeconds,
  estimateAutoAnimateCardRevealMs,
  estimateFallbackNoteCardHeight,
  formatSilentVisualFallbackText,
  sleepRevealMs,
  splitScreenNoteCards,
  weightedScreenNoteLen,
} from "./fallback-note";

export interface ExecutionVisualNoteStreamerOptions {
  signal?: AbortSignal;
  keepExisting?: boolean;
  onCardShown?: (cardText: string) => void;
}

/**
 * Streams Execution Mode replies directly onto the screen one glass card at a time
 * as paragraphs/clauses arrive from the LLM, waiting for each card's typewriter reveal
 * before presenting the next so the user watches the response unfold progressively.
 */
export class ExecutionVisualNoteStreamer {
  private readonly signal?: AbortSignal;
  private readonly initialKeepExisting: boolean;
  private readonly onCardShown?: (cardText: string) => void;

  private rawPending = "";
  private shownTexts: string[] = [];
  private pendingCards: string[] = [];
  private suppressed = false;
  private cancelled = false;
  private hasToolCalls = false;
  private pumping = false;
  private pumpPromise: Promise<void> | null = null;
  private layoutInitialized = false;
  private spatialToken: number | null = null;

  private originX = 0;
  private originY = 0;
  private dispW = 1440;
  private dispH = 900;
  private noteW = 380;
  private fontSize = 17;
  private gap = 12;
  private minX = 36;
  private maxX = 1024;
  private minY = 56;
  private maxY = 844;
  private baseX = 835;
  private baseY = 126;
  private curX = 835;
  private curY = 126;
  private colIdx = 0;
  private preferLeft = true;

  private waitAbortCtrl: AbortController | null = null;

  constructor(opts: ExecutionVisualNoteStreamerOptions = {}) {
    this.signal = opts.signal;
    this.initialKeepExisting = Boolean(opts.keepExisting);
    this.onCardShown = opts.onCardShown;
  }

  pushDelta(delta: string): void {
    if (!delta || this.suppressed || this.cancelled || this.signal?.aborted) return;
    this.rawPending += delta;
    this.extractReadyCards();
  }

  markToolCallStarted(toolName: string): void {
    this.hasToolCalls = true;
    if (toolName === "annotate_screen") {
      this.suppressed = true;
      this.pendingCards.length = 0;
      this.rawPending = "";
      this.abortInterCardWait();
    }
  }

  cancel(): void {
    this.cancelled = true;
    this.pendingCards.length = 0;
    this.rawPending = "";
    this.abortInterCardWait();
  }

  getShownText(): string {
    return this.shownTexts.join("\n");
  }

  hasShownAny(): boolean {
    return this.shownTexts.length > 0;
  }

  async finish(opts?: { flushRemainder?: boolean }): Promise<string> {
    if (opts?.flushRemainder && !this.suppressed && !this.cancelled && !this.signal?.aborted) {
      const rem = this.rawPending;
      this.rawPending = "";
      if (rem.trim()) {
        for (const card of splitScreenNoteCards(rem)) {
          this.enqueueCard(card);
        }
      }
    }
    this.abortInterCardWait();
    if (this.pumpPromise) {
      await this.pumpPromise;
    }
    if (this.shownTexts.length > 0) {
      runtimeState.lastAnnotateScreenAt = Date.now();
      setCursorCircleHoldActive(true);
    }
    return this.getShownText();
  }

  private abortInterCardWait(): void {
    if (this.waitAbortCtrl) {
      this.waitAbortCtrl.abort();
      this.waitAbortCtrl = null;
    }
  }

  private hasUnclosedFenceOrTag(text: string): boolean {
    const fences = text.match(/```/g);
    if (fences && fences.length % 2 === 1) return true;
    const openBracket = text.lastIndexOf("[");
    const closeBracket = text.lastIndexOf("]");
    if (openBracket !== -1 && openBracket > closeBracket) return true;
    return false;
  }

  private extractReadyCards(): void {
    while (!this.suppressed && !this.cancelled && this.rawPending.length > 0) {
      if (this.hasUnclosedFenceOrTag(this.rawPending)) return;

      // 1. Complete paragraph break (`\n\n`) with comfortable text before it
      const paraIdx = this.rawPending.indexOf("\n\n");
      if (paraIdx !== -1) {
        const head = this.rawPending.slice(0, paraIdx);
        const cleaned = formatSilentVisualFallbackText(head);
        if (weightedScreenNoteLen(cleaned) >= 14) {
          this.rawPending = this.rawPending.slice(paraIdx + 2);
          for (const card of splitScreenNoteCards(cleaned)) this.enqueueCard(card);
          continue;
        }
      }

      // 2. Single newline break once accumulated content is substantial
      const nlIdx = this.rawPending.indexOf("\n");
      if (nlIdx !== -1) {
        const head = this.rawPending.slice(0, nlIdx);
        const cleaned = formatSilentVisualFallbackText(head);
        if (weightedScreenNoteLen(cleaned) >= 36) {
          this.rawPending = this.rawPending.slice(nlIdx + 1);
          for (const card of splitScreenNoteCards(cleaned)) this.enqueueCard(card);
          continue;
        }
      }

      // 3. Long single-paragraph stream: cut cleanly on sentence/clause boundary once >= 115 weighted chars
      const cleanedAll = formatSilentVisualFallbackText(this.rawPending);
      if (weightedScreenNoteLen(cleanedAll) >= 115) {
        const cards = splitScreenNoteCards(cleanedAll, { maxWeightedChars: 135, maxLines: 5, maxCards: 8 });
        if (cards.length >= 2) {
          const emitFirst = cards[0];
          const remaining = cards.slice(1).join("\n");
          this.enqueueCard(emitFirst);
          this.rawPending = remaining;
          continue;
        }
      }
      return;
    }
  }

  private ensureLayout(): void {
    if (this.layoutInitialized) return;
    this.layoutInitialized = true;
    const activeScreen = runtimeState.lastCaptureScreens[0] ?? runtimeState.lastCaptureMeta;
    this.originX = activeScreen?.logicalOriginX ?? 0;
    this.originY = activeScreen?.logicalOriginY ?? 0;
    this.dispW = Math.max(640, activeScreen?.logicalWidth ?? 1440);
    this.dispH = Math.max(480, activeScreen?.logicalHeight ?? 900);
    this.noteW = Math.min(420, Math.max(280, Math.round(this.dispW * 0.28)));
    this.fontSize = 17;
    this.gap = 12;
    this.minX = this.originX + 36;
    this.maxX = Math.max(this.minX, this.originX + this.dispW - this.noteW - 36);
    this.minY = this.originY + 56;
    this.maxY = Math.max(this.minY + 120, this.originY + this.dispH - 56);
    const rawX = this.originX + this.dispW * 0.58;
    const rawY = this.originY + Math.max(72, this.dispH * 0.14);
    this.baseX = Math.round(Math.max(this.minX, Math.min(this.maxX, rawX)));
    this.baseY = Math.round(Math.max(this.minY, Math.min(this.maxY - 90, rawY)));
    this.curX = this.baseX;
    this.curY = this.baseY;
    this.preferLeft = this.baseX + this.noteW * 0.5 > this.originX + this.dispW * 0.5;
  }

  private enqueueCard(rawCard: string): void {
    const clean = rawCard.trim();
    if (!clean || this.suppressed || this.cancelled) return;
    this.pendingCards.push(clean);
    if (!this.pumping) {
      this.pumping = true;
      this.pumpPromise = this.pump().finally(() => {
        this.pumping = false;
        this.pumpPromise = null;
      });
    }
  }

  private async pump(): Promise<void> {
    this.ensureLayout();
    while (!this.suppressed && !this.cancelled && !this.signal?.aborted && this.pendingCards.length > 0) {
      const cardText = this.pendingCards.shift()!;
      const shownCount = this.shownTexts.length;
      const estH = estimateFallbackNoteCardHeight(cardText, this.noteW, this.fontSize);
      if (shownCount > 0 && this.curY + estH > this.maxY) {
        this.colIdx += 1;
        const shift = (this.noteW + this.gap) * this.colIdx;
        if (this.preferLeft) {
          this.curX =
            this.baseX - shift >= this.minX
              ? Math.round(this.baseX - shift)
              : Math.round(Math.min(this.maxX, this.baseX + this.noteW + this.gap));
        } else {
          this.curX =
            this.baseX + shift <= this.maxX
              ? Math.round(this.baseX + shift)
              : Math.round(Math.max(this.minX, this.baseX - this.noteW - this.gap));
        }
        this.curY = this.baseY;
      }

      if (this.spatialToken === null) {
        this.spatialToken = beginSpatialCursorAction("写字中…");
        runtimeState.activeAnnotateScreenDepth += 1;
      }

      const nextAll = [...this.shownTexts, cardText].join("\n");
      const holdSeconds = computeAdaptiveNoteHoldSeconds(nextAll, shownCount + 1);
      try {
        const res = await Native.annotateScreen({
          x: this.curX,
          y: Math.round(this.curY),
          style: "text",
          text: cardText,
          width: this.noteW,
          color: "ink",
          fontSize: this.fontSize,
          holdSeconds,
          keepExisting: this.initialKeepExisting || shownCount > 0,
          speed: "instant",
          logicalOriginX: this.originX,
          logicalOriginY: this.originY,
          logicalWidth: this.dispW,
          logicalHeight: this.dispH,
        });
        if (res?.ok === false || res?.cancelled) {
          this.cancelled = true;
          this.pendingCards.length = 0;
          break;
        }
        this.shownTexts.push(cardText);
        this.curY += estH + this.gap;
        this.onCardShown?.(cardText);
        if (desktopAvailable && (this.pendingCards.length > 0 || !this.hasToolCalls)) {
          const waitCtrl = new AbortController();
          this.waitAbortCtrl = waitCtrl;
          const onOuterAbort = () => waitCtrl.abort();
          this.signal?.addEventListener("abort", onOuterAbort, { once: true });
          await sleepRevealMs(estimateAutoAnimateCardRevealMs(cardText), waitCtrl.signal);
          this.signal?.removeEventListener("abort", onOuterAbort);
          if (this.waitAbortCtrl === waitCtrl) this.waitAbortCtrl = null;
        }
      } catch {
        this.cancelled = true;
        this.pendingCards.length = 0;
        break;
      }
    }

    if (this.spatialToken !== null) {
      const tok = this.spatialToken;
      this.spatialToken = null;
      runtimeState.activeAnnotateScreenDepth = Math.max(0, runtimeState.activeAnnotateScreenDepth - 1);
      endSpatialCursorAction(tok);
    }
  }
}
