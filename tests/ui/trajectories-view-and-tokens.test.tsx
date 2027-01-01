import "../helpers/test-utils";
import { expect, open, test } from "nsh/test";
import { type AgentSession } from "../../src/agent/memory/sessions";
import { extractTopTrajectoryKeywords, filterTrajectorySessions } from "../../src/ui/trajectories";
import { presentTrajectoryStep } from "../../src/ui/trajectories";

test("displays per-session token badges and timeline telemetry in redesigned trajectory UI", async () => {
  const now = Date.now();
  // Pure zero-redundancy step presentation checks
  expect(
    presentTrajectoryStep({
      id: "p1",
      kind: "hotkey",
      label: "快捷键 cmd+t",
      tool: "keyboard_hotkey",
      args: { keys: ["cmd", "t"] },
      app: "Google Chrome",
      timestamp: now,
    }),
  ).toEqual({
    kind: "hotkey",
    primaryText: "",
    keycaps: "⌘ T",
    isValueText: false,
    qualifier: "",
    appBadge: "Google Chrome",
  });
  expect(
    presentTrajectoryStep({
      id: "p2",
      kind: "type",
      label: '输入 "https://www.douyin.com"',
      tool: "keyboard_type",
      args: { text: "https://www.douyin.com", press_enter: true },
      app: "Google Chrome",
      timestamp: now,
    }),
  ).toEqual({
    kind: "type",
    primaryText: "https://www.douyin.com",
    keycaps: "↵",
    isValueText: true,
    qualifier: "",
    appBadge: "Google Chrome",
  });
  expect(
    presentTrajectoryStep({
      id: "p3",
      kind: "open",
      label: "打开链接 https://www.douyin.com",
      tool: "open_url",
      args: { url: "https://www.douyin.com" },
      timestamp: now,
    }),
  ).toEqual({
    kind: "open",
    primaryText: "https://www.douyin.com",
    keycaps: "",
    isValueText: true,
    qualifier: "",
    appBadge: "",
  });
  expect(
    presentTrajectoryStep({
      id: "p4",
      kind: "open",
      label: "打开应用 Safari",
      tool: "open_app",
      args: { name: "Safari" },
      app: "Safari",
      timestamp: now,
    }),
  ).toEqual({
    kind: "open",
    primaryText: "打开 Safari",
    keycaps: "",
    isValueText: false,
    qualifier: "",
    appBadge: "",
  });

  const seeded: AgentSession[] = [
    {
      id: "agent_seeded_tok",
      title: "打开 Safari 搜索 Halo",
      prompt: "打开 Safari 搜索 Halo",
      mode: "control",
      createdAt: now - 3000,
      updatedAt: now,
      stepCount: 3,
      lastOutcome: "已在 Safari 中完成搜索。",
      lastDurationMs: 2400,
      tokenUsage: {
        inputTokens: 1200,
        outputTokens: 350,
        totalTokens: 1550,
        cachedTokens: 200,
        calls: 1,
        estimated: false,
        model: "gpt-6.2-sol",
      },
      recordedSteps: [
        {
          id: "st_hotkey",
          kind: "hotkey",
          label: "快捷键 cmd+t",
          tool: "keyboard_hotkey",
          args: { keys: ["cmd", "t"] },
          app: "Safari",
          timestamp: now - 2500,
        },
        {
          id: "st_click",
          kind: "click",
          label: "点击地址栏",
          tool: "mouse_click",
          args: { button: "left" },
          logicalX: 480,
          logicalY: 64,
          app: "Safari",
          timestamp: now - 2000,
        },
        {
          id: "st_type",
          kind: "type",
          label: '输入 "Halo"',
          tool: "keyboard_type",
          args: { text: "Halo", press_enter: true },
          app: "Safari",
          timestamp: now - 1000,
        },
      ],
    },
    {
      id: "agent_seeded_local_tok",
      title: "本地 Ollama 整理备忘",
      prompt: "用本地模型整理备忘",
      mode: "control",
      createdAt: now - 5000,
      updatedAt: now - 4000,
      stepCount: 0,
      lastOutcome: "已整理完成。",
      lastDurationMs: 1200,
      tokenUsage: {
        inputTokens: 8000,
        outputTokens: 1999,
        totalTokens: 9999,
        cachedTokens: 0,
        calls: 2,
        estimated: false,
        model: "qwen3:8b",
      },
      recordedSteps: [],
    },
  ];

  const app = await open("./App.tsx", {
    locale: "zh-CN",
    storage: { "halo.agents.v1": JSON.stringify(seeded) },
  });
  await app.waitFor("打开 Safari 搜索 Halo", { timeout: 3000 });
  expect(app.texts()).toContain("最近轨迹");
  expect(app.texts()).toContain("1 条轨迹");
  expect(app.texts()).toContain("1.6k tok");
  expect(app.texts()).toContain("3 步");
  expect(app.texts()).toContain("2.4s");

  await app.press("打开 Safari 搜索 Halo");
  await app.waitFor("Token 消耗", { timeout: 3000 });
  expect(app.texts()).toContain("Token 消耗");
  expect(app.texts()).toContain("1.6k tok");
  expect(app.texts()).toContain("新增输入");
  expect(app.texts()).toContain("缓存读取");
  expect(app.texts()).toContain("缓存命中 17%");
  expect(app.texts()).toContain("输出");
  expect(app.texts()).toContain("操作步数");
  expect(app.texts()).toContain("耗时");
  expect(app.texts()).toContain("1 次调用");
  expect(app.texts()).toContain("操作轨迹");
  // Hotkey renders keycaps directly without redundant "快捷键 cmd+t" copy
  expect(app.texts()).toContain("⌘");
  expect(app.texts()).toContain("T");
  expect(app.texts()).not.toContain("快捷键 cmd+t");
  expect(app.texts()).not.toContain("快捷键 · Safari");
  // Click and type render cleanly without redundant action-kind prefix on right
  expect(app.texts()).toContain("点击地址栏");
  expect(app.texts()).toContain("Halo");
  expect(app.texts()).toContain("↵");
  expect(app.texts()).toContain("Safari");
  expect(app.texts()).not.toContain("点击 · Safari");
  expect(app.texts()).not.toContain("输入 · Safari");
  expect(app.texts()).not.toContain('输入 "Halo"');
  expect(app.texts().some((t) => t.includes("480") && t.includes("64"))).toBe(false);

  // Verify trajectory list cumulative total & local-model detail exclude local model tokens
  await app.press("返回");
  await app.waitFor("轨迹", { timeout: 3000 });
  await app.press("轨迹");
  await app.waitFor("本地 Ollama 整理备忘", { timeout: 3000 });
  expect(app.texts()).toContain("2 条 · 累计 1.6k tok");
  expect(app.texts()).not.toContain("10k tok");
  expect(app.texts()).not.toContain("11.5k tok");
  await app.press("本地 Ollama 整理备忘");
  await app.waitFor("用本地模型整理备忘", { timeout: 3000 });
  expect(app.texts()).not.toContain("Token 消耗");
  expect(app.texts()).not.toContain("qwen3:8b");
});




