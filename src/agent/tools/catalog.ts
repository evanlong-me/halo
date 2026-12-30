import type { ToolSpec } from "../../llm/protocol";
import { isVoiceInteractionMode, settings } from "../../llm/providers";
import { getActiveMcpToolSpecs } from "./mcp";
import { AGENT_TOOLS, DESKTOP_TOOLS, SYSTEM_TOOLS } from "./schemas";

export const ALL_TOOLS: ToolSpec[] = [...AGENT_TOOLS, ...DESKTOP_TOOLS, ...SYSTEM_TOOLS];

export type ExecutionToolsetGroup =
  | "web"
  | "shell"
  | "drawing"
  | "memory"
  | "diagnostics"
  | "mcp";

const EXECUTION_CORE_TOOL_NAMES = new Set([
  "capture_screen",
  "mouse_click",
  "mouse_move",
  "mouse_drag",
  "mouse_sketch",
  "mouse_scroll",
  "screen_sweep_sample",
  "keyboard_type",
  "keyboard_hotkey",
  "open_app",
  "open_url",
  "open_path",
  "annotate_screen",
  "wait",
  "update_plan",
  "enable_toolset",
  "end_voice_session",
]);

const EXECUTION_TOOL_GROUP_MAP: Record<Exclude<ExecutionToolsetGroup, "mcp">, ReadonlySet<string>> = {
  web: new Set(["web_search", "web_fetch"]),
  shell: new Set(["run_shell", "clipboard_read", "clipboard_write"]),
  drawing: new Set(["mouse_sketch", "screen_sweep_sample"]),
  memory: new Set([
    "memory_save",
    "memory_search",
    "memory_forget",
    "memory_update_profile",
    "kb_search",
    "kb_read",
    "kb_save",
    "load_skill",
  ]),
  diagnostics: new Set(["logs_query"]),
};

const COMPACT_EXECUTION_DESCRIPTIONS: Record<string, string> = {
  mouse_click: "Click at (x, y) using coordinate_space='normalized' (0..1000).",
  mouse_move: "Move/hover cursor to (x, y) using coordinate_space='normalized' (0..1000).",
  mouse_drag: "Drag from (from_x, from_y) to (to_x, to_y) with coordinate_space='normalized'.",
  mouse_scroll: "Scroll at (x, y) with dy (negative=down, positive=up) and coordinate_space='normalized'.",
  keyboard_type: "Type text into the focused field (optionally press_enter=true).",
  keyboard_hotkey: "Press a macOS shortcut array like ['cmd','c'] or ['return'].",
  open_app: "Open or activate a macOS app by name.",
  open_url: "Open an http(s) URL directly in the default browser.",
  open_path: "Open a local file or folder path in macOS.",
  annotate_screen: "Draw/write visibly on screen (circle/box/underline/arrow/line/highlight/bracket/check/cross/star/freehand/text/clear). Use keep_existing=true to layer multiple circles/lines/notes in one turn.",
  mouse_sketch: "Draw organic 4D curved strokes on any canvas/whiteboard app with light/medium/heavy brushwork (`weight` & per-point `pressure`).",
  screen_sweep_sample: "Sweep a video timeline (`scrub`), scroll-scan a page (`scroll`), or probe 2-6 candidate spots (`probe`) into one numbered contact sheet.",
  wait: "Wait briefly (50-6000ms) for page/UI settling; auto-returns early on live stream settle.",
  update_plan: "Update a 3-8 step checklist for complex multi-step tasks.",
  capture_screen: "Capture a fresh full-resolution live screen frame.",
  web_search: "Search the public web for up-to-date info, docs, or links.",
  web_fetch: "Fetch readable Markdown/text from a public http(s) URL.",
  run_shell: "Run a zsh CLI/file/system command (never for GUI automation).",
  enable_toolset: "Unlock extra tool groups on demand: web, shell, drawing, memory, diagnostics, mcp, all.",
  end_voice_session: "End the active live mic session when the user says goodbye.",
};

