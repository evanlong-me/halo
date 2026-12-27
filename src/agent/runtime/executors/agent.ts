import { Window } from "nsh/desktop";
import { isVoiceInteractionMode, settings } from "../../../llm/providers";
import { Native } from "../../../native";
import { clearCursorActivity, CURSOR_PRIORITY, dispatchCursorCommand, retainSpatialCursorDwell, setCursorActivity, setCursorCircleHoldActive } from "../../cursor/status";
import { circleVirtualCursorAt, clearVirtualCursorAll, clearVirtualCursorCircleOnly, hideVirtualCursor, parseSketchStrokesDetailedArg, refreshVirtualCursorCircleHold, resolveScreenAnnotationStyle, resolveTargetCoords, scaleScreenPointToGlobal, setCursorStatus } from "../../cursor/coords";
import { realtimeLiveActive, realtimeLiveStatus } from "../../live/state";
import { isLocalSpeechBusy, waitForLocalSpeechIdle } from "../../live/audio-telemetry";
import { readKnowledgeNote, saveKnowledgeNote, searchKnowledge } from "../../memory/knowledge";
import { forgetMemory, saveMemory, searchMemories, updateMemoryProfile, type MemoryCategory } from "../../memory";
import { loadSkillByName } from "../../tools/skills";
import { executeMcpTool, isMcpToolName } from "../../tools/mcp";
import { webFetch, webSearch } from "../../tools/web";
import { logEvent, queryLogs, type LogLevel, type LogModule } from "../../system/logger";
import { outcomeSpeaking, speakTextIfReady, waitForStandaloneSpeechIdle } from "../../voice";
import { playSfx } from "../../voice/sfx";
import { assessToolRisk, requestActionConfirmation } from "../action-guard";
import { buildPlanProgressLabel, cursorHintForTool, normalizePlanSteps, recordGuiTraceAsync, resolveEffectiveActionSpeed, type GuiActionTraceMeta } from "../prompt-builder";
import { unlockExecutionToolGroups } from "../tool-policy";
import { agentStatusText, controlInputGuard, HUMAN_TAKEOVER_GUARDED_TOOLS, HUMAN_TAKEOVER_THRESHOLD_PX, liveTaskPlan, runtimeState, sleepAbortable, type ToolExecOutcome } from "../state";

