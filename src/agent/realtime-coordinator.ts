export interface RealtimeActionRecord {
  id: string;
  instruction: string;
  summary: string;
  ok: boolean;
  stepsExecuted: number;
  frontmostApp?: string;
  completedAt: number;
}

export interface ActiveDelegatedTask {
  genId: number;
  callId: string;
  instruction: string;
  abortController: AbortController;
  startedAt: number;
  pendingSteers: string[];
  progressNotes: string[];
}

const CN_CANCEL_INTENT_RE =
  /^(?:先|请|快|快点|赶紧|马上)?(?:停|停下|停一下|停止|别动|先别动|别点了|不要点了|别操作了|不要操作了|别弄了|算了|算了吧|取消吧|不用了|先不用了)(?:[，。！？!,.?\s]*)$/;

const EN_CANCEL_INTENT_RE =
  /^(?:please\s+)?(?:stop|stop it|stop that|cancel|cancel that|abort|never\s*mind|hold on|wait)(?:[!.,?\s]*)$/i;

/**
 * Returns true ONLY for short, unambiguous stop/cancel interjections during active desktop
 * execution. Longer task sentences that merely contain words like "取消" or "停止"
 * (e.g. "帮我取消订阅", "点击停止录制按钮") must return false so they are not treated as aborts.
 */
export function isLiveActionCancelIntent(text: string): boolean {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return false;
  if (CN_CANCEL_INTENT_RE.test(clean)) {
    return clean.length <= 14;
  }
  return EN_CANCEL_INTENT_RE.test(clean);
}

/**
 * Single-track coordinator bridging the Realtime Voice model (Talker) and the Control Model
 * (Doer): enforces mutual exclusion with preemption, generation-based stale-result gating,
 * live mid-flight voice steering, and shared rolling dialogue/action memory.
 */
export class RealtimeActionCoordinator {
  private genSeq = 0;
  private activeTask: ActiveDelegatedTask | null = null;
  private recentTranscripts: Array<{ role: "user" | "assistant"; text: string }> = [];
  private recentActions: RealtimeActionRecord[] = [];

  reset(): void {
    if (this.activeTask && !this.activeTask.abortController.signal.aborted) {
      this.activeTask.abortController.abort("session_reset");
    }
    this.activeTask = null;
    this.recentTranscripts = [];
    this.recentActions = [];
    this.genSeq += 1;
  }

  isBusy(): boolean {
    return Boolean(this.activeTask && !this.activeTask.abortController.signal.aborted);
  }

  getActiveTask(): ActiveDelegatedTask | null {
    return this.activeTask;
  }

  recordTranscript(role: "user" | "assistant", text: string): void {
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean) return;
    const last = this.recentTranscripts[this.recentTranscripts.length - 1];
    if (last && last.role === role && last.text === clean) return;
    this.recentTranscripts.push({ role, text: clean });
    if (this.recentTranscripts.length > 8) {
      this.recentTranscripts.splice(0, this.recentTranscripts.length - 8);
    }
  }

  beginTask(callId: string, instruction: string): { genId: number; signal: AbortSignal } {
    if (this.activeTask && !this.activeTask.abortController.signal.aborted) {
      this.activeTask.abortController.abort("preempted");
    }
    const genId = ++this.genSeq;
    const abortController = new AbortController();
    this.activeTask = {
      genId,
      callId,
      instruction: instruction.trim(),
      abortController,
      startedAt: Date.now(),
      pendingSteers: [],
      progressNotes: [],
    };
    return { genId, signal: abortController.signal };
  }

  isCurrent(genId: number): boolean {
    return Boolean(
      this.activeTask &&
        this.activeTask.genId === genId &&
        !this.activeTask.abortController.signal.aborted,
    );
  }

  pushSteer(text: string): boolean {
    if (!this.isBusy() || !this.activeTask) return false;
    const clean = text.replace(/\s+/g, " ").trim();
    if (!clean) return false;
    const lastSteer = this.activeTask.pendingSteers[this.activeTask.pendingSteers.length - 1];
    if (lastSteer !== clean) {
      this.activeTask.pendingSteers.push(clean);
    }
    return true;
  }

  consumeSteers(genId: number): string[] {
    if (!this.activeTask || this.activeTask.genId !== genId) return [];
    if (this.activeTask.pendingSteers.length === 0) return [];
    return this.activeTask.pendingSteers.splice(0, this.activeTask.pendingSteers.length);
  }

  recordProgress(genId: number, note: string): void {
    if (!this.activeTask || this.activeTask.genId !== genId) return;
    const clean = note.replace(/\s+/g, " ").trim();
    if (!clean) return;
    this.activeTask.progressNotes.push(clean);
    if (this.activeTask.progressNotes.length > 12) {
      this.activeTask.progressNotes.splice(0, this.activeTask.progressNotes.length - 12);
    }
  }

  abortActive(reason = "cancelled"): { aborted: boolean; genId?: number; instruction?: string } {
    if (!this.activeTask) {
      return { aborted: false };
    }
    const { genId, instruction, abortController } = this.activeTask;
    if (!abortController.signal.aborted) {
      abortController.abort(reason);
    }
    this.genSeq += 1;
    this.activeTask = null;
    return { aborted: true, genId, instruction };
  }

  finishTask(
    genId: number,
    record: Omit<RealtimeActionRecord, "id" | "completedAt">,
  ): { accepted: boolean } {
    if (
      !this.activeTask ||
      this.activeTask.genId !== genId ||
      this.activeTask.abortController.signal.aborted
    ) {
      return { accepted: false };
    }
    this.activeTask = null;
    this.recentActions.push({
      ...record,
      id: `act_${Date.now()}_${genId}`,
      completedAt: Date.now(),
    });
    if (this.recentActions.length > 5) {
      this.recentActions.splice(0, this.recentActions.length - 5);
    }
    return { accepted: true };
  }

  buildDelegationContext(instruction: string): string {
    const primary = instruction.trim();
    const parts: string[] = [primary];

    const recentActs = this.recentActions.slice(-3);
    if (recentActs.length > 0) {
      const actionLines = recentActs
        .map((a) => {
          const tag = a.ok ? "成功" : "失败";
          const appPart = a.frontmostApp ? ` (${a.frontmostApp})` : "";
          return `- [${tag}${appPart}] ${a.instruction.slice(0, 70)} -> ${a.summary.slice(0, 90)}`;
        })
        .join("\n")
        .slice(0, 450);
      parts.push(`[本通电话近期已执行的桌面操作]\n${actionLines}`);
    }

    const turns = this.recentTranscripts.slice(-6);
    if (turns.length > 0) {
      const normalizedPrimary = primary.replace(/\s+/g, " ").trim();
      const filteredTurns = turns.filter((t) => !normalizedPrimary.includes(t.text));
      if (filteredTurns.length > 0) {
        const dialogueLines = filteredTurns
          .map((t) => `${t.role === "user" ? "用户" : "助手"}: ${t.text.slice(0, 110)}`)
          .join("\n")
          .slice(0, 550);
        if (dialogueLines) {
          parts.push(`[近期实时语音上下文]\n${dialogueLines}`);
        }
      }
    }

    return parts.join("\n\n");
  }
}
