import "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { buildGuiTraceEntry } from "../../src/agent/runtime";
import { buildLiveCursorPayload } from "../../src/agent/live";
import { batchCursorUpdates, beginSpatialCursorAction, clearCursorActivitiesByPrefix, clearCursorActivity, CURSOR_PRIORITY, endSpatialCursorAction, formatCompactCursorSnapshot, isSpatialCursorDwellActive, releaseSpatialCursorDwell, resetCursorCoordinatorForTests, retainSpatialCursorDwell, sanitizeSingleLineCursorLabel, setCursorActivity, setCursorDispatchSinkForTests } from "../../src/agent/cursor/status";
import { getToolsForMode } from "../../src/agent/tools/catalog";

test("buildLiveCursorPayload always tracks the real macOS system cursor across all live phases", () => {
  // Real macOS cursor mode: companion HUD ALWAYS follows the real system pointer (no simulated cursor!)
  const speaking = buildLiveCursorPayload("speaking");
  expect(speaking.cmd).toBe("mode");
  expect(speaking.mode).toBe("live");
  expect(speaking.level).toBeUndefined();
  expect(speaking.follow).toBe(true);
  expect(speaking.forceFollow).toBe(true);
  expect(speaking.label).toBe("正在说话…");

  // All in-progress live phases use minimalist text-only `live` mode with trailing `…` for animated three dots
  for (const phase of ["connecting", "listening", "hearing", "transcribing", "ptt_hold", "thinking", "speaking"] as const) {
    const p = buildLiveCursorPayload(phase);
    expect(p.cmd).toBe("mode");
    expect(p.mode).toBe("live");
    expect(p.level).toBeUndefined();
    expect(p.follow).toBe(true);
    expect(p.forceFollow).toBe(true);
    expect(p.label?.endsWith("…")).toBe(true);
  }

  // Muted state is static (no trailing `…`, no redundant glyph or audio level)
  const muted = buildLiveCursorPayload("muted");
  expect(muted.cmd).toBe("mode");
  expect(muted.mode).toBe("live");
  expect(muted.level).toBeUndefined();
  expect(muted.follow).toBe(true);
  expect(muted.forceFollow).toBe(true);
  expect(muted.label).toBe("通话已静音");

  // Even when keepDetached is passed, real-mouse HUD never spawns a detached fake cursor
  const midMouseThinking = buildLiveCursorPayload("thinking", { keepDetached: true });
  expect(midMouseThinking.follow).toBe(true);
  expect(midMouseThinking.forceFollow).toBe(true);

  // PTT hold matches Voice Mode hearing label identically (no live transcript words next to cursor)
  const hearing = buildLiveCursorPayload("hearing");
  const pttHold = buildLiveCursorPayload("ptt_hold");
  expect(pttHold.label).toBe("正在听你说…");
  expect(pttHold.label).toBe(hearing.label);

  // PTT standby hides cleanly
  expect(buildLiveCursorPayload("ptt_standby")).toEqual({ cmd: "hide" });
});

test("ExecutionVisualNoteStreamer emits glass cards progressively as paragraphs arrive and suppresses on annotate_screen", async () => {
  const { ExecutionVisualNoteStreamer } = await import("../../src/agent/cursor/visual-streamer");
  const { Native } = await import("../../src/native");
  const origAnnotate = Native.annotateScreen;
  const calls: Array<{ text?: string; keepExisting?: boolean }> = [];
  (Native as { annotateScreen: typeof Native.annotateScreen }).annotateScreen = async (args) => {
    calls.push({ text: args.text, keepExisting: args.keepExisting });
    return {
      ok: true,
      logicalX: args.x,
      logicalY: args.y,
      endX: args.x + 40,
      endY: args.y,
      style: "text",
      drawnMs: 100,
      cancelled: false,
    };
  };
  try {
    const streamer = new ExecutionVisualNoteStreamer({ keepExisting: false });
    streamer.pushDelta("第一段结论：我们已定位到多张卡片同时弹出的原因。");
    expect(calls.length).toBe(0);
    streamer.pushDelta("\n\n");
    await streamer.finish({ flushRemainder: false });
    expect(calls.length).toBe(1);
    expect(calls[0].text).toContain("第一段结论");
    expect(calls[0].keepExisting).toBe(false);

    streamer.pushDelta("第二段补充：现在每张卡片写完再出下一张。");
    const shown = await streamer.finish({ flushRemainder: true });
    expect(calls.length).toBe(2);
    expect(calls[1].text).toContain("第二段补充");
    expect(calls[1].keepExisting).toBe(true);
    expect(shown).toContain("第一段结论");
    expect(shown).toContain("第二段补充");

    // Suppresses queued cards if explicit `annotate_screen` tool takes over
    calls.length = 0;
    const suppressed = new ExecutionVisualNoteStreamer();
    suppressed.markToolCallStarted("annotate_screen");
    suppressed.pushDelta("这段文字不应该再重复贴出来。\n\n");
    expect(await suppressed.finish({ flushRemainder: true })).toBe("");
    expect(calls.length).toBe(0);
  } finally {
    (Native as { annotateScreen: typeof Native.annotateScreen }).annotateScreen = origAnnotate;
  }
});