export async function executeAgentTool(
  name: string,
  args: Record<string, unknown>,
  signalRef?: AbortSignal,
  opts?: { skipCursorHint?: boolean },
): Promise<ToolExecOutcome | null> {
  const s = settings();
  switch (name) {
    case "enable_toolset": {
      const unlocked = unlockExecutionToolGroups(args.groups);
      return {
        ok: unlocked.length > 0,
        summary: unlocked.length > 0 ? `已展开工具组: ${unlocked.join(", ")}` : "未指定有效工具组",
        content: JSON.stringify({
          ok: unlocked.length > 0,
          unlockedGroups: unlocked,
          hint: "Requested tools are now enabled and available on your very next step.",
        }),
      };
    }

    case "update_plan": {
      const steps = normalizePlanSteps(args.steps);
      if (steps.length === 0) {
        return {
          ok: false,
          summary: "计划步骤为空",
          content: JSON.stringify({ error: "steps array must contain at least 1 step with title and status" }),
        };
      }
      liveTaskPlan.set(steps);
      const doneCount = steps.filter((st) => st.status === "done" || st.status === "skipped").length;
      const activeStep = steps.find((st) => st.status === "in_progress");
      const progressText = activeStep
        ? `规划 (${doneCount}/${steps.length}) · ${activeStep.title}`
        : `规划完成 (${doneCount}/${steps.length})`;
      setCursorStatus(buildPlanProgressLabel(progressText));
      return {
        ok: true,
        summary: progressText,
        content: JSON.stringify({ ok: true, stepCount: steps.length, completed: doneCount }),
      };
    }

    case "web_search": {
      const query = String(args.query ?? "").trim();
      const maxResults = typeof args.max_results === "number" ? args.max_results : 6;
      const res = await webSearch(query, maxResults, signalRef);
      const summary = res.ok
        ? `搜索网页 "${query.slice(0, 22)}${query.length > 22 ? "…" : ""}" (${res.results.length} 条)`
        : `搜索失败: ${res.error || query}`;
      return {
        ok: res.ok,
        summary,
        content: JSON.stringify(res),
      };
    }

    case "web_fetch": {
      const url = String(args.url ?? "").trim();
      const maxChars = typeof args.max_chars === "number" ? args.max_chars : 8000;
      const res = await webFetch(url, maxChars, signalRef);
      const summary = res.ok
        ? `读取网页 ${res.title ? res.title.slice(0, 24) : url.slice(0, 28)}`
        : `读取网页失败: ${res.error || url.slice(0, 28)}`;
      return {
        ok: res.ok,
        summary,
        content: JSON.stringify(res),
      };
    }

    case "load_skill": {
      if (!settings().skillsEnabled) {
        return {
          ok: false,
          summary: "技能功能已关闭",
          content: JSON.stringify({
            ok: false,
            disabled: true,
            error: "Skills are disabled in Agent Settings.",
          }),
        };
      }
      const skillName = String(args.name ?? "").trim();
      const relativeFile =
        typeof args.relative_file === "string" ? args.relative_file.trim() : undefined;
      const res = await loadSkillByName(skillName, relativeFile);
      return {
        ok: res.ok,
        summary: res.ok
          ? `加载技能 ${res.skillName || skillName}`
          : `加载技能失败: ${skillName}`,
        content: JSON.stringify(res),
      };
    }

    case "memory_save": {
      if (!settings().memoryEnabled) {
        return {
          ok: false,
          summary: "记忆功能已关闭",
          content: JSON.stringify({
            ok: false,
            disabled: true,
            error: "Memory is disabled in Agent Settings.",
          }),
        };
      }
      const content = String(args.content ?? "").trim();
      const category = (typeof args.category === "string" ? args.category : "fact") as MemoryCategory;
      const tags = Array.isArray(args.tags) ? args.tags.map(String) : [];
      const importance = typeof args.importance === "number" ? args.importance : 4;
      const res = await saveMemory({
        content,
        category,
        tags,
        importance,
        source: "explicit",
      });
      return {
        ok: true,
        summary: `${res.action === "updated" ? "更新记忆" : "记住"}: ${content.slice(0, 22)}${content.length > 22 ? "…" : ""}`,
        content: JSON.stringify({ ok: true, action: res.action, id: res.item.id }),
      };
    }

    case "memory_search": {
      if (!settings().memoryEnabled) {
        return {
          ok: false,
          summary: "记忆功能已关闭",
          content: JSON.stringify({
            ok: false,
            disabled: true,
            count: 0,
            memories: [],
            error: "Memory is disabled in Agent Settings.",
          }),
        };
      }
      const query = String(args.query ?? "").trim();
      const category = typeof args.category === "string" ? (args.category as MemoryCategory) : undefined;
      const limit = typeof args.limit === "number" ? args.limit : 6;
      const hits = searchMemories(query, { category, limit });
      return {
        ok: true,
        summary: `检索记忆 (${hits.length} 条)`,
        content: JSON.stringify({
          ok: true,
          count: hits.length,
          memories: hits.map((m) => ({
            id: m.id,
            category: m.category,
            content: m.content,
            tags: m.tags,
            importance: m.importance,
            updatedAt: new Date(m.updatedAt).toISOString().slice(0, 10),
          })),
        }),
      };
    }

    case "memory_forget": {
      if (!settings().memoryEnabled) {
        return {
          ok: false,
          summary: "记忆功能已关闭",
          content: JSON.stringify({
            ok: false,
            disabled: true,
            error: "Memory is disabled in Agent Settings.",
          }),
        };
      }
      const target = String(args.query_or_id ?? "").trim();
      const res = await forgetMemory(target);
      return {
        ok: true,
        summary: res.removedCount > 0 ? `遗忘 ${res.removedCount} 条记忆` : "未找到匹配记忆",
        content: JSON.stringify({ ok: true, ...res }),
      };
    }

    case "memory_update_profile": {
      if (!settings().memoryEnabled) {
        return {
          ok: false,
          summary: "记忆功能已关闭",
          content: JSON.stringify({
            ok: false,
            disabled: true,
            error: "Memory is disabled in Agent Settings.",
          }),
        };
      }
      const patch: Record<string, string> = {};
      if (typeof args.preferred_name === "string" && args.preferred_name.trim()) {
        patch.preferredName = args.preferred_name.trim();
      }
      if (typeof args.role === "string" && args.role.trim()) {
        patch.role = args.role.trim();
      }
      if (typeof args.preferences === "string" && args.preferences.trim()) {
        patch.preferences = args.preferences.trim();
      }
      if (typeof args.current_focus === "string" && args.current_focus.trim()) {
        patch.currentFocus = args.current_focus.trim();
      }
      if (typeof args.boundaries === "string" && args.boundaries.trim()) {
        patch.boundaries = args.boundaries.trim();
      }
      const updated = await updateMemoryProfile(patch);
      return {
        ok: true,
        summary: patch.preferredName ? `记住称呼「${patch.preferredName}」` : "更新个人画像",
        content: JSON.stringify({ ok: true, profile: updated }),
      };
    }

    case "kb_search": {
      if (!settings().knowledgeEnabled) {
        return {
          ok: false,
          summary: "知识库已关闭",
          content: JSON.stringify({
            ok: false,
            disabled: true,
            count: 0,
            notes: [],
            error: "Personal Knowledge Base is disabled in Agent Settings.",
          }),
        };
      }
      const query = String(args.query ?? "").trim();
      const limit = typeof args.limit === "number" ? args.limit : 6;
      const hits = searchKnowledge(query, { limit });
      return {
        ok: true,
        summary: `检索知识库 (${hits.length} 篇)`,
        content: JSON.stringify({
          ok: true,
          count: hits.length,
          notes: hits.map((n) => ({
            slug: n.slug,
            title: n.title,
            summary: n.summary,
            tags: n.tags,
            origin: n.origin,
            filePath: n.filePath,
            updatedAt: new Date(n.updatedAt).toISOString().slice(0, 10),
          })),
        }),
      };
    }

    case "kb_read": {
      if (!settings().knowledgeEnabled) {
        return {
          ok: false,
          summary: "知识库已关闭",
          content: JSON.stringify({
            ok: false,
            disabled: true,
            content: "",
            error: "Personal Knowledge Base is disabled in Agent Settings.",
          }),
        };
      }
      const slugOrPath = String(args.slug_or_path ?? "").trim();
      const res = await readKnowledgeNote(slugOrPath);
      return {
        ok: res.ok,
        summary: res.ok
          ? `读取笔记「${res.meta?.title || slugOrPath}」`
          : `未找到笔记: ${slugOrPath.slice(0, 24)}`,
        content: JSON.stringify(res),
      };
    }

    case "kb_save": {
      if (!settings().knowledgeEnabled) {
        return {
          ok: false,
          summary: "知识库已关闭",
          content: JSON.stringify({
            ok: false,
            disabled: true,
            error: "Personal Knowledge Base is disabled in Agent Settings.",
          }),
        };
      }
      const title = String(args.title ?? "").trim();
      const content = String(args.content ?? "").trim();
      const summary = typeof args.summary === "string" ? args.summary.trim() : undefined;
      const tags = Array.isArray(args.tags) ? args.tags.map(String) : [];
      const source = typeof args.source === "string" ? args.source.trim() : undefined;
      const mode = args.mode === "replace" ? "replace" : "merge";
      const res = await saveKnowledgeNote({ title, content, summary, tags, source, mode });
      return {
        ok: true,
        summary: `${res.action === "merged" ? "更新" : "存入"}知识库「${res.meta.title.slice(0, 18)}」`,
        content: JSON.stringify({ ok: true, action: res.action, slug: res.meta.slug, path: res.meta.filePath }),
      };
    }

    case "logs_query": {
      const validModules = new Set<LogModule>([
        "session",
        "asr",
        "tts",
        "llm",
        "tool",
        "screen",
        "gui",
        "system",
      ]);
      const rawModules = Array.isArray(args.modules)
        ? args.modules.map(String).filter((m): m is LogModule => validModules.has(m as LogModule))
        : undefined;
      const rawLevel = typeof args.min_level === "string" ? args.min_level.trim() : undefined;
      const minLevel: LogLevel | undefined =
        rawLevel === "debug" || rawLevel === "info" || rawLevel === "warn" || rawLevel === "error"
          ? rawLevel
          : undefined;
      const res = await queryLogs({
        sessionId: typeof args.session_id === "string" ? args.session_id : undefined,
        runId: typeof args.run_id === "string" ? args.run_id : undefined,
        sinceMinutes: typeof args.since_minutes === "number" ? args.since_minutes : undefined,
        modules: rawModules,
        minLevel,
        keyword: typeof args.keyword === "string" ? args.keyword : undefined,
        limit: typeof args.limit === "number" ? Math.min(100, Math.max(1, Math.round(args.limit))) : 40,
        view: args.view === "entries" ? "entries" : "summary",
      });
      // Keep tool output within a crisp ~6KB context budget
      let serialized = JSON.stringify(res);
      if (serialized.length > 6000 && res.entries.length > 8) {
        const compact = {
          ...res,
          truncated: true,
          entries: res.entries.slice(-Math.max(8, Math.floor(res.entries.length / 2))),
        };
        serialized = JSON.stringify(compact);
        if (serialized.length > 6000) {
          serialized = JSON.stringify({
            ...compact,
            entries: compact.entries.slice(-8).map((e) => ({
              ts: e.ts,
              level: e.level,
              module: e.module,
              event: e.event,
              ok: e.ok,
              durationMs: e.durationMs,
              msg: e.msg,
              ...(e.error ? { error: e.error.message } : {}),
            })),
          });
        }
      }
      return {
        ok: true,
        summary: `查到 ${res.matchedCount} 条日志（报错 ${res.errorCount}）`,
        content: serialized,
      };
    }

    default:
      return null;
  }
}
