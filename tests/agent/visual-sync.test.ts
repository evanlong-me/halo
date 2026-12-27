import { withVoiceMode } from "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { evaluateExternalVisualDrift, evaluatePreActionVisualGuard, formatLiveVideoStreamTelemetry, isTransientOverlayAppName, LiveVisualSyncController } from "../../src/agent/live";
import { LiveSpeechBeatScheduler, LocalSpeechPipeline, type LocalAudioTelemetrySnapshot } from "../../src/agent/live";

test("Eye-Hand-Mouth LiveVisualSyncController detects external SCStream drift, triggers speech soft-supersede, clears stale annotations, and guards blind actions", async () => {
  await withVoiceMode(async () => {
  // 1. Suppresses self-caused edits while catching external app switch & major scene shift
  expect(
    evaluateExternalVisualDrift({
      pulse: {
        running: true,
        seq: 12,
        baselineSeq: 10,
        frameAgeMs: 40,
        quietMs: 80,
        motionActive: false,
        lastChangeRatio: 0.35,
        driftRatio: 0.42,
        frontmostApp: "Notes",
        frontmostPid: 100,
        frontmostChangedSinceBaseline: false,
        sceneShifted: true,
      },
      expectedApp: "Notes",
      selfActionInFlight: true,
      msSinceSelfActionEnded: 0,
    }),
  ).toBeNull();

  const externalShift = evaluateExternalVisualDrift({
    pulse: {
      running: true,
      seq: 15,
      baselineSeq: 10,
      frameAgeMs: 50,
      quietMs: 120,
      motionActive: false,
      lastChangeRatio: 0.45,
      driftRatio: 0.48,
      frontmostApp: "Safari",
      frontmostPid: 200,
      frontmostChangedSinceBaseline: true,
      sceneShifted: true,
    },
    expectedApp: "Notes",
    selfActionInFlight: false,
    msSinceSelfActionEnded: 1500,
  });
  expect(externalShift?.kind).toBe("app_switched");
  expect(externalShift?.summary).toContain("Notes");
  expect(externalShift?.summary).toContain("Safari");

  // 2. Pre-Action Visual Guard stops blind clicks/typing on stale screens while allowing open_app
  const blockedClick = evaluatePreActionVisualGuard({
    toolName: "mouse_click",
    pulse: {
      running: true,
      seq: 20,
      baselineSeq: 15,
      frameAgeMs: 30,
      quietMs: 90,
      motionActive: false,
      lastChangeRatio: 0.4,
      driftRatio: 0.46,
      frontmostApp: "Safari",
      frontmostPid: 200,
      frontmostChangedSinceBaseline: false,
      sceneShifted: true,
    },
    expectedApp: "Safari",
    stepAlreadyMutatedScreen: false,
  });
  expect(blockedClick.allow).toBe(false);
  expect(blockedClick.kind).toBe("scene_shifted");

  const blockedMidBatchType = evaluatePreActionVisualGuard({
    toolName: "keyboard_type",
    pulse: {
      running: true,
      seq: 22,
      baselineSeq: 20,
      frameAgeMs: 25,
      quietMs: 60,
      motionActive: false,
      lastChangeRatio: 0.5,
      driftRatio: 0.5,
      frontmostApp: "Finder",
      frontmostPid: 300,
      frontmostChangedSinceBaseline: true,
      sceneShifted: true,
    },
    expectedApp: "Notes",
    stepAlreadyMutatedScreen: true,
    batchLaunchedApp: false,
  });
  expect(blockedMidBatchType.allow).toBe(false);
  expect(blockedMidBatchType.kind).toBe("app_switched");

  const allowedOpenApp = evaluatePreActionVisualGuard({
    toolName: "open_app",
    pulse: {
      running: true,
      seq: 22,
      baselineSeq: 20,
      frameAgeMs: 25,
      quietMs: 60,
      motionActive: false,
      lastChangeRatio: 0.5,
      driftRatio: 0.8,
      frontmostApp: "Finder",
      frontmostPid: 300,
      frontmostChangedSinceBaseline: true,
      sceneShifted: true,
    },
    expectedApp: "Notes",
    stepAlreadyMutatedScreen: false,
  });
  expect(allowedOpenApp.allow).toBe(true);

  // 3. End-to-end: External scene shift while Halo is narrating drops stale queued clauses & clears annotation
  let audioState: LocalAudioTelemetrySnapshot = {
    speaking: false,
    ttsInFlight: false,
    bufferedMs: 0,
  };
  const dispatched: string[] = [];
  const scheduler = new LiveSpeechBeatScheduler({
    turnGen: 999,
    ephemeralLookaheadMs: 1000,
    inFlightHoldMs: 0,
    telemetryProbe: () => audioState,
    dispatchSink: async (_turnGen, clause) => {
      dispatched.push(clause);
      audioState = { speaking: true, ttsInFlight: true, bufferedMs: 2000 };
      return true;
    },
  });

  let clearedAnnotation = false;
  let beatSeq = 1;
  let currentPulse = {
    running: true,
    seq: 5,
    baselineSeq: 5,
    frameAgeMs: 30,
    quietMs: 400,
    motionActive: false,
    lastChangeRatio: 0.0,
    driftRatio: 0.0,
    frontmostApp: "Notes",
    frontmostPid: 100,
    frontmostChangedSinceBaseline: false,
    sceneShifted: false,
  };
  const visualSync = new LiveVisualSyncController({
    pulseProbe: async () => currentPulse,
    onExternalSceneShift: () => {
      scheduler.supersedeOlderBeats(++beatSeq, "visual_scene_shift");
    },
    onClearStaleAnnotation: () => {
      clearedAnnotation = true;
    },
  });
  visualSync.onFrameAnchored("Notes", 5);
  visualSync.markAnnotationActive(true);

  const step1 = new LocalSpeechPipeline({
    turnGen: 999,
    stepIndex: 0,
    beatId: 1,
    scheduler,
    defaultDroppable: true,
  });
  step1.pushDelta("你看备忘录左上角这个按钮。");
  step1.pushDelta("我待会儿顺便把下面的标签也整理一下。");
  step1.markToolCallStarted("annotate_screen");
  await step1.finish(true);
  expect(dispatched).toEqual(["你看备忘录左上角这个按钮。"]);
  expect(scheduler.getPendingCount()).toBe(1);

  // Screen switches externally to Safari while Halo is still speaking Clause 1A
  currentPulse = {
    ...currentPulse,
    seq: 9,
    driftRatio: 0.62,
    lastChangeRatio: 0.62,
    frontmostApp: "Safari",
    frontmostPid: 200,
    frontmostChangedSinceBaseline: true,
    sceneShifted: true,
  };
  const driftEvt = await visualSync.tick();
  expect(driftEvt?.kind).toBe("app_switched");
  expect(clearedAnnotation).toBe(true);
  // Stale un-spoken clause about Notes was naturally dropped; active clause 1A was NOT hard-cut!
  expect(scheduler.getPendingCount()).toBe(0);
  expect(step1.getSupersededClauses()).toEqual(["我待会儿顺便把下面的标签也整理一下。"]);
  expect(visualSync.consumePendingShiftNote()).toContain("Safari");

  const tel = formatLiveVideoStreamTelemetry({
    motionActive: true,
    quietMs: 55,
    lastChangeRatio: 0.18,
    externalShiftNote: "画面已切换",
  });
  expect(tel).toContain("video_stream=animating(delta=18%, quiet=55ms)");
  expect(tel).toContain("画面已切换");

  visualSync.stop();
  scheduler.cancelAll();
  });
});