test("Unified cursor status coordinator keeps display strictly single-line compact, syncs background silent tasks, and shows +N badge on concurrency", () => {
  expect(sanitizeSingleLineCursorLabel("第一行\n第二行\t  第三行")).toBe("第一行 第二行 第三行");
  expect(sanitizeSingleLineCursorLabel("这是一个非常非常非常非常非常长的鼠标状态文案测试超过二十四个字符").length).toBeLessThanOrEqual(24);

  const dispatched: Array<Record<string, unknown>> = [];
  resetCursorCoordinatorForTests();
  setCursorDispatchSinkForTests((payload) => {
    dispatched.push(payload as unknown as Record<string, unknown>);
  });

  try {
    // 1. Passive realtime listening alone -> clean single-line, no badge, forceFollow
    setCursorActivity({
      id: "live_voice",
      label: "实时聆听中…",
      mode: "live",
      priority: CURSOR_PRIORITY.PASSIVE_LIVE,
      isWork: false,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      label: "实时聆听中…",
      badge: "",
      forceFollow: true,
    });

    // 2. Background silent task starts while listening -> surfaces silent task cleanly without bogus +1 for passive listening
    setCursorActivity({
      id: "bg_evolution",
      label: "后台整理记忆…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.BACKGROUND_SILENT,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      label: "后台整理记忆…",
      badge: "",
      forceFollow: true,
    });

    // 3. Second concurrent background silent task starts -> single-line + `+1` badge!
    setCursorActivity({
      id: "bg_updater",
      label: "后台下载更新 45%",
      mode: "spinner",
      priority: CURSOR_PRIORITY.BACKGROUND_SILENT,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      badge: "+1",
      forceFollow: true,
    });

    // 4. Foreground task + concurrent silent tasks -> follows real macOS pointer with `+2` badge
    setCursorActivity({
      id: "fg_task",
      label: "执行命令…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.FOREGROUND_TASK,
      keepDetached: true,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      follow: true,
      forceFollow: true,
      label: "执行命令…",
      badge: "+2",
    });

    // 5. Normal voice interruption (side-channel reply) while detached task + silent tasks run -> primary voice + `+3`
    setCursorActivity({
      id: "rt_side_reply",
      label: "正在说话…",
      mode: "waveform",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
      keepDetached: false,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      label: "正在说话…",
      badge: "+3",
    });

    // 6. Clearing all slots cleanly emits `hide`
    clearCursorActivity("rt_side_reply");
    clearCursorActivity("fg_task");
    clearCursorActivity("bg_updater");
    clearCursorActivity("bg_evolution");
    clearCursorActivity("live_voice");
    expect(dispatched.at(-1)).toEqual({ cmd: "hide" });

    // 7. Pure reducer sanity check for 3 parallel read-only tools -> single line + `+2`
    const snap = formatCompactCursorSnapshot([
      {
        id: "tool:1",
        label: "搜索网页中…",
        mode: "spinner",
        priority: CURSOR_PRIORITY.FOREGROUND_TASK,
        keepDetached: true,
        isWork: true,
        resumeFromLast: false,
        updatedAt: 3,
      },
      {
        id: "tool:2",
        label: "读取网页中…",
        mode: "spinner",
        priority: CURSOR_PRIORITY.FOREGROUND_TASK,
        keepDetached: true,
        isWork: true,
        resumeFromLast: false,
        updatedAt: 2,
      },
      {
        id: "tool:3",
        label: "查阅知识库…",
        mode: "spinner",
        priority: CURSOR_PRIORITY.FOREGROUND_TASK,
        keepDetached: true,
        isWork: true,
        resumeFromLast: false,
        updatedAt: 1,
      },
    ]);
    expect(snap.label).toBe("搜索网页中…");
    expect(snap.badge).toBe("+2");
    expect(snap.activeWorkCount).toBe(3);
  } finally {
    setCursorDispatchSinkForTests(null);
    resetCursorCoordinatorForTests();
  }
});




test("beginSpatialCursorAction blocks mid-gesture forceFollow hijacks, avoids phantom +1 badge, and cleanly syncs post-action label", () => {
  const dispatched: Array<Record<string, unknown>> = [];
  resetCursorCoordinatorForTests();
  setCursorDispatchSinkForTests((payload) => {
    dispatched.push(payload as unknown as Record<string, unknown>);
  });

  try {
    // Active foreground task running before a spatial drag/scroll
    setCursorActivity({
      id: "fg_task",
      label: "整理窗口中…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.FOREGROUND_TASK,
      keepDetached: true,
      isWork: true,
    });
    const beforeCount = dispatched.length;

    // Starting a native spatial action reserves SPATIAL_ACTION without firing a redundant pre-action IPC
    const token = beginSpatialCursorAction("拖拽");
    expect(dispatched.length).toBe(beforeCount);

    // Concurrent live voice update (priority 92) arrives mid-drag:
    // MUST preserve primary spatial label, keep tracking real cursor (`follow: true`), and avoid phantom +1 badge!
    setCursorActivity({
      id: "live_voice",
      label: "听你说…",
      mode: "waveform",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
      keepDetached: false,
      isWork: false,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      mode: "pointer",
      follow: true,
      forceFollow: true,
      label: "拖拽",
      badge: "",
    });

    // A genuine concurrent background task starts mid-drag -> badge accurately updates to "+1"
    setCursorActivity({
      id: "bg_evolution",
      label: "后台整理记忆…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.BACKGROUND_SILENT,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      follow: true,
      forceFollow: true,
      label: "拖拽",
      badge: "+1",
    });

    // Ending the spatial action immediately invalidates cache and flushes the next active state cleanly (zero stale "拖拽")
    endSpatialCursorAction(token);
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      mode: "waveform",
      label: "听你说…",
      badge: "+2",
    });
  } finally {
    setCursorDispatchSinkForTests(null);
    resetCursorCoordinatorForTests();
  }
});