/**
 * Zero-latency (<0.1ms) prompt-aware selector that pre-enables ONLY the extra tool groups
 * actually relevant to the user's request, cutting Execution Mode Step-1 schema overhead by ~70%.
 */
export function inferExecutionToolGroups(
  prompt: string,
  mcpToolNames: ReadonlyArray<string> = [],
): ExecutionToolsetGroup[] {
  const clean = prompt.trim();
  if (!clean) return [];
  const groups = new Set<ExecutionToolsetGroup>();
  if (
    /(?:搜索|搜一下|查一下|查询|网页|网站|论文|paper|github|仓库|文档|新闻|天气|股价|价格|arxiv|http|www\.|\.com|\.org|资料|调研|对比|百科)/i.test(
      clean,
    )
  ) {
    groups.add("web");
  }
  if (
    /(?:文件|目录|文件夹|桌面|整理|删除|移动|重命名|终端|命令|shell|bash|zsh|git|代码|编译|测试|进程|cpu|内存|电量|磁盘|剪贴板|clipboard|脚本|安装包|下载目录|压缩|解压)/i.test(
      clean,
    )
  ) {
    groups.add("shell");
  }
  if (
    /(?:画画|画一|画个|画张|画幅|素描|草图|涂鸦|白板|画板|freeform|excalidraw|paint|figma|photoshop|sketch|进度条|拖进度|扫描|连滚)/i.test(
      clean,
    )
  ) {
    groups.add("drawing");
  }
  if (
    /(?:记住|记忆|忘掉|忘了|个人资料|偏好|知识库|笔记|obsidian|skill|技能)/i.test(clean)
  ) {
    groups.add("memory");
  }
  if (/(?:反馈|bug|报错|卡顿|日志|log|提交问题|点错了|为什么慢|诊断)/i.test(clean)) {
    groups.add("diagnostics");
  }
  if (/(?:生图|画图|配图|改图|修图|海报|logo|图标|mcp|image_generate|image_edit|context7|exa)/i.test(clean)) {
    groups.add("mcp");
  } else if (mcpToolNames.length > 0) {
    const low = clean.toLowerCase();
    for (const name of mcpToolNames) {
      const serverPrefix = name.replace(/^mcp_/, "").split("__")[0]?.toLowerCase();
      if (serverPrefix && serverPrefix.length >= 3 && low.includes(serverPrefix)) {
        groups.add("mcp");
        break;
      }
    }
  }
  return [...groups];
}

const MEMORY_TOOL_NAMES = new Set([
  "memory_save",
  "memory_search",
  "memory_forget",
  "memory_update_profile",
]);
const KNOWLEDGE_TOOL_NAMES = new Set(["kb_search", "kb_read", "kb_save"]);

function stripWaitForSpeechParam(tool: ToolSpec): ToolSpec {
  const params = tool.parameters;
  if (!params?.properties || !("wait_for_speech" in params.properties)) {
    return tool;
  }
  const { wait_for_speech: _omitted, ...restProps } = params.properties;
  return {
    ...tool,
    parameters: {
      ...params,
      type: "object",
      properties: restProps,
    },
  };
}

function compactToolSpecForExecution(tool: ToolSpec): ToolSpec {
  const stripped = stripWaitForSpeechParam(tool);
  const compactDesc = COMPACT_EXECUTION_DESCRIPTIONS[stripped.name];
  const props = stripped.parameters.properties;
  const compactProps: Record<string, unknown> = {};
  for (const [k, rawVal] of Object.entries(props)) {
    if (rawVal && typeof rawVal === "object" && !Array.isArray(rawVal)) {
      const obj = rawVal as Record<string, unknown>;
      if (typeof obj.description === "string" && obj.description.length > 96) {
        compactProps[k] = { ...obj, description: obj.description.slice(0, 92).trimEnd() };
        continue;
      }
    }
    compactProps[k] = rawVal;
  }
  return {
    ...stripped,
    description: compactDesc ?? (stripped.description.length > 140 ? stripped.description.slice(0, 136).trimEnd() : stripped.description),
    parameters: {
      ...stripped.parameters,
      type: "object",
      properties: compactProps,
    },
  };
}

