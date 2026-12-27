import "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { buildWorkingMemoryEchoSection, isSubstantiveActionTool, openAgent, resetFlowStateForTests, selectHomeReusableWorkflows, shouldAutoContinueUnfinishedPlan, shouldPersistTaskAsAction, shouldReturnHomeOnWake, startTask, upsertWorkingMemoryEcho, type WorkingMemoryEcho } from "../../src/agent/runtime";
import { activeAgent, agents, closeActiveAgent, createAgent, createEphemeralAgent, ephemeralSession, isSessionPersisted, promoteEphemeralAgent } from "../../src/agent/memory/sessions";

test("working-memory echo decays cleanly, caps at 2 items, and wakes hidden HUD to Home after idle", () => {
  const t0 = 1_700_000_000_000;
  let echoes: WorkingMemoryEcho[] = [];
  echoes = upsertWorkingMemoryEcho(
    echoes,
    {
      sessionId: "s1",
      prompt: "查一下 Cloudflare Workers 免费额度",
      outcome: "每天 10 万次请求",
      app: "Safari",
      completedAt: t0,
    },
    t0,
  );
  echoes = upsertWorkingMemoryEcho(
    echoes,
    {
      sessionId: "s2",
      prompt: "打开 Figma 调整按钮圆角",
      outcome: "已调整为 8px",
      app: "Figma",
      completedAt: t0 + 60_000,
    },
    t0 + 60_000,
  );
  echoes = upsertWorkingMemoryEcho(
    echoes,
    {
      sessionId: "s3",
      prompt: "整理桌面截图",
      outcome: "已移动 12 张截图",
      app: "Finder",
      completedAt: t0 + 120_000,
    },
    t0 + 120_000,
  );

  // Bounded to latest 2 entries
  expect(echoes.map((e) => e.sessionId)).toEqual(["s3", "s2"]);

  // Section includes valid recent echoes and skips excluded current sessionId
  const section = buildWorkingMemoryEchoSection(echoes, t0 + 180_000, "s3");
  expect(section).toContain("Recent Short-Term Working Context");
  expect(section).toContain("Figma");
  expect(section).not.toContain("整理桌面截图");

  // Expired after 10 minutes TTL
  expect(buildWorkingMemoryEchoSection(echoes, t0 + 15 * 60_000)).toBe("");

  // HUD wake-to-Home rules
  expect(
    shouldReturnHomeOnWake({
      activeTab: "main",
      displayedAgentId: "s_old",
      liveContextSessionId: "s_live",
      agentStatus: "idle",
      realtimeLiveActive: false,
      realtimeLiveConnecting: false,
      lastCompletedAt: t0,
      nowMs: t0 + 5_000,
    }),
  ).toBe(true); // read-only inspected older trajectory returns to Home
  expect(
    shouldReturnHomeOnWake({
      activeTab: "main",
      displayedAgentId: "s_live",
      liveContextSessionId: "s_live",
      agentStatus: "idle",
      realtimeLiveActive: false,
      realtimeLiveConnecting: false,
      lastCompletedAt: t0,
      nowMs: t0 + 20_000,
    }),
  ).toBe(false); // just finished 20s ago -> let user inspect result
  expect(
    shouldReturnHomeOnWake({
      activeTab: "main",
      displayedAgentId: "s_live",
      liveContextSessionId: "s_live",
      agentStatus: "idle",
      realtimeLiveActive: false,
      realtimeLiveConnecting: false,
      lastCompletedAt: t0,
      nowMs: t0 + 120_000,
    }),
  ).toBe(true); // stale >90s -> return cleanly to Home
});




test("read-only trajectory inspection does not hijack subsequent startTask execution", async () => {
  resetFlowStateForTests();
  const prevAgents = agents();
  try {
    const oldSession = createAgent("昨天整理的发票任务", "control");
    closeActiveAgent();
    // Simulate read-only inspection of yesterday's trajectory
    openAgent(oldSession.id);

    // Next voice/task command starts a fresh ephemeral execution card, NOT appending onto `oldSession`
    await startTask("查看今天杭州天气");
    const refreshedOld = agents().find((a) => a.id === oldSession.id);
    expect(refreshedOld?.prompt).toBe("昨天整理的发票任务");
    expect(activeAgent()?.id).not.toBe(oldSession.id);
    expect(activeAgent()?.prompt).toBe("查看今天杭州天气");
    // Casual unpromoted run stays ephemeral until substantive desktop steps or deep deliverables occur
    expect(isSessionPersisted(activeAgent()?.id)).toBe(false);
  } finally {
    resetFlowStateForTests();
    closeActiveAgent();
    agents.set(prevAgents);
  }
});




