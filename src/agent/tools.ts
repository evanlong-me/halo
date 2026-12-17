import type { ToolSpec } from "../llm/client";
import type { AgentMode } from "../llm/providers";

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
      "Fetch and read the main text content of a public http(s) webpage or JSON/text endpoint. (Research/thinking tool only — never recorded as a desktop trajectory step.)",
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
      "Read the Accessibility (AXUIElement) hierarchy of the frontmost macOS window, including element roles, titles, values, bounding boxes (x, y, w, h), and exact logical center points (cx, cy). Pass `coordinate_space: 'logical'` when clicking coordinates from this tool.",
    parameters: {
      type: "object",
      properties: {
        max_nodes: { type: "number", description: "Max UI nodes to collect (default 120)" },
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
        button: { type: "string", enum: ["left", "right"], description: "Mouse button (default left)" },
        clicks: { type: "number", description: "1 for single, 2 for double, 3 for triple" },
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
    description: "Write text to the macOS clipboard.",
    parameters: {
      type: "object",
      properties: {
        text: { type: "string" },
      },
      required: ["text"],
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
    description: "Wait for a short duration in milliseconds (100 - 5000ms) for animations, page loads, or app launches.",
    parameters: {
      type: "object",
      properties: {
        ms: { type: "number" },
      },
      required: ["ms"],
    },
  },
];

export const DELEGATE_DESKTOP_TASK_TOOL: ToolSpec = {
  name: "delegate_desktop_task",
  description:
    "Delegate any visual GUI operation (clicking buttons/links/icons/menus, locating elements visually on screen, filling forms, scrolling/dragging to find targets, or completing multi-step desktop workflows) to Halo's high-precision specialist Control Model. The Control Model uses crisp full-resolution screenshots + Accessibility UI trees to click with pixel accuracy, verify every step, and return a concise completion summary. ALWAYS prefer this tool over guessing raw visual coordinates in mouse_click!",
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

export function getToolsForMode(
  mode: AgentMode,
  visionEnabled: boolean,
  hybridRealtimeControl = false,
): ToolSpec[] {
  if (mode === "realtime") {
    // Realtime mode has fast native tools + optional specialist Control Model delegation for pixel-accurate GUI ops.
    const base = ALL_TOOLS.filter((t) => t.name !== "wait");
    return hybridRealtimeControl ? [DELEGATE_DESKTOP_TASK_TOOL, ...base] : base;
  }
  if (!visionEnabled) {
    return ALL_TOOLS.filter((t) => t.name !== "capture_screen");
  }
  return ALL_TOOLS;
}
