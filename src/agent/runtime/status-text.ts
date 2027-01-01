import { L } from "../../i18n";
import { isVoiceInteractionMode, settings, type MouseSpeed } from "../../llm/providers";
import { realtimeLiveActive } from "../live/state";
import { isMcpToolName } from "../tools/mcp";
import { Native } from "../../native";
import { buildEffectiveSystemPrompt, buildSplitSystemPrompt, type PlanStepStatus, type TaskPlanStep } from "../memory/context";
import { buildWorkingMemoryEchoSection } from "../memory/flow";
import { buildKnowledgePromptSection } from "../memory/knowledge";
import { buildMemoryPromptSection } from "../memory/index";
import { activeAgent, buildTrajectoryHintForPrompt } from "../memory/sessions";
import { buildSkillsPromptSection } from "../tools/skills";
import { logEvent } from "../system/logger";
import { liveTaskPlan, runtimeState } from "./state";
import { formatTurnContextAnchor, getAppAwareMemoryHintForApp } from "./conversation-store";


const PLAN_AWAITING_USER_RE =
  /(?:[?？]\s*$|请先登录|需要你(?:先)?(?:扫码|登录|输入|确认|选择|授权)|请确认|请你选择|要继续吗|要不要|请问|告诉我|需要密码|验证码|请扫码|\b(?:please\s+(?:log\s*in|sign\s*in|confirm|choose|verify)|let\s+me\s+know|which\s+one|would\s+you\s+like)\b)/i;

/**
 * Prevents multi-step long tasks from stopping prematurely mid-plan when the model emits a
 * narrative status update with zero tool calls while planned steps remain unfinished.
 * Respects genuine user questions / login / confirmation prompts cleanly.
 */
export function shouldAutoContinueUnfinishedPlan(
  plan: TaskPlanStep[],
  replyText: string,
  autoContinueCount: number,
): { shouldContinue: boolean; remainingTitles: string[] } {
  if (autoContinueCount >= 3 || plan.length === 0) {
    return { shouldContinue: false, remainingTitles: [] };
  }
  const remaining = plan.filter((s) => s.status === "pending" || s.status === "in_progress");
  if (remaining.length === 0) {
    return { shouldContinue: false, remainingTitles: [] };
  }
  const trimmed = replyText.trim();
  if (trimmed && PLAN_AWAITING_USER_RE.test(trimmed)) {
    return { shouldContinue: false, remainingTitles: [] };
  }
  return {
    shouldContinue: true,
    remainingTitles: remaining.map((s) => s.title),
  };
}

/**
 * Builds concise, human-friendly spoken and on-screen alerts for unexpected task/session
 * disconnects or failures (e.g. network drop, usage limit, auth failure, audio stream drop).
 */
export function buildAbnormalDisconnectNotice(errOrMsg: unknown): {
  spoken: string;
  visual: string;
} {
  const raw =
    errOrMsg instanceof Error
      ? errOrMsg.message
      : typeof errOrMsg === "string"
        ? errOrMsg
        : String(errOrMsg ?? "");
  const low = raw.toLowerCase();

  if (
    low.includes("usage limit") ||
    low.includes("spending cap") ||
    low.includes("rate-limit") ||
    low.includes("rate limit") ||
    low.includes("quota") ||
    low.includes("429") ||
    low.includes("额度")
  ) {
    return {
      spoken: L(
        "当前模型额度或限流已到上限，任务先停在这儿，换个模型或稍后再继续。",
        "The model quota or rate limit was reached. Pausing here—switch models or retry later.",
      ),
      visual: L(
        "模型额度已达上限，任务已暂停（可切换模型或稍后继续）",
        "Model quota reached. Task paused (switch models or retry later).",
      ),
    };
  }
  if (
    low.includes("tls") ||
    low.includes("network") ||
    low.includes("timeout") ||
    low.includes("timed out") ||
    low.includes("failed to fetch") ||
    low.includes("socket") ||
    low.includes("dns") ||
    low.includes("econn") ||
    low.includes("代理") ||
    low.includes("网络") ||
    low.includes("超时")
  ) {
    return {
      spoken: L(
        "网络突然断开了，任务先停在这儿，检查网络或代理设置后随时让我继续。",
        "The network disconnected. Pausing here—check your connection or proxy settings and resume anytime.",
      ),
      visual: L(
        "网络连接异常断开，任务已暂停（可在设置 → 系统 → 网络与代理中排查）",
        "Network disconnected. Task paused (check Settings → System → Network & Proxy).",
      ),
    };
  }
  if (
    low.includes("401") ||
    low.includes("403") ||
    low.includes("unauthorized") ||
    low.includes("api key") ||
    low.includes("apikey") ||
    low.includes("invalid_api_key") ||
    low.includes("登录") ||
    low.includes("密钥")
  ) {
    return {
      spoken: L(
        "模型授权或密钥校验没通过，任务先停在这儿，去设置里确认一下就行。",
        "Model authorization or API key check failed. Pausing here—please verify it in Settings.",
      ),
      visual: L(
        "模型授权或密钥异常，任务已暂停（请前往 Agent 设置检查）",
        "Model auth or API key error. Task paused (check Agent Settings).",
      ),
    };
  }
  if (low.includes("语音流") || low.includes("语音启动") || low.includes("audio")) {
    return {
      spoken: L(
        "本地语音流异常断开了，我先帮你暂停，重新连上就能继续。",
        "The local audio stream disconnected. Pausing for now—reconnect to continue.",
      ),
      visual: L(
        "本地语音流异常断开，请重新开启对话",
        "Local audio stream disconnected. Please restart the session.",
      ),
    };
  }
  const shortDetail = raw.replace(/\s+/g, " ").trim().slice(0, 60);
  return {
    spoken: L(
      "刚才连接或模型出了点异常，任务先停在这儿，稍后可以让我继续。",
      "Hit a connection or model error. Pausing here—try resuming in a moment.",
    ),
    visual: shortDetail
      ? L(`异常断开：${shortDetail}`, `Disconnected: ${shortDetail}`)
      : L("遇到异常已暂停，请稍后重试", "Paused due to an error. Please retry."),
  };
}


