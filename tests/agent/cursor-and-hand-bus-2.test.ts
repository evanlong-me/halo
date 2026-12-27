import "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { HandMotorBus, isSoftLiftCapableTool } from "../../src/agent/cursor/hand-bus";
import { InputGuard } from "../../src/agent/cursor/input-guard";
import { StreamingActionQueue } from "../../src/agent/tools/action-queue";
import { decidePreToolSpeechGate, isGuiStateMutationTool, isVisibleDesktopActionTool, parseSketchStrokesArg, parseSketchStrokesDetailedArg } from "../../src/agent/runtime";
import { TRAJECTORY_TOOLS } from "../../src/agent/memory/sessions";
import { evaluateMidActionVisualAnomaly, LiveVisualSyncController } from "../../src/agent/live";
import { clearCursorActivity, CURSOR_PRIORITY, resetCursorCoordinatorForTests, setCursorActivity, setCursorDispatchSinkForTests, setNativeCursorTransportForTests } from "../../src/agent/cursor/status";

test("serialized native cursor transport strictly orders hide after in-flight mode and coalesces stale modes", async () => {
  resetCursorCoordinatorForTests();
  setCursorDispatchSinkForTests(null);

  const started: Array<{ cmd: string; label?: string }> = [];
  const completed: Array<{ cmd: string; label?: string }> = [];
  let releaseFirst!: () => void;
  let firstCall = true;

  setNativeCursorTransportForTests(async (payload) => {
    const entry = { cmd: payload.cmd, label: payload.label };
    started.push(entry);
    if (firstCall) {
      firstCall = false;
      await new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
    }
    completed.push(entry);
  });

  try {
    // 1. First mode IPC enters transport and stays in flight
    setCursorActivity({
      id: "live_voice",
      label: "思考中…",
      mode: "live",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
    });
    // 2. While first IPC is still in flight, an intermediate mode update and then hide arrive
    setCursorActivity({
      id: "fg_task",
      label: "结束实时对话…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.FOREGROUND_TASK,
    });
    clearCursorActivity("fg_task");
    clearCursorActivity("live_voice", { force: true });

    // Hide must NOT start concurrently before the first in-flight IPC settles
    expect(started).toEqual([{ cmd: "mode", label: "思考中…" }]);

    releaseFirst();
    await new Promise((r) => setTimeout(r, 20));

    // Stale intermediate mode updates coalesced directly into hide, arriving strictly AFTER mode
    expect(completed).toEqual([
      { cmd: "mode", label: "思考中…" },
      { cmd: "hide", label: undefined },
    ]);
  } finally {
    setNativeCursorTransportForTests(null);
    resetCursorCoordinatorForTests();
  }
});




test("StreamingActionQueue executes multi-step streamed commands sequentially without deferral barriers and cancels cleanly on explicit abort", async () => {
  const guard = new InputGuard();
  guard.reset(1000);
  guard.recordLlmRtt(480);

  const executedOrder: string[] = [];
  const queue = new StreamingActionQueue<string>({
    executor: async (tc) => {
      await new Promise((r) => setTimeout(r, 8));
      executedOrder.push(tc.id);
      return `ok:${tc.name}`;
    },
  });

  // Enqueue 3 streamed actions sequentially while draining concurrently (zero deferral barriers)
  expect(
    queue.enqueueFromStream({ id: "a1", name: "mouse_click", arguments: { x: 100, y: 200 } }),
  ).toBe(true);
  expect(
    queue.enqueueFromStream({ id: "a2", name: "keyboard_type", arguments: { text: "halo" } }),
  ).toBe(true);
  expect(
    queue.enqueueFromStream({ id: "a3", name: "keyboard_hotkey", arguments: { keys: ["return"] } }),
  ).toBe(true);

  const [r1, r2, r3] = await Promise.all([
    queue.getPromise("a1")!,
    queue.getPromise("a2")!,
    queue.getPromise("a3")!,
  ]);
  expect(executedOrder).toEqual(["a1", "a2", "a3"]);
  expect(r1.status).toBe("executed");
  expect(r2.status).toBe("executed");
  expect(r3.status).toBe("executed");
  expect(r1.timing.executionMs).toBeGreaterThanOrEqual(5);

  guard.recordConfirmedCommand({
    id: "a1",
    tool: "mouse_click",
    summary: "点击搜索框",
    ok: true,
    readyToStartMs: r1.timing.readyToStartMs,
    executionMs: r1.timing.executionMs,
  });
  guard.annotateLatestScreenChange(true);
  const temporal = guard.formatTemporalContext({
    frontmostApp: "Safari",
    frontmostWindow: "GitHub",
    cursorX: 412,
    cursorY: 228,
    frameAgeMs: 14,
    frameSource: "scstream_live",
  });
  expect(temporal).toContain("RTT: 480ms");
  expect(temporal).toContain("FrameAge: 14ms");
  expect(temporal).toContain("Confirmed commands:");
  expect(temporal).toContain("changed=true");

  // Explicit abort cancels remaining queued actions immediately
  const ac = new AbortController();
  const q2 = new StreamingActionQueue<string>({
    signal: ac.signal,
    executor: async (tc) => {
      if (tc.id === "t1") {
        ac.abort("user_stop");
      }
      return `done:${tc.id}`;
    },
  });
  q2.enqueueFromStream({ id: "t1", name: "mouse_click", arguments: { x: 10, y: 10 } });
  q2.enqueueFromStream({ id: "t2", name: "keyboard_type", arguments: { text: "abc" } });
  const [tr1, tr2] = await Promise.all([q2.getPromise("t1")!, q2.getPromise("t2")!]);
  expect(tr1.status).toBe("executed");
  expect(tr2.status).toBe("cancelled");
});