test("visual sync ignores transient overlays, prevents sticky frontmost spam, and deduplicates scene_shifted per baseline", async () => {
  expect(isTransientOverlayAppName("CleanShot X")).toBe(true);
  expect(isTransientOverlayAppName("Halo")).toBe(true);
  expect(isTransientOverlayAppName("ControlCenter")).toBe(true);
  expect(isTransientOverlayAppName("Safari")).toBe(false);

  const recorderFlickerPulse = {
    running: true,
    seq: 20,
    baselineSeq: 18,
    frameAgeMs: 40,
    quietMs: 320,
    motionActive: false,
    lastChangeRatio: 0.005,
    driftRatio: 0.005,
    frontmostApp: "CleanShot X",
    frontmostPid: 888,
    frontmostChangedSinceBaseline: true,
    sceneShifted: false,
  };
  expect(
    evaluateExternalVisualDrift({
      pulse: recorderFlickerPulse,
      expectedApp: "Grok Build",
      selfActionInFlight: false,
      msSinceSelfActionEnded: 2000,
    }),
  ).toBeNull();
  expect(
    evaluatePreActionVisualGuard({
      toolName: "mouse_click",
      pulse: recorderFlickerPulse,
      expectedApp: "Grok Build",
      stepAlreadyMutatedScreen: false,
    }).allow,
  ).toBe(true);

  // Sticky ObjC flag when prevApp === currentApp must NEVER emit false app_switched
  expect(
    evaluateExternalVisualDrift({
      pulse: {
        ...recorderFlickerPulse,
        frontmostApp: "Notes",
        frontmostChangedSinceBaseline: true,
      },
      expectedApp: "Notes",
      selfActionInFlight: false,
      msSinceSelfActionEnded: 2000,
    }),
  ).toBeNull();

  // LiveVisualSyncController fires scene_shifted at most once per anchored baselineSeq
  let shiftCount = 0;
  let currentPulse = {
    running: true,
    seq: 42,
    baselineSeq: 40,
    frameAgeMs: 30,
    quietMs: 400,
    motionActive: false,
    lastChangeRatio: 0.45,
    driftRatio: 0.45,
    frontmostApp: "Safari",
    frontmostPid: 300,
    frontmostChangedSinceBaseline: false,
    sceneShifted: true,
  };
  const controller = new LiveVisualSyncController({
    pulseProbe: async () => currentPulse,
    onExternalSceneShift: () => {
      shiftCount += 1;
    },
  });
  controller.onFrameAnchored("Safari", 40);
  await controller.tick();
  await controller.tick();
  expect(shiftCount).toBe(1);
  controller.stop();
});