export function friendlyToolStatus(name: string): string {
  switch (name) {
    case "capture_screen":
      return L("查看屏幕…", "Viewing screen…");
    case "mouse_click":
      return L("点击目标…", "Clicking…");
    case "mouse_move":
      return L("移动光标…", "Moving pointer…");
    case "mouse_drag":
      return L("拖拽中…", "Dragging…");
    case "mouse_sketch":
      return L("画板勾勒…", "Sketching…");
    case "mouse_scroll":
      return L("滚动页面…", "Scrolling…");
    case "screen_sweep_sample":
      return L("连贯扫图…", "Scanning screen…");
    case "keyboard_type":
      return L("输入文字…", "Typing…");
    case "keyboard_hotkey":
      return L("按下快捷键…", "Pressing shortcut…");
    case "open_app":
    case "open_url":
    case "open_path":
      return L("打开中…", "Opening…");
    case "web_search":
    case "web_fetch":
      return L("联网查找…", "Searching web…");
    case "annotate_screen":
      return L("屏幕标注…", "Annotating…");
    case "clipboard_read":
    case "clipboard_write":
      return L("处理剪贴板…", "Clipboard…");
    case "update_plan":
      return L("更新计划…", "Updating plan…");
    case "enable_toolset":
      return L("展开工具…", "Loading tools…");
    case "load_skill":
      return L("加载技能…", "Loading skill…");
    case "logs_query":
      return L("查询诊断日志…", "Checking logs…");
    case "wait":
      return L("稍候…", "Waiting…");
    case "wait_for_speech":
      return L("等播报说完…", "Finishing speech…");
    case "end_voice_session":
      return L("结束对话…", "Ending session…");
    case "run_shell":
      return L("处理中…", "Running…");
    default:
      if (name.startsWith("memory_")) return L("整理记忆…", "Updating memory…");
      if (name.startsWith("kb_")) return L("查阅知识库…", "Reading knowledge…");
      if (name.startsWith("mcp__")) return L("调用扩展工具…", "Calling MCP tool…");
      return L("执行操作…", "Working…");
  }
}

export function buildPlanProgressLabel(fallback: string): string {
  const plan = liveTaskPlan();
  if (plan.length === 0) return fallback;
  const activeIdx = plan.findIndex((s) => s.status === "in_progress");
  if (activeIdx >= 0) {
    const title = plan[activeIdx].title.slice(0, 14);
    return `${activeIdx + 1}/${plan.length} ${title}…`;
  }
  const doneCount = plan.filter((s) => s.status === "done" || s.status === "skipped").length;
  if (doneCount < plan.length) {
    const next = plan[doneCount];
    return `${doneCount + 1}/${plan.length} ${next.title.slice(0, 14)}…`;
  }
  return fallback;
}

const CLIFFHANGER_INTRO_RE =
  /[，,、\s]*(?:整体布局|具体布局|具体内容|主要内容|主要情况|详细内容|详细信息|详细情况|详情|具体|结果|重点|情况|信息)?(?:如下|如下所示|以下|如下几点|如下内容)[：:]?\s*$/;

/**
 * Extracts a crisp, short spoken summary for TTS (~1-2 sentences, <= 95 chars) when a response
 * contains structured Markdown or multiple sections, so TTS never drags on for minutes and never
 * cuts off on a cliffhanger like "如下：" or a numbered list dot like "1.".
 */