export function getToolsForMode(
  visionEnabled: boolean,
  opts?: {
    liveScreenShare?: boolean;
    liveVoiceMode?: boolean;
    executionMode?: boolean;
    /** When true in Execution Mode, ships only the lean core desktop toolset + inferred/unlocked groups (~70% fewer schema tokens). */
    slimExecutionTools?: boolean;
    /** Compacts tool descriptions in Execution Mode without dynamically adding/removing tool groups (preserves KV cache). */
    compactDescriptions?: boolean;
    promptHint?: string;
    extraToolGroups?: Iterable<ExecutionToolsetGroup>;
  },
): ToolSpec[] {
  const s = settings();
  const mcpTools = getActiveMcpToolSpecs();
  const includeVoiceSessionTools = Boolean(opts?.liveVoiceMode || opts?.liveScreenShare);
  const executionMode = opts?.executionMode ?? !isVoiceInteractionMode(s);
  const useSlimExecution = Boolean(executionMode && opts?.slimExecutionTools);
  const useCompactDescriptions = Boolean(executionMode && (useSlimExecution || opts?.compactDescriptions));

  const enabledGroups = new Set<ExecutionToolsetGroup>();
  if (useSlimExecution) {
    if (opts?.promptHint) {
      for (const g of inferExecutionToolGroups(opts.promptHint, mcpTools.map((m) => m.name))) {
        enabledGroups.add(g);
      }
    }
    if (opts?.extraToolGroups) {
      for (const g of opts.extraToolGroups) {
        enabledGroups.add(g);
      }
    }
  }

  const isAllowedInSlimExecution = (name: string): boolean => {
    if (EXECUTION_CORE_TOOL_NAMES.has(name)) return true;
    for (const [group, toolNames] of Object.entries(EXECUTION_TOOL_GROUP_MAP)) {
      if (enabledGroups.has(group as Exclude<ExecutionToolsetGroup, "mcp">) && toolNames.has(name)) {
        return true;
      }
    }
    return false;
  };

  const baseTools = ALL_TOOLS.filter((t) => {
    if (!includeVoiceSessionTools && t.name === "end_voice_session") return false;
    if (!useSlimExecution && t.name === "enable_toolset") return false;
    if (executionMode && t.name === "wait_for_speech") return false;
    if (!s.memoryEnabled && MEMORY_TOOL_NAMES.has(t.name)) return false;
    if (!s.knowledgeEnabled && KNOWLEDGE_TOOL_NAMES.has(t.name)) return false;
    if (!s.skillsEnabled && t.name === "load_skill") return false;
    if (useSlimExecution && !isAllowedInSlimExecution(t.name)) return false;
    return true;
  }).map((t) =>
    useCompactDescriptions
      ? compactToolSpecForExecution(t)
      : executionMode
        ? stripWaitForSpeechParam(t)
        : t,
  );

  const selectedMcpTools = !useSlimExecution || enabledGroups.has("mcp") ? mcpTools : [];

  if (!visionEnabled) {
    return [
      ...baseTools.filter((t) => t.name !== "capture_screen" && t.name !== "screen_sweep_sample"),
      ...selectedMcpTools,
    ];
  }
  // In bidirectional real-time screen-share mode, SCStream continuously watches the screen and
  // pushes live frames automatically on user turns, actions, and `wait` — omit `capture_screen`
  // completely so the model never falls back to manual screenshot polling.
  const core = opts?.liveScreenShare
    ? baseTools.filter((t) => t.name !== "capture_screen")
    : baseTools;
  return [...core, ...selectedMcpTools];
}