test("spatial mouse & annotate tools require explicit coordinate_space and buildGuiTraceEntry captures full observability fields", () => {
  const liveTools = getToolsForMode(true, { liveScreenShare: true });
  for (const name of ["mouse_click", "mouse_move", "mouse_drag", "mouse_scroll", "annotate_screen"]) {
    const spec = liveTools.find((t) => t.name === name);
    expect(spec).toBeDefined();
    expect(spec?.parameters.required).toContain("coordinate_space");
  }

  const trace = buildGuiTraceEntry({
    mode: "live",
    turnId: 7,
    step: 1,
    ok: true,
    tool: "mouse_click",
    label: "播放",
    requestedSpace: "normalized",
    rawCoords: [500, 920],
    resolvedCoords: [756, 903],
    axSnapped: false,
    windowApp: "Music",
    windowWasInactive: true,
    activatedBeforeClick: true,
    hitRole: "AXButton",
    hitTitle: "播放",
    hitValue: "0",
    frameSource: "scstream_fresh",
    frameAgeMs: 18,
    captureMs: 22,
    screenChanged: true,
    roiChanged: true,
  });
  expect(trace.ts).toBeTruthy();
  expect(trace.frameSource).toBe("scstream_fresh");
  expect(trace.screenChanged).toBe(true);
  expect(trace.activatedBeforeClick).toBe(true);
});




test("Real macOS cursor companion HUD tracks speaking/listening seamlessly and exposes wait_for_speech pacing", () => {
  const dispatched: Array<Record<string, unknown>> = [];
  resetCursorCoordinatorForTests();
  setCursorDispatchSinkForTests((payload) => {
    dispatched.push(payload as unknown as Record<string, unknown>);
  });

  try {
    expect(isSpatialCursorDwellActive()).toBe(false);
    const token = beginSpatialCursorAction("悬停进度条");
    expect(isSpatialCursorDwellActive()).toBe(true);
    endSpatialCursorAction(token);
    expect(isSpatialCursorDwellActive()).toBe(true);

    // Transitioning to speaking or listening always follows the real macOS pointer cleanly (no simulated cursor)
    setCursorActivity({
      id: "live_voice",
      label: "正在说话…",
      mode: "waveform",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
      keepDetached: false,
      isWork: true,
    });
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      mode: "waveform",
      follow: true,
      forceFollow: true,
      label: "正在说话…",
    });

    // Explicitly releasing spatial dwell keeps HUD synchronized cleanly
    releaseSpatialCursorDwell({ force: true });
    expect(isSpatialCursorDwellActive()).toBe(false);
    expect(dispatched.at(-1)).toMatchObject({
      cmd: "mode",
      follow: true,
      forceFollow: true,
      label: "正在说话…",
    });
  } finally {
    setCursorDispatchSinkForTests(null);
    resetCursorCoordinatorForTests();
  }
});




test("atomic cursor batch teardown emits a single hide with zero stale mode flashes", () => {
  resetCursorCoordinatorForTests();
  const dispatched: Array<{ cmd: string; label?: string }> = [];
  setCursorDispatchSinkForTests((payload) => {
    dispatched.push({ cmd: payload.cmd, label: payload.label });
  });

  try {
    // Simulate Halo self-closing via `end_voice_session` while live_voice + fg_task + dwell are active
    setCursorActivity({
      id: "live_voice",
      label: "思考中…",
      mode: "live",
      priority: CURSOR_PRIORITY.FOREGROUND_VOICE,
    });
    setCursorActivity({
      id: "fg_task",
      label: "结束实时对话…",
      mode: "spinner",
      priority: CURSOR_PRIORITY.FOREGROUND_TASK,
    });
    retainSpatialCursorDwell();
    dispatched.length = 0;

    batchCursorUpdates(
      () => {
        clearCursorActivity("live_voice", { force: true });
        clearCursorActivity("fg_task");
        clearCursorActivitiesByPrefix("tool:");
        releaseSpatialCursorDwell({ force: true });
      },
      { force: true },
    );

    expect(dispatched).toEqual([{ cmd: "hide", label: undefined }]);
  } finally {
    setCursorDispatchSinkForTests(null);
    resetCursorCoordinatorForTests();
  }
});