export function extractSpokenSummary(raw: string): string {
  // Strip fenced code blocks and normalize Markdown syntax line-by-line
  const withoutCode = raw.replace(/```[\s\S]*?```/g, "\n");
  const lines = withoutCode
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) =>
      line
        .replace(/^\s*#{1,6}\s+/, "")
        .replace(/^\s*[-*•>]\s+/, "")
        .replace(/^\s*\d+[.)、]\s+/, "")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/__([^_]+)__/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\s*#{1,6}\s+\d+[.)、]\s*/g, "。")
        .replace(/\s*#{1,6}\s+/g, "。")
        .replace(/\s+-\s+/g, "；")
        .replace(/[ \t]+/g, " ")
        .trim(),
    )
    .filter(Boolean);

  if (lines.length === 0) return "";

  const joined = lines
    .map((line, idx) => {
      let cleanLine = line;
      if (idx < lines.length - 1 && CLIFFHANGER_INTRO_RE.test(cleanLine)) {
        const stripped = cleanLine.replace(CLIFFHANGER_INTRO_RE, "").trim();
        cleanLine = stripped ? (/[。！？!?]$/.test(stripped) ? stripped : `${stripped}。`) : "";
      }
      if (!cleanLine) return "";
      if (idx === lines.length - 1) return cleanLine;
      return /[。！？!?：:，,；;]$/.test(cleanLine) ? cleanLine : `${cleanLine}。`;
    })
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

  if (!joined) return "";
  if (joined.length <= 95) {
    return joined.replace(CLIFFHANGER_INTRO_RE, "。").replace(/。{2,}/g, "。");
  }

  // Split ONLY on true sentence boundaries — never on numbered dots ("1."), versions ("v0.1.12"), or filenames ("app.ts")
  const rawSentences = joined
    .split(/(?<=[。！？!?])\s*|(?<![\dA-Za-z])\.(?=\s|$)\s*/g)
    .map((s) => s.trim())
    .filter(Boolean);

  const MAX_SPOKEN_CHARS = 92;
  let acc = "";
  let truncated = false;

  for (let i = 0; i < rawSentences.length; i++) {
    let seg = rawSentences[i];
    // If a sentence ends with a cliffhanger colon like "整体布局如下：", strip the cliffhanger lead-in
    // so we don't awkwardly stop right after "如下："!
    if (CLIFFHANGER_INTRO_RE.test(seg)) {
      const stripped = seg.replace(CLIFFHANGER_INTRO_RE, "").trim();
      if (stripped.length >= 10) {
        seg = /[。！？!?]$/.test(stripped) ? stripped : `${stripped}。`;
      } else {
        continue;
      }
    }
    if (!acc) {
      acc = seg;
      if (acc.length >= 42) {
        truncated = i < rawSentences.length - 1;
        break;
      }
    } else if (acc.length + seg.length <= MAX_SPOKEN_CHARS) {
      acc += seg;
    } else {
      truncated = true;
      break;
    }
  }

  if (!acc) {
    acc = joined.slice(0, MAX_SPOKEN_CHARS);
    truncated = true;
  }

  if (acc.length > MAX_SPOKEN_CHARS) {
    const sub = acc.slice(0, MAX_SPOKEN_CHARS);
    const lastPause = Math.max(
      sub.lastIndexOf("。"),
      sub.lastIndexOf("！"),
      sub.lastIndexOf("？"),
      sub.lastIndexOf("，"),
      sub.lastIndexOf("；"),
    );
    acc = lastPause >= 24 ? sub.slice(0, lastPause).replace(/[，；：:]+$/, "") : sub;
    truncated = true;
  }

  acc = acc
    .replace(CLIFFHANGER_INTRO_RE, "")
    .replace(/[，、；：:\s]+$/, "")
    .trim();
  if (!acc) return "";
  if (!/[。！？!?]$/.test(acc)) {
    acc += "。";
  }
  if (truncated && acc.length <= 76) {
    acc += "细节可以看卡片。";
  }
  return acc;
}

export const CONCISE_FINAL_REPLY_RULE =
  "CONCISE REPLY: Keep final answers crisp and natural (usually 1-3 short sentences with the direct conclusion). Skip bloated headings or bullet essays unless the user asks for a detailed breakdown.";

export const SPOKEN_OUTPUT_NOTE =
  "Output plain natural spoken prose matching the user's language, without markdown, emojis, or bracket tags.";

export const PURE_MOUSE_KEYBOARD_RULE =
  "AUTONOMY: Operate macOS directly via real mouse/keyboard tools (`mouse_*`, `screen_sweep_sample`, `keyboard_*`, `open_app`, `open_url`) and use `run_shell` only for files, code, or CLI tasks (never GUI scripts). Complete normal requests end-to-end without unnecessary confirmations.";