test("lazy action persistence filters casual Q&A while promoting desktop workflows and deep deliverables", () => {
  // 1. Casual quick Q&A -> stays ephemeral (never pollutes Action Trajectories)
  expect(
    shouldPersistTaskAsAction({
      recordedStepCount: 0,
      usedSubstantiveTool: false,
      usedWebSearch: false,
      planStepCount: 0,
      turnCount: 1,
      outcomeText: "杭州今天多云，18到24度。",
    }),
  ).toBe(false);

  // 2. Desktop GUI workflow -> persisted
  expect(
    shouldPersistTaskAsAction({
      recordedStepCount: 1,
      usedSubstantiveTool: false,
      usedWebSearch: false,
      planStepCount: 0,
      turnCount: 1,
      outcomeText: "已点击发送。",
    }),
  ).toBe(true);

  // 3. Substantive non-GUI tool (run_shell / web_fetch / mcp / kb_save) -> persisted
  expect(isSubstantiveActionTool("run_shell")).toBe(true);
  expect(isSubstantiveActionTool("web_fetch")).toBe(true);
  expect(isSubstantiveActionTool("mcp__linear__create_issue")).toBe(true);
  expect(isSubstantiveActionTool("capture_screen")).toBe(false);
  expect(
    shouldPersistTaskAsAction({
      recordedStepCount: 0,
      usedSubstantiveTool: true,
      usedWebSearch: false,
      planStepCount: 0,
      turnCount: 2,
      outcomeText: "已整理 200 个文件。",
    }),
  ).toBe(true);

  // 4. Structured long research report -> persisted
  expect(
    shouldPersistTaskAsAction({
      recordedStepCount: 0,
      usedSubstantiveTool: false,
      usedWebSearch: true,
      planStepCount: 0,
      turnCount: 2,
      outcomeText:
        "1. 方案 A：零延迟本地分流，覆盖 85% 场景。\n2. 方案 B：短期工作记忆余温兜底，覆盖跨任务指代。\n3. 方案 C：高频流程自动结晶为 SKILL.md，形成完整复用闭环。",
    }),
  ).toBe(true);

  // 5. Ephemeral lifecycle -> stays out of `agents()` until explicitly promoted
  const prevAgents = agents();
  try {
    const draft = createEphemeralAgent("今天杭州天气怎么样", "control");
    expect(ephemeralSession()?.id).toBe(draft.id);
    expect(activeAgent()?.id).toBe(draft.id);
    expect(isSessionPersisted(draft.id)).toBe(false);

    const promoted = promoteEphemeralAgent(draft.id, "deep");
    expect(promoted?.actionKind).toBe("deep");
    expect(ephemeralSession()).toBe(null);
    expect(isSessionPersisted(draft.id)).toBe(true);
  } finally {
    resetFlowStateForTests();
    closeActiveAgent();
    agents.set(prevAgents);
  }

  // 6. Home reusable workflow selector prioritizes replayed workflows and excludes 0-step items
  const picked = selectHomeReusableWorkflows(
    [
      { id: "a", stepCount: 0, replayCount: 5, updatedAt: 500 },
      { id: "b", stepCount: 3, replayCount: 0, updatedAt: 400 },
      { id: "c", stepCount: 2, replayCount: 2, updatedAt: 200 },
      { id: "d", stepCount: 4, replayCount: 1, updatedAt: 300 },
    ],
    2,
  );
  expect(picked.map((x) => x.id)).toEqual(["c", "d"]);
});




test("shouldAutoContinueUnfinishedPlan keeps long tasks running on narrative pauses while respecting user questions", () => {
  const plan = [
    { title: "打开浏览器", status: "done" as const },
    { title: "检索资料并整理摘要", status: "in_progress" as const },
    { title: "写入笔记并汇报", status: "pending" as const },
  ];

  const cont = shouldAutoContinueUnfinishedPlan(plan, "好，浏览器已经打开了，接下来我开始整理资料。", 0);
  expect(cont.shouldContinue).toBe(true);
  expect(cont.remainingTitles).toEqual(["检索资料并整理摘要", "写入笔记并汇报"]);

  // Must pause cleanly when genuinely asking the user a question or for login
  expect(shouldAutoContinueUnfinishedPlan(plan, "请问你要用哪个账号登录？", 0).shouldContinue).toBe(false);
  expect(shouldAutoContinueUnfinishedPlan(plan, "这里需要你先扫码登录一下。", 0).shouldContinue).toBe(false);

  // Respects max auto-continue budget (3) and completed plans
  expect(shouldAutoContinueUnfinishedPlan(plan, "继续处理中", 3).shouldContinue).toBe(false);
  expect(
    shouldAutoContinueUnfinishedPlan(
      [{ title: "完成", status: "done" }],
      "全部完成了",
      0,
    ).shouldContinue,
  ).toBe(false);
});