test("mouse_sketch parses structured & shorthand curved strokes and flows alongside narration", () => {
  const parsed = parseSketchStrokesArg([
    {
      points: [
        { x: 320, y: 410 },
        { x: 380, y: 310, pause_ms: 120 },
        { x: 490, y: 340 },
      ],
    },
    [
      [490, 340],
      [560, 420, 90],
    ],
  ]);
  expect(parsed.length).toBe(2);
  expect(parsed[0].length).toBe(3);
  expect(parsed[0][1].pauseMs).toBe(120);
  expect(parsed[1].length).toBe(2);
  expect(parsed[1][1].pauseMs).toBe(90);

  expect(isGuiStateMutationTool("mouse_sketch")).toBe(true);
  expect(isVisibleDesktopActionTool("mouse_sketch")).toBe(true);
  expect(TRAJECTORY_TOOLS.has("mouse_sketch")).toBe(true);

  // Pure mouse_sketch beat flows concurrently with its own narration ("边画边说、边画边想")
  expect(
    decidePreToolSpeechGate({
      timingMode: "speak_first",
      toolCalls: [{ name: "mouse_sketch", arguments: { strokes: [] } }],
      hasEnqueuedSpeechInThisStep: true,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
      priorBeatSpeechBusy: false,
    }),
  ).toBe("wait_audio_start_or_backlog");

  // Still waits for prior beat's unfinished speech or mixed click+sketch turns
  expect(
    decidePreToolSpeechGate({
      timingMode: "speak_first",
      toolCalls: [{ name: "mouse_sketch", arguments: { strokes: [] } }],
      hasEnqueuedSpeechInThisStep: true,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
      priorBeatSpeechBusy: true,
    }),
  ).toBe("wait_idle");
  expect(
    decidePreToolSpeechGate({
      timingMode: "speak_first",
      toolCalls: [
        { name: "mouse_click", arguments: { x: 200, y: 200 } },
        { name: "mouse_sketch", arguments: { strokes: [] } },
      ],
      hasEnqueuedSpeechInThisStep: true,
      hasHeldVisualSpeechInThisStep: false,
      priorOrCurrentSpeechBusy: true,
      priorBeatSpeechBusy: false,
    }),
  ).toBe("wait_idle");
});




