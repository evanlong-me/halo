import "../helpers/test-utils";
import { expect, open, test } from "nsh/test";
import { type AgentSession } from "../../src/agent/memory/sessions";
import { extractTopTrajectoryKeywords, filterTrajectorySessions } from "../../src/ui/trajectories";

test("handles 10,000+ trajectories with fast indexed keyword filtering and virtualized rendering", async () => {
  const now = Date.now();
  const apps = ["Safari", "WeChat", "Terminal", "Finder", "Notes"];
  const bigList: AgentSession[] = Array.from({ length: 10_000 }, (_, i) => {
    const appName = apps[i % apps.length]!;
    const isDesktop = i % 3 !== 0;
    return {
      id: `bulk_${i}`,
      title: `批量轨迹 #${i} - ${appName}`,
      prompt: `在 ${appName} 中执行任务 ${i}`,
      mode: i % 5 === 0 ? "realtime" : "control",
      createdAt: now - i * 1000,
      updatedAt: now - i * 1000,
      stepCount: isDesktop ? 1 : 0,
      lastOutcome: i === 9876 ? "特殊命中目标：季度财报汇总" : `已完成任务 ${i}`,
      recordedSteps: isDesktop
        ? [
            {
              id: `st_${i}`,
              kind: "click",
              label: `点击 ${appName} 按钮`,
              tool: "mouse_click",
              args: { button: "left" },
              app: appName,
              timestamp: now - i * 1000,
            },
          ]
        : [],
    };
  });

  // Cold index + top keywords + multi-keyword filter on 10,000 sessions
  const topKws = extractTopTrajectoryKeywords(bigList);
  expect(topKws.length).toBeGreaterThan(0);
  expect(topKws.some((k) => k.label === "Safari")).toBe(true);

  const t0 = Date.now();
  const exactMatch = filterTrajectorySessions(bigList, "季度财报汇总 9876");
  const wechatHits = filterTrajectorySessions(bigList, "", "wechat");
  const elapsedMs = Date.now() - t0;

  expect(exactMatch.map((s) => s.id)).toEqual(["bulk_9876"]);
  expect(wechatHits.length).toBeGreaterThan(1000);
  expect(elapsedMs).toBeLessThan(250);

  // Verify end-to-end 10,000-item load + Home 3-item reusable workflow cap + virtualized <List> rendering
  const app = await open("./App.tsx", {
    locale: "zh-CN",
    storage: { "halo.agents.v1": JSON.stringify(bigList) },
  });
  await app.waitFor("批量轨迹 #1 - WeChat", { timeout: 5000 });
  // Home displays ONLY top 3 reusable desktop workflows (skipping 0-step #0 and #3)
  expect(app.texts()).toContain("最近轨迹");
  expect(app.texts()).not.toContain("批量轨迹 #0 - Safari");
  expect(app.texts()).toContain("批量轨迹 #1 - WeChat");
  expect(app.texts()).toContain("批量轨迹 #2 - Terminal");
  expect(app.texts()).toContain("批量轨迹 #4 - Notes");
  expect(app.texts()).not.toContain("批量轨迹 #3 - Finder");
  expect(app.texts()).toContain("查看更多");

  await app.press("查看更多");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("共 10000 条")), {
    timeout: 5000,
  });
  expect(app.texts()).toContain("批量轨迹 #0 - Safari");
  // Item #9876 is far below the viewport, so native <List> virtualization should NOT materialize it
  expect(app.texts()).not.toContain("批量轨迹 #9876 - WeChat");

  // Type multi-keyword query into top search bar and confirm instant match out of 10,000 rows
  await app.type("输入关键词筛选（支持空格分隔多个词）…", "季度财报汇总 9876");
  await app.waitFor("批量轨迹 #9876 - WeChat", { timeout: 3000 });
  expect(app.texts()).toContain("批量轨迹 #9876 - WeChat");
  expect(app.texts()).toContain("显示 1 / 10000 条");
});
