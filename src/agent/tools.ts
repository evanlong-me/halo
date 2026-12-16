import type { ToolSpec } from "../llm/client";
import type { AgentMode } from "../llm/providers";

export const ALL_TOOLS: ToolSpec[] = [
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
      "Capture a fresh screenshot of the user's macOS screen. Returns image dimensions and logical screen dimensions.",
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
      "Read the Accessibility (AXUIElement) hierarchy of the frontmost macOS app, including element roles, titles, values, and logical bounding boxes (x, y, w, h).",
    parameters: {
      type: "object",
      properties: {
        max_nodes: { type: "number", description: "Max UI nodes to collect (default 100)" },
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
        label: { type: "string", description: "Short label of what is being hovered" },
      },
      required: ["x", "y"],
    },
  },
  {
    name: "mouse_click",
    description:
      "Click the mouse at coordinates (x, y). If using coordinates from the latest screenshot, they are automatically scaled to macOS logical points.",
    parameters: {
      type: "object",
      properties: {
        x: { type: "number", description: "X coordinate" },
        y: { type: "number", description: "Y coordinate" },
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
      },
      required: ["x", "y", "dy"],
    },
  },
  {
    name: "keyboard_type",
    description: "Type text into the currently focused field (supports Unicode and Chinese).",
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
      "Execute a read-only or pure CLI zsh command (e.g. system/CPU/battery stats, file listing, git). STRICTLY FORBIDDEN for any GUI manipulation — NEVER invoke osascript, cliclick, or any script to move/click/drag/draw/resize/zoom windows or apps; always perform GUI interactions via mouse_* and keyboard_* tools.",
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
    description: "Open or activate a macOS application by name (e.g. 'Safari', 'Notes', 'Finder').",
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
        x: { type: "number", description: "Center X coordinate (logical or screenshot pixel)" },
        y: { type: "number", description: "Center Y coordinate (logical or screenshot pixel)" },
        width: { type: "number", description: "Target element width (optional, default ~76)" },
        height: { type: "number", description: "Target element height (optional, default ~42)" },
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
    description: "Wait for a short duration in milliseconds (100 - 5000ms).",
    parameters: {
      type: "object",
      properties: {
        ms: { type: "number" },
      },
      required: ["ms"],
    },
  },
];

export function getToolsForMode(mode: AgentMode, visionEnabled: boolean): ToolSpec[] {
  if (mode === "realtime") {
    // Realtime mode has the full Agent toolset (web search/fetch, shell/clipboard, UI tree,
    // on-demand crisp capture_screen, plus all mouse/keyboard/open/circle tools).
    return ALL_TOOLS.filter((t) => t.name !== "wait");
  }
  if (!visionEnabled) {
    return ALL_TOOLS.filter((t) => t.name !== "capture_screen");
  }
  return ALL_TOOLS;
}
