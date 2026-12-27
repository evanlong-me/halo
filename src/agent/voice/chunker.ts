import { isHangingClauseFragment, parsePointTag, parseTimingTag, parseVoiceToneTag, type ParsedPointTag, type SpeechTimingMode } from "./tags";

export class StreamingSpeechChunker {
  private rawBuf = "";
  private spokenPending = "";
  private fenceCarry = "";
  private emittedFirst = false;
  private pointFired = false;
  private inCodeFence = false;
  private latestTone: string | null = null;
  private latestTiming: SpeechTimingMode | null = null;
  private onClause: (clause: string, toneInstruct: string | null) => void;
  private onPoint?: (point: ParsedPointTag) => void;
  private onTimingTag?: (mode: SpeechTimingMode) => void;

  constructor(opts: {
    onClause: (clause: string, toneInstruct: string | null) => void;
    onPoint?: (point: ParsedPointTag) => void;
    onTimingTag?: (mode: SpeechTimingMode) => void;
  }) {
    this.onClause = opts.onClause;
    this.onPoint = opts.onPoint;
    this.onTimingTag = opts.onTimingTag;
  }

  getTimingTag(): SpeechTimingMode | null {
    return this.latestTiming;
  }

  push(delta: string): string {
    if (!delta) return this.displayText();
    this.rawBuf += delta;

    if (!this.pointFired && this.onPoint) {
      const parsed = parsePointTag(this.rawBuf);
      if (parsed.x !== null && parsed.y !== null) {
        this.pointFired = true;
        this.onPoint(parsed);
      }
    }

    const cleaned = this.stripForSpeech(delta, false);
    if (cleaned) {
      this.spokenPending += cleaned;
      this.drainClauses(false);
    }
    return this.displayText();
  }

  flush(): string {
    const trailing = this.stripForSpeech("", true);
    if (trailing) {
      this.spokenPending += trailing;
    }
    this.drainClauses(true);
    return this.displayText();
  }

  displayText(): string {
    const noIncompleteTag = this.rawBuf.replace(/\[(?:POINT|TONE|TIMING):[^\]]*$/i, "");
    const noTiming = parseTimingTag(noIncompleteTag).cleanText;
    const noTone = parseVoiceToneTag(noTiming).cleanText;
    return parsePointTag(noTone).spokenText;
  }

  private stripForSpeech(chunk: string, isFinal: boolean): string {
    let s = this.fenceCarry + chunk;
    this.fenceCarry = "";

    // Hold trailing 1-2 backticks in case a ``` code fence is split across SSE chunks
    if (!isFinal) {
      const m = /(`{1,2})$/.exec(s);
      if (m) {
        this.fenceCarry = m[1];
        s = s.slice(0, -m[1].length);
      }
    }

    if (s.includes("```")) {
      const parts = s.split("```");
      let kept = "";
      for (let i = 0; i < parts.length; i++) {
        if (!this.inCodeFence) {
          kept += parts[i];
        }
        if (i < parts.length - 1) {
          this.inCodeFence = !this.inCodeFence;
        }
      }
      s = kept;
    } else if (this.inCodeFence) {
      return "";
    }
    return s;
  }

  private sanitizeClause(raw: string): string {
    const timingParsed = parseTimingTag(raw);
    if (timingParsed.timingMode && timingParsed.timingMode !== this.latestTiming) {
      this.latestTiming = timingParsed.timingMode;
      this.onTimingTag?.(timingParsed.timingMode);
    }
    const toneParsed = parseVoiceToneTag(timingParsed.cleanText);
    if (toneParsed.toneInstruct) {
      this.latestTone = toneParsed.toneInstruct;
    }
    return parsePointTag(toneParsed.cleanText)
      .spokenText.replace(/^\s*[-*•>#]+\s*/gm, "")
      .replace(/[*_`~]/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  private drainClauses(isFinal: boolean): void {
    // Never split while an unclosed `[POINT:`, `[TONE:`, or `[TIMING:` bracket is pending unless final
    if (!isFinal) {
      const openBracket = this.spokenPending.lastIndexOf("[");
      const closeBracket = this.spokenPending.lastIndexOf("]");
      if (openBracket !== -1 && openBracket > closeBracket) {
        return;
      }
    }

    // Strip any complete `[TIMING:...]`, `[TONE:...]` and `[POINT:...]` tags BEFORE punctuation matching
    // so colons inside directives never trigger premature splits.
    const timingParsed = parseTimingTag(this.spokenPending);
    if (timingParsed.timingMode && timingParsed.timingMode !== this.latestTiming) {
      this.latestTiming = timingParsed.timingMode;
      this.onTimingTag?.(timingParsed.timingMode);
    }
    const toneParsed = parseVoiceToneTag(timingParsed.cleanText);
    if (toneParsed.toneInstruct) {
      this.latestTone = toneParsed.toneInstruct;
    }
    this.spokenPending = parsePointTag(toneParsed.cleanText).spokenText;

    while (this.spokenPending.length > 0) {
      // Natural human breath-group chunking:
      // - First clause stays ultra-snappy (>=6 chars) for ~500ms TTFA.
      // - Subsequent clauses split cleanly at natural sentence boundaries (>=10 chars) or
      //   complete soft-pause breath groups (>=10 chars when pending >=26 chars), while refusing
      //   to slice hanging connector/particle fragments ("我先把，", "如果，") so every spoken clause
      //   sounds complete and natural even when a later beat smoothly supersedes remaining clauses.
      const minStrongLen = this.emittedFirst ? 10 : 6;
      const minSoftLen = this.emittedFirst ? 10 : 6;
      const strongMatch = /[。！？!?\n]/.exec(this.spokenPending);

      const findSafeSoftCut = (text: string, minLen: number): number => {
        const re = /[，、；,;：:]/g;
        let m: RegExpExecArray | null;
        while ((m = re.exec(text)) !== null) {
          const idx = m.index + 1;
          if (idx >= minLen && !isHangingClauseFragment(text.slice(0, idx))) {
            return idx;
          }
        }
        return -1;
      };

      const strongIdx =
        strongMatch && strongMatch.index + 1 >= minStrongLen ? strongMatch.index + 1 : -1;
      const safeSoft = findSafeSoftCut(this.spokenPending, minSoftLen);

      let cutIdx = -1;
      if (strongIdx > 0 && strongIdx < 26) {
        // Short complete sentence (<26 chars): keep intact for cohesive prosody!
        cutIdx = strongIdx;
      } else if (safeSoft > 0 && (!this.emittedFirst || this.spokenPending.length >= 26)) {
        // Long sentence (>=26 chars) or snappy first clause: split cleanly at the first non-hanging breath pause
        cutIdx = safeSoft;
      } else if (strongIdx > 0) {
        cutIdx = strongIdx;
      } else if (!this.emittedFirst && this.spokenPending.length >= 26) {
        const sp = this.spokenPending.lastIndexOf(" ", 26);
        if (sp >= 10) cutIdx = sp + 1;
      }

      if (cutIdx > 0) {
        const piece = this.spokenPending.slice(0, cutIdx);
        this.spokenPending = this.spokenPending.slice(cutIdx);
        const clean = this.sanitizeClause(piece);
        if (clean) {
          this.emittedFirst = true;
          this.onClause(clean, this.latestTone);
        }
        continue;
      }

      if (isFinal) {
        const rest = this.sanitizeClause(this.spokenPending);
        this.spokenPending = "";
        if (rest) {
          this.emittedFirst = true;
          this.onClause(rest, this.latestTone);
        }
      }
      break;
    }
  }
}