test("HandMotorBus dual-slot soft-lift, 4D brush pressure parsing, and Always-On Look-While-Acting visual anomaly detection", async () => {
  // 1. 4D per-stroke weight and per-waypoint pressure parsing
  const detailed = parseSketchStrokesDetailedArg([
    {
      weight: "light",
      points: [
        { x: 200, y: 300, pressure: 0.22 },
        { x: 350, y: 260, pause_ms: 90, pressure: 0.35 },
      ],
    },
    {
      weight: "heavy",
      points: [
        { x: 350, y: 260, pressure: 0.92 },
        { x: 520, y: 340, pressure: 0.85 },
      ],
    },
  ]);
  expect(detailed.length).toBe(2);
  expect(detailed[0].weight).toBe("light");
  expect(detailed[0].points[0].pressure).toBe(0.22);
  expect(detailed[1].weight).toBe("heavy");
  expect(detailed[1].points[0].pressure).toBe(0.92);
  expect(isSoftLiftCapableTool("mouse_sketch")).toBe(true);
  expect(isSoftLiftCapableTool("mouse_click")).toBe(false);

  // 2. Always-On Sight (`evaluateMidActionVisualAnomaly`): normal local strokes do NOT false-alarm,
  //    while unexpected focus steal or massive scene jump fires immediately MID-ACTION!
  const normalDrawPulse = {
    running: true,
    seq: 40,
    baselineSeq: 38,
    frameAgeMs: 40,
    quietMs: 80,
    motionActive: true,
    lastChangeRatio: 0.12,
    driftRatio: 0.14,
    frontmostApp: "Google Chrome",
    frontmostPid: 100,
    frontmostChangedSinceBaseline: false,
    sceneShifted: false,
  };
  expect(
    evaluateMidActionVisualAnomaly({
      pulse: normalDrawPulse,
      expectedApp: "Google Chrome",
      activeToolName: "mouse_sketch",
    }),
  ).toBeNull();

  const focusStealPulse = {
    ...normalDrawPulse,
    seq: 41,
    frontmostApp: "System Settings",
    frontmostChangedSinceBaseline: true,
  };
  expect(
    evaluateMidActionVisualAnomaly({
      pulse: focusStealPulse,
      expectedApp: "Google Chrome",
      activeToolName: "mouse_sketch",
    })?.kind,
  ).toBe("mid_action_focus_steal");

  // Intentional app launcher (`open_app`) does NOT trigger focus-steal anomaly
  expect(
    evaluateMidActionVisualAnomaly({
      pulse: focusStealPulse,
      expectedApp: "Google Chrome",
      activeToolName: "open_app",
    }),
  ).toBeNull();

  const sceneJumpPulse = {
    ...normalDrawPulse,
    seq: 42,
    driftRatio: 0.62,
    sceneShifted: true,
  };
  expect(
    evaluateMidActionVisualAnomaly({
      pulse: sceneJumpPulse,
      expectedApp: "Google Chrome",
      activeToolName: "mouse_sketch",
    })?.kind,
  ).toBe("mid_action_scene_jump");

  // 3. LiveVisualSyncController + HandMotorBus integration:
  //    While Slot A is actively sketching, a mid-action anomaly triggers graceful soft-lift on Slot A
  //    and silently supersedes stale queued Slot B strokes!
  let softLiftCalls = 0;
  let releaseSlotA!: () => void;
  const handBus = new HandMotorBus({
    softLiftSink: () => {
      softLiftCalls += 1;
    },
  });

  let anomalyCount = 0;
  let currentPulse = normalDrawPulse;
  const visualSync = new LiveVisualSyncController({
    pulseProbe: async () => currentPulse,
    onMidActionAnomaly: (ev) => {
      anomalyCount += 1;
      handBus.supersedeOlderBeats(2, { softLiftActive: true, reason: ev.summary });
    },
  });
  visualSync.onFrameAnchored("Google Chrome", 38);
  visualSync.beginSelfAction("mouse_sketch");

  const slotAPromise = handBus.enqueue({
    id: "stroke_1",
    beatId: 1,
    toolName: "mouse_sketch",
    weight: "heavy",
    softLiftCapable: true,
    interruptible: true,
    execute: () =>
      new Promise<string>((resolve) => {
        releaseSlotA = () => resolve("lifted_cleanly");
      }),
  });
  const slotBPromise = handBus.enqueue({
    id: "stroke_2",
    beatId: 1,
    toolName: "mouse_sketch",
    weight: "light",
    softLiftCapable: true,
    interruptible: true,
    execute: async () => "should_never_run",
  });

  // Normal drawing tick: eyes open, zero false alarms
  await visualSync.tick();
  expect(anomalyCount).toBe(0);
  expect(softLiftCalls).toBe(0);
  expect(handBus.formatTelemetry()).toContain("hand=active(mouse_sketch, weight=heavy");

  // Sudden popup steals focus mid-stroke -> immediate soft-lift + Slot B superseded
  currentPulse = focusStealPulse;
  await visualSync.tick();
  expect(anomalyCount).toBe(1);
  expect(softLiftCalls).toBe(1);

  const slotBRes = await slotBPromise;
  expect(slotBRes.status).toBe("superseded");

  releaseSlotA();
  const slotARes = await slotAPromise;
  expect(slotARes.status).toBe("executed");
  expect(slotARes.softLifted).toBe(true);
  visualSync.endSelfAction({ updatedFrontmostApp: "System Settings" });
  visualSync.stop();
});
