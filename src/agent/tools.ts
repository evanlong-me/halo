import type { ToolSpec } from "../llm/client";
import type { AgentMode } from "../llm/providers";
import { getActiveMcpToolSpecs } from "./mcp";

export const ALL_TOOLS: ToolSpec[] = [
  {
    name: "update_plan",
    description:
      "Create or update a concise step-by-step plan (3-8 steps) for multi-step or long tasks so you never forget sub-requirements and the user sees live progress. Skip for trivial 1-2 step requests. (Planning tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        steps: {
          type: "array",
          description: "Full ordered list of plan steps (replaces previous plan)",
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "Short imperative step title (4-18 chars)" },
              status: {
                type: "string",
                enum: ["pending", "in_progress", "done", "skipped"],
                description: "Current status of this step",
              },
            },
            required: ["title", "status"],
          },
        },
      },
      required: ["steps"],
    },
  },
  {
    name: "web_search",
    description:
      "Search the public web for up-to-date information, news, documentation, weather, prices, or answers. Returns titles, URLs, and snippets. (Research/thinking tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Search query in Chinese or English" },
        max_results: { type: "number", description: "Max results to return (1-10, default 6)" },
      },
      required: ["query"],
    },
  },
  {
    name: "web_fetch",
    description:
      "Fetch and read the main text/Markdown content of a public http(s) webpage or JSON/text endpoint (uses Jina Reader Markdown extraction by default). (Research/thinking tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string", description: "Full http:// or https:// URL to read" },
        max_chars: { type: "number", description: "Max characters to return (default 8000)" },
      },
      required: ["url"],
    },
  },
  {
    name: "load_skill",
    description:
      "Load the full SKILL.md instructions (or a specific reference/script file inside that skill folder) for an installed `.agents` / Halo skill before executing a domain-specific workflow. (Knowledge tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string", description: "Skill name or id from the Installed Agent Skills catalog" },
        relative_file: {
          type: "string",
          description: "Optional relative file inside the skill folder (e.g. 'references/guide.md')",
        },
      },
      required: ["name"],
    },
  },
  {
    name: "memory_save",
    description:
      "Save a durable personal fact, preference, ongoing project, habit, or emotional milestone into Halo's local long-term memory so you remember it across future conversations. (Memory tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        content: { type: "string", description: "Concise, self-contained statement to remember" },
        category: {
          type: "string",
          enum: ["profile", "preference", "project", "fact", "event", "lesson"],
          description: "Memory category",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "Optional short keyword tags",
        },
        importance: {
          type: "number",
          description: "Importance from 1 (minor) to 5 (core life/preference fact, default 4)",
        },
      },
      required: ["content"],
    },
  },
  {
    name: "memory_search",
    description:
      "Search Halo's local long-term memory store for facts, user preferences, past projects, or personal details. (Memory tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords or question to recall from memory" },
        category: {
          type: "string",
          enum: ["profile", "preference", "project", "fact", "event", "lesson"],
        },
        limit: { type: "number", description: "Max memories to return (default 6)" },
      },
      required: ["query"],
    },
  },
  {
    name: "memory_forget",
    description:
      "Remove one or more outdated or unwanted memories from Halo's local long-term memory store when the user asks you to forget something or corrects an old fact.",
    parameters: {
      type: "object",
      properties: {
        query_or_id: {
          type: "string",
          description: "Memory id or keywords describing the memory to forget",
        },
      },
      required: ["query_or_id"],
    },
  },
  {
    name: "memory_update_profile",
    description:
      "Update the user's core resident profile (preferred name/nickname, role, communication preferences, current focus, or boundaries) stored in `~/.halo/memory/PROFILE.md`.",
    parameters: {
      type: "object",
      properties: {
        preferred_name: { type: "string", description: "How the user wants Halo to address them" },
        role: { type: "string", description: "User's profession, role, or main craft" },
        preferences: { type: "string", description: "Communication style or tool preferences" },
        current_focus: { type: "string", description: "Main project or life focus right now" },
        boundaries: { type: "string", description: "Things the user dislikes or wants avoided" },
      },
    },
  },
  {
    name: "kb_search",
    description:
      "Search Halo's local Markdown Personal Knowledge Base (`~/.halo/knowledge/` + any mounted read-only Obsidian/note vaults) for saved research, project docs, guides, or reference notes. (Knowledge tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keywords or topic to search in the personal knowledge base" },
        limit: { type: "number", description: "Max matching notes to return (default 6)" },
      },
      required: ["query"],
    },
  },
  {
    name: "kb_read",
    description:
      "Read the full Markdown content of a specific note from Halo's local Personal Knowledge Base or a mounted read-only vault by its slug, title, or file path. (Knowledge tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        slug_or_path: {
          type: "string",
          description: "Note slug, title, or file path returned by kb_search",
        },
      },
      required: ["slug_or_path"],
    },
  },
  {
    name: "kb_save",
    description:
      "Create or incrementally merge a compiled Markdown topic note in Halo's local Personal Knowledge Base (`~/.halo/knowledge/notes/`). Automatically updates `_index.md`. (Knowledge tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Concise topic title (reuse existing title to merge incrementally)" },
        content: { type: "string", description: "Structured Markdown content for the knowledge note" },
        summary: { type: "string", description: "Optional 1-sentence summary for the index" },
        tags: {
          type: "array",
          items: { type: "string" },
          description: "Optional topic tags",
        },
        source: { type: "string", description: "Optional source URL or reference" },
        mode: {
          type: "string",
          enum: ["merge", "replace"],
          description: "Whether to merge into an existing note (default 'merge') or replace its body",
        },
      },
      required: ["title", "content"],
    },
  },
  {
    name: "capture_screen",
    description:
      "Capture a fresh screenshot of the user's macOS screen(s). Returns image pixel dimensions and logical screen dimensions for each display (screen 1 is cursor focus).",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Why a fresh screenshot is needed" },
      },
    },
  },
  {
    name: "get_ui_tree",
    description:
      "Read the Accessibility (AXUIElement) hierarchy of the frontmost macOS window PLUS any active system floating overlays (such as the Cmd+Shift+5 `screencaptureui` screen-recording toolbar or Spotlight, which macOS hides from screenshots via NSWindowSharingNone). Returns element roles, titles, values, bounding boxes (x, y, w, h), and exact logical center points (cx, cy). Pass `coordinate_space: 'logical'` when clicking coordinates from this tool.",
    parameters: {
      type: "object",
      properties: {
        max_nodes: { type: "number", description: "Max UI nodes to collect (default 120)" },
        include_system_overlays: {
          type: "boolean",
          description:
            "Also inspect active interactive system overlay panels like screencaptureui (Cmd+Shift+5) and Spotlight (default true)",
        },
        target_app: {
          type: "string",
          description:
            "Optional app name or bundle ID (e.g. 'screencaptureui', 'Spotlight') to inspect its AX windows directly instead of the frontmost app",
        },
      },
    },
  },
  {
    name: "mouse_move",
    description:
      "Move/hover Halo's simulated mouse cursor to coordinates (x, y) without clicking (useful for hover menus, tooltips, or positioning on a window edge/corner).",
    parameters: {
      type: "object",
      properties: {
        x: { type: "number", description: "X coordinate" },
        y: { type: "number", description: "Y coordinate" },
        coordinate_space: {
          type: "string",
          enum: ["normalized", "logical", "image"],
          description:
            "'logical' for exact (cx, cy) from get_ui_tree (preferred for native controls, 0px error), 'normalized' for resolution-independent 0..1000 coordinates (0=left/top, 1000=right/bottom — preferred for visual targets and Gemini/Realtime), or 'image' for raw capture_screen pixels.",
        },
        screen: {
          type: "number",
          description: "1-based display index when using coordinate_space='image' on multi-monitor setups (default 1)",
        },
        label: { type: "string", description: "Short label of what is being hovered" },
      },
      required: ["x", "y"],
    },
  },
  {
    name: "mouse_click",
    description:
      "Click the mouse at coordinates (x, y). Specify coordinate_space='image' (with optional screen=1..N) for screenshot pixel coordinates, or coordinate_space='logical' for get_ui_tree (cx, cy) coordinates.",
    parameters: {
      type: "object",
      properties: {
        x: { type: "number", description: "X coordinate" },
        y: { type: "number", description: "Y coordinate" },
        coordinate_space: {
          type: "string",
          enum: ["normalized", "logical", "image"],
          description:
            "'logical' for exact get_ui_tree (cx, cy) points (0px error), 'normalized' for 0..1000 resolution-independent coordinates (immune to image/video resizing), or 'image' for raw capture_screen pixels.",
        },
        screen: {
          type: "number",
          description: "1-based display index when using coordinate_space='image' (default 1)",
        },
        button: { type: "string", enum: ["left", "right", "middle"], description: "Mouse button (default left)" },
        clicks: { type: "number", description: "1 for single, 2 for double, 3 for triple" },
        modifiers: {
          type: "array",
          items: { type: "string", enum: ["cmd", "shift", "opt", "ctrl"] },
          description: "Optional modifier keys held during click (e.g. ['cmd'] to open link in new tab, ['shift'] for range select)",
        },
        label: { type: "string", description: "Short label of what is being clicked" },
      },
      required: ["x", "y"],
    },
  },
  {
    name: "mouse_drag",
    description: "Drag the mouse from (from_x, from_y) to (to_x, to_y).",
    parameters: {
      type: "object",
      properties: {
        from_x: { type: "number" },
        from_y: { type: "number" },
        to_x: { type: "number" },
        to_y: { type: "number" },
        coordinate_space: {
          type: "string",
          enum: ["normalized", "logical", "image"],
          description:
            "'logical' for get_ui_tree points, 'normalized' for 0..1000 screen coordinates, or 'image' for screenshot pixels",
        },
        screen: {
          type: "number",
          description: "1-based display index when using coordinate_space='image' (default 1)",
        },
        button: { type: "string", enum: ["left", "right"], description: "Mouse button for dragging (default left)" },
        modifiers: {
          type: "array",
          items: { type: "string", enum: ["cmd", "shift", "opt", "ctrl"] },
          description: "Optional modifier keys held during drag (e.g. ['opt'] to duplicate)",
        },
      },
      required: ["from_x", "from_y", "to_x", "to_y"],
    },
  },
  {
    name: "mouse_scroll",
    description: "Scroll at (x, y). Negative dy scrolls down; positive dy scrolls up.",
    parameters: {
      type: "object",
      properties: {
        x: { type: "number" },
        y: { type: "number" },
        dx: { type: "number", description: "Horizontal scroll pixels (default 0)" },
        dy: { type: "number", description: "Vertical scroll pixels (e.g. -240)" },
        coordinate_space: {
          type: "string",
          enum: ["normalized", "logical", "image"],
          description:
            "'logical' for get_ui_tree points, 'normalized' for 0..1000 screen coordinates, or 'image' for screenshot pixels",
        },
        screen: {
          type: "number",
          description: "1-based display index when using coordinate_space='image' (default 1)",
        },
      },
      required: ["x", "y", "dy"],
    },
  },
  {
    name: "keyboard_type",
    description: "Type text into the currently focused field (supports Unicode, Chinese, and multiline text).",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string" },
        press_enter: { type: "boolean", description: "Press Return after typing" },
      },
      required: ["text"],
    },
  },
  {
    name: "keyboard_hotkey",
    description:
      "Press a keyboard shortcut such as ['cmd', 'space'], ['cmd', 'c'], ['cmd', 'shift', '4'], or ['return'].",
    parameters: {
      type: "object",
      properties: {
        keys: {
          type: "array",
          items: { type: "string" },
          description: "Key combination list",
        },
      },
      required: ["keys"],
    },
  },
  {
    name: "run_shell",
    description:
      "Execute a zsh command for file organization, batch file/text processing, system diagnostics (CPU/memory/battery), git, build/test, or CLI workflows. STRICTLY FORBIDDEN for GUI manipulation — NEVER invoke osascript, cliclick, or any script to move/click/drag/resize windows or apps; always perform GUI interactions via mouse_* and keyboard_* tools.",
    parameters: {
      type: "object",
      properties: {
        command: { type: "string" },
        cwd: { type: "string" },
        timeout_ms: {
          type: "number",
          description: "Optional timeout in milliseconds (5000 - 300000, default 30000). Use higher values for media generation or builds.",
        },
      },
      required: ["command"],
    },
  },
  {
    name: "open_app",
    description:
      "Open or activate a macOS application by name (e.g. 'Safari', 'Notes', 'Finder', 'WeChat'). Waits briefly for activation and returns the resulting frontmost app and window title.",
    parameters: {
      type: "object",
      properties: {
        name: { type: "string" },
      },
      required: ["name"],
    },
  },
  {
    name: "open_url",
    description: "Open a URL in the default browser or handler.",
    parameters: {
      type: "object",
      properties: {
        url: { type: "string" },
      },
      required: ["url"],
    },
  },
  {
    name: "clipboard_read",
    description: "Read the current text from the macOS clipboard.",
    parameters: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "clipboard_write",
    description:
      "Write text, an image file (as pasteable image + file), or one/more local files to the macOS clipboard so the user or Cmd+V can paste them directly into any app.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string", description: "Plain text to copy" },
        image_path: {
          type: "string",
          description: "Local image path (PNG/JPG/WebP/etc.) to copy as an image + file",
        },
        file_paths: {
          type: "array",
          items: { type: "string" },
          description: "One or more local file paths (videos, docs, images, etc.) to copy as files",
        },
      },
    },
  },
  {
    name: "board_present",
    description:
      "Show or update Halo's adaptive floating blackboard (Halo Board) with messages, Markdown, code, images, videos, audio, PDFs, any local file (auto-previewed via Quick Look), or custom interactive HTML. Automatically resizes to fit content.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short board header title" },
        subtitle: { type: "string", description: "Optional subtitle/context line" },
        layout: {
          type: "string",
          enum: ["auto", "compact", "stage", "bento", "split", "compare", "freeform"],
          description: "Layout mode (default 'auto')",
        },
        mode: {
          type: "string",
          enum: ["replace", "append", "update"],
          description: "Whether to replace current board items (default 'replace'), append new items, or update existing items by id",
        },
        items: {
          type: "array",
          description: "Items to place on the blackboard",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Optional stable item id (e.g. 'img-1') for later annotation or update" },
              kind: {
                type: "string",
                enum: ["message", "image", "video", "audio", "file", "markdown", "code", "html"],
              },
              title: { type: "string" },
              text: { type: "string", description: "Message, Markdown, or code text" },
              html: { type: "string", description: "Self-contained interactive HTML/CSS/SVG snippet when kind='html'" },
              path: { type: "string", description: "Local file path to image, video, audio, PDF, code, or any file" },
              language: { type: "string" },
              span: { type: "number", enum: [1, 2], description: "Column span in bento layout (1 or 2)" },
            },
          },
        },
      },
      required: ["items"],
    },
  },
  {
    name: "board_annotate",
    description:
      "Draw animated hand-drawn annotations (circle, arrow, underline, highlight, box, note, spotlight) on an item or normalized region (0..1) inside Halo Board, optionally flying Halo's virtual cursor in and speaking aloud simultaneously.",
    parameters: {
      type: "object",
      properties: {
        target_item_id: {
          type: "string",
          description: "Target item id from Halo Board (defaults to first item)",
        },
        kind: {
          type: "string",
          enum: ["circle", "arrow", "underline", "highlight", "box", "note", "spotlight"],
          description: "Annotation style (default 'circle')",
        },
        region: {
          type: "object",
          description: "Optional normalized 0..1 sub-region inside the target item",
          properties: {
            x: { type: "number", description: "Center X (0..1)" },
            y: { type: "number", description: "Center Y (0..1)" },
            w: { type: "number", description: "Width (0..1, optional)" },
            h: { type: "number", description: "Height (0..1, optional)" },
          },
          required: ["x", "y"],
        },
        to_item_id: { type: "string", description: "Destination item id when kind='arrow'" },
        label: { type: "string", description: "Short label beside the annotation" },
        step: { type: "number", description: "Optional step number badge (1, 2, 3...)" },
        color: { type: "string", description: "Optional CSS color (e.g. '#f59e0b', '#38bdf8')" },
        replace: { type: "boolean", description: "Replace previous annotations (default false)" },
        spotlight: { type: "boolean", description: "Dim other cards to spotlight the target" },
        spoken_text: {
          type: "string",
          description: "Optional concise spoken explanation to broadcast simultaneously",
        },
      },
    },
  },
  {
    name: "board_control",
    description: "Control Halo Board window state: show, hide, clear, change layout, resize, toggle pin, remove an item, or clear annotations.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["show", "hide", "clear", "set_layout", "resize", "toggle_pin", "remove_item", "clear_annotations"],
        },
        layout: {
          type: "string",
          enum: ["auto", "compact", "stage", "bento", "split", "compare", "freeform"],
        },
        width: { type: "number" },
        height: { type: "number" },
        item_id: { type: "string" },
        pinned: { type: "boolean" },
      },
      required: ["action"],
    },
  },
  {
    name: "annotate_screen",
    description:
      "Fly Halo's virtual cursor over and draw a smooth animated hand-drawn circle around a UI element on screen (non-blocking, click-through) to visually guide or show the user where something is without clicking it. Pass `spoken_text` to speak aloud SIMULTANEOUSLY while the circle is drawn.",
    parameters: {
      type: "object",
      properties: {
        x: { type: "number", description: "Center X coordinate" },
        y: { type: "number", description: "Center Y coordinate" },
        width: { type: "number", description: "Target element width (optional, default ~76)" },
        height: { type: "number", description: "Target element height (optional, default ~42)" },
        coordinate_space: {
          type: "string",
          enum: ["normalized", "logical", "image"],
          description:
            "'logical' for get_ui_tree points, 'normalized' for 0..1000 coordinates (immune to resizing), or 'image' for screenshot pixels",
        },
        screen: {
          type: "number",
          description: "1-based display index when using coordinate_space='image' (default 1)",
        },
        label: { type: "string", description: "Short caption shown beside the hand-drawn circle" },
        spoken_text: {
          type: "string",
          description:
            "Optional concise spoken reply to broadcast aloud simultaneously as the circle appears (recommended for instant circle + voice feedback)",
        },
      },
      required: ["x", "y", "label"],
    },
  },
  {
    name: "wait",
    description:
      "Wait briefly (50 - 1500ms). AVOID calling this tool unless a genuinely slow page load or transition is still incomplete; Halo executes clicks, drags, and typing synchronously with visible motion already.",
    parameters: {
      type: "object",
      properties: {
        ms: { type: "number", description: "Duration in milliseconds (50 - 1500)" },
      },
      required: ["ms"],
    },
  },
];