test("shows only latest 3 trajectories on Home and opens dedicated Trajectories page with filters & detail", async () => {
  const now = Date.now();
  const seeded: AgentSession[] = [
    {
      id: "traj_1",
      title: "最新任务一：打开 Safari",
      prompt: "打开 Safari 查天气",
      mode: "control",
      createdAt: now - 5000,
      updatedAt: now - 1000,
      stepCount: 1,
      lastOutcome: "已打开 Safari",
      recordedSteps: [
        {
          id: "s1",
          kind: "open",
          label: "打开 Safari",
          tool: "open_app",
          args: { app: "Safari" },
          app: "Safari",
          timestamp: now - 1000,
        },
      ],
    },
    {
      id: "traj_2",
      title: "最新任务二：实时语音聊天",
      prompt: "聊聊今天的安排",
      mode: "realtime",
      createdAt: now - 10000,
      updatedAt: now - 2000,
      stepCount: 0,
      lastOutcome: "已整理今日安排",
      recordedSteps: [],
    },
    {
      id: "traj_3",
      title: "最新任务三：查询汇率",
      prompt: "查一下美元汇率",
      mode: "control",
      createdAt: now - 15000,
      updatedAt: now - 3000,
      stepCount: 0,
      lastOutcome: "当前汇率约 7.2",
      recordedSteps: [],
    },
    {
      id: "traj_4",
      title: "较早任务四：整理微信文件",
      prompt: "打开微信下载目录并整理",
      mode: "control",
      createdAt: now - 20000,
      updatedAt: now - 4000,
      stepCount: 1,
      lastOutcome: "已整理 5 个文件",
      recordedSteps: [
        {
          id: "s4",
          kind: "click",
          label: "点击文件列表",
          tool: "mouse_click",
          args: { button: "left" },
          app: "WeChat",
          timestamp: now - 4000,
        },
      ],
    },
    {
      id: "traj_5",
      title: "较早任务五：备份笔记",
      prompt: "备份 Obsidian 笔记",
      mode: "control",
      createdAt: now - 25000,
      updatedAt: now - 5000,
      stepCount: 0,
      lastOutcome: "备份完成",
      recordedSteps: [],
    },
  ];

  // Unit-check multi-keyword search and keyword chips (4 fixed category tabs removed)
  expect(filterTrajectorySessions(seeded, "").length).toBe(5);
  expect(filterTrajectorySessions(seeded, "WeChat").map((s) => s.id)).toEqual(["traj_4"]);
  expect(filterTrajectorySessions(seeded, "Safari 天气").map((s) => s.id)).toEqual(["traj_1"]);
  expect(filterTrajectorySessions(seeded, "", "wechat").map((s) => s.id)).toEqual(["traj_4"]);
  expect(extractTopTrajectoryKeywords(seeded).map((k) => k.label)).toEqual(["Safari", "WeChat"]);

  const app = await open("./App.tsx", {
    locale: "zh-CN",
    storage: { "halo.agents.v1": JSON.stringify(seeded) },
  });
  await app.waitFor("最新任务一：打开 Safari", { timeout: 3000 });

  // Home prioritizes 快捷指令 first, then shows ONLY reusable desktop workflows (stepCount > 0) under "常用流程"
  expect(app.texts()).toContain("快捷指令");
  expect(app.texts()).toContain("最近轨迹");
  expect(app.texts()).toContain("最新任务一：打开 Safari");
  expect(app.texts()).toContain("较早任务四：整理微信文件");
  expect(app.texts()).not.toContain("最新任务二：实时语音聊天");
  expect(app.texts()).not.toContain("最新任务三：查询汇率");
  expect(app.texts()).not.toContain("较早任务五：备份笔记");
  expect(app.texts()).toContain("查看更多");
  expect(app.texts()).not.toContain("查看全部 5 条任务轨迹");
  expect(app.texts()).toContain("轨迹");

  // Open dedicated Trajectories page via top-right "查看更多"
  await app.press("查看更多");
  await app.waitFor("清空全部", { timeout: 3000 });
  expect(app.texts()).toContain("任务轨迹");
  // The 4 fixed category filter tabs ("全部" / "桌面流程" / "深度执行" / "实时协作") are removed
  expect(app.texts()).not.toContain("全部");
  expect(app.texts()).not.toContain("桌面流程");
  expect(app.texts()).not.toContain("对话");
  expect(app.texts()).toContain("Safari");
  expect(app.texts()).toContain("WeChat");
  expect(app.texts()).not.toContain("快捷指令");

  // Filter via top keyword chip ("WeChat")
  await app.press("WeChat");
  await app.waitFor("较早任务四：整理微信文件", { timeout: 3000 });
  expect(app.texts()).toContain("较早任务四：整理微信文件");
  expect(app.texts()).not.toContain("最新任务一：打开 Safari");
  expect(app.texts()).not.toContain("最新任务二：实时语音聊天");

  // Toggle chip off to restore all items
  await app.press("WeChat");
  await app.waitFor("最新任务一：打开 Safari", { timeout: 3000 });

  // Open detail directly inside dedicated page and return back to trajectory list
  await app.press("较早任务四：整理微信文件");
  await app.waitFor("返回轨迹列表", { timeout: 3000 });
  expect(app.texts()).toContain("任务详情");
  expect(app.texts()).toContain("打开微信下载目录并整理");
  expect(app.texts()).toContain("点击文件列表");
  expect(app.texts()).toContain("一键复用");

  await app.press("返回轨迹列表");
  await app.waitFor("清空全部", { timeout: 3000 });
  expect(app.texts()).toContain("较早任务四：整理微信文件");

  // Return to Home via page header back button
  await app.press("返回");
  await app.waitFor("快捷指令", { timeout: 3000 });
  expect(app.texts()).toContain("最新任务一：打开 Safari");
  expect(app.texts()).toContain("较早任务四：整理微信文件");

  // Also open dedicated page from footer "轨迹" button and test two-step clear all
  await app.press("轨迹");
  await app.waitFor("清空全部", { timeout: 3000 });
  await app.press("清空全部");
  await app.waitFor("确认清空", { timeout: 3000 });
  await app.press("确认清空");
  await app.waitFor("暂无任务轨迹", { timeout: 3000 });
  expect(app.texts()).toContain("暂无任务轨迹");
});