export const LONG_TASK_DISCIPLINE_RULE = [
  "EXECUTION & VISION:",
  "- You receive a continuous, complete, unobstructed live video stream of the user's screen(s). Rely directly on your own vision to read text, inspect UI states, judge whether actions succeeded, and decide the next step.",
  "- Use `coordinate_space: 'normalized'` (0..1000, where 0=left/top and 1000=right/bottom) for mouse/annotation coordinates (or `'image'` / `'logical'` when appropriate). For multi-monitor setups, pass `screen` (1-based display index).",
  "- Use `screen_sweep_sample` when you want to scrub a timeline/slider (`mode: 'scrub'`), scroll-scan a long page (`mode: 'scroll'`), or probe multiple spots (`mode: 'probe'`) in one gesture.",
  "- Track 3+ step tasks with `update_plan` (skip for simple 1-2 step tasks). If a slow webpage, popup, or reply is still loading, call `wait` (auto-returns early as soon as the live screen stream settles with the fresh frame) instead of polling repeatedly.",
].join("\n");

export const AGENT_RESEARCH_TOOLS_RULE =
  "Use available web, memory, knowledge-base, skill, and MCP tools directly whenever relevant.";

export const SCREEN_DRAW_WRITE_RULE =
  "DIRECT ON-SCREEN DRAWING & WRITING (`annotate_screen`): You can draw hand-drawn shapes (`circle`, `box`, `underline`, `arrow`, `line`, `highlight`, `bracket`, `check`, `cross`, `star`, `freehand`) and progressively write notes (`style: 'text'` or `text` param) directly on the user's screen—every stroke and character appears visibly with live cursor motion (never pops in). For multi-point explanations, reveal concise sequential paragraphs/cards one by one instead of dumping one giant wall of text at once. Set `keep_existing: true` to layer multiple marks or bullet notes together, and `style: 'clear'` to erase when done.";

export const CANVAS_SKETCHING_RULE = [
  "ALWAYS-ON EYE-HAND-MOUTH CO-SCHEDULING & 4D BRUSHWORK (全时看屏、脑手随时调度、重笔轻笔意识):",
  "- Across ALL desktop tasks (not only drawing), your eyes stay continuously live while your hands move—prefer crisp, reactive micro-beats (1-3 focused actions/strokes per beat) rather than blind giant batches, so your brain, voice, and hands can continuously react to the live screen and mid-task user guidance.",
  "- Whenever drawing, painting, or sketching inside a real canvas/whiteboard/painting app (PaintMoo, Excalidraw, Freeform, Kleki, Figma, Photoshop, Sketchbook, etc.), ALWAYS use `mouse_sketch` with 4-14 ordered curved waypoints per stroke (never choppy straight-line `mouse_drag` sticks).",
  "- Use conscious **light / medium / heavy** brushwork (`weight` per stroke and optional per-point `pressure` 0.1..1.0): lay light exploratory guides (`weight: 'light'`), flow confident contours (`weight: 'medium'`), anchor key structural bends/skeletons (`weight: 'heavy'`), and let voice flow right alongside the brush (keep `wait_for_speech` false on `mouse_sketch`).",
].join("\n");

export const EXECUTION_MODE_RULE = [
  "EXECUTION MODE (双速极速执行模式 — 视觉直达，无语音播报等待):",
  "- Act directly and decisively with tool calls; zero pre-action chatter or filler prose.",
  "- You watch a live full-resolution screen stream (`normalized` 0..1000). Batch deterministic adjacent actions in the SAME turn whenever safe (e.g. click + type, hotkey chains, or circling/underlining 2-3 highlights with `annotate_screen` + `keep_existing: true`) to minimize cloud round-trips.",
  "- FULL VISUAL & 4D CAPABILITIES ALWAYS ACTIVE: Use `annotate_screen` (`circle`, `box`, `underline`, `arrow`, `line`, `highlight`, `check`, `text`, `keep_existing: true`) to circle, underline, point out, or write concise visual notes directly on screen whenever explaining, answering a screen question, or highlighting targets; use `mouse_sketch` with 4D `light`/`medium`/`heavy` brushwork (`weight` / `pressure`) whenever sketching or drawing on any canvas/whiteboard.",
  "- If you need web search, shell/clipboard, memory/knowledge, diagnostics, or MCP tools not currently listed, call `enable_toolset` once to unlock them.",
  "- Finish with 1 crisp, clear summary sentence (displayed in Halo's panel & on-screen note).",
].join("\n");

/**
 * Resolves the native action speed for pointer/keyboard tools:
 * - Execution Mode (`!isVoiceInteractionMode()`): `"instant"` (0ms warp + fast transient paste)
 * - Voice Mode (`isVoiceInteractionMode()`): user's smooth 120Hz glide speed (`settings().mouseSpeed`)
 */