export const DELEGATE_DESKTOP_TASK_TOOL: ToolSpec = {
  name: "delegate_desktop_task",
  description:
    "Delegate complex or multi-step desktop workflows (form filling, dense tiny icons needing full-resolution inspection, file/terminal ops, skills/MCP, or multi-step Mac tasks) to Halo's specialist Control Model. (When direct mouse/keyboard tools are available, prefer calling them directly for instant single-step clicks, scrolls, typing, or hotkeys.)",
  parameters: {
    type: "object",
    properties: {
      instruction: {
        type: "string",
        description:
          "Clear, complete task instruction for the Control Model (e.g. '点击当前 Safari 页面右上角的登录按钮，等待弹窗出现后汇报状态').",
      },
      max_steps: {
        type: "number",
        description: "Optional max specialist steps (default 12, max 25).",
      },
    },
    required: ["instruction"],
  },
};

/**
 * Focused, low-bloat toolset for Hybrid Realtime Voice mode.
 * Keeping the voice model's tool schema concise (9 high-signal tools instead of 26+ plus all MCP
 * schemas) prevents tool-calling confusion, latency spikes, and missed delegations while the
 * specialist Control Model (`delegate_desktop_task`) retains full desktop + Skills + KB + MCP power.
 */
const REALTIME_HYBRID_TOOL_NAMES = new Set([
  "open_app",
  "open_url",
  "web_search",
  "web_fetch",
  "annotate_screen",
  "clipboard_read",
  "board_present",
  "board_annotate",
  "board_control",
  "memory_save",
  "memory_search",
]);

const REALTIME_DIRECT_ACTION_TOOL_NAMES = new Set([
  "mouse_click",
  "mouse_move",
  "mouse_scroll",
  "keyboard_type",
  "keyboard_hotkey",
]);

export function getToolsForMode(
  mode: AgentMode,
  visionEnabled: boolean,
  hybridRealtimeControl = false,
): ToolSpec[] {
  const mcpTools = getActiveMcpToolSpecs();
  if (mode === "realtime") {
    if (hybridRealtimeControl) {
      const fastDirect = ALL_TOOLS.filter(
        (t) =>
          REALTIME_HYBRID_TOOL_NAMES.has(t.name) ||
          (visionEnabled && REALTIME_DIRECT_ACTION_TOOL_NAMES.has(t.name)),
      );
      return [DELEGATE_DESKTOP_TASK_TOOL, ...fastDirect];
    }
    const base = ALL_TOOLS.filter((t) => t.name !== "wait");
    return [...base, ...mcpTools];
  }
  const core = !visionEnabled
    ? ALL_TOOLS.filter((t) => t.name !== "capture_screen")
    : ALL_TOOLS;
  return [...core, ...mcpTools];
}
