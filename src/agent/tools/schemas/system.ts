import type { ToolSpec } from "../../../llm/protocol";

export const SYSTEM_TOOLS: ToolSpec[] = [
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
        wait_for_speech: {
          type: "boolean",
          description:
            "Optional: wait for current spoken narration to finish before switching apps.",
        },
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
    name: "annotate_screen",
    description:
      "Draw animated hand-drawn shapes OR write progressive character-by-character notes directly on the user's screen (transparent, click-through overlay, never instantaneous). The real macOS cursor traces every stroke and writes every line visibly in real time. Supports: `circle`, `box`, `underline`, `arrow` (pointing to `(x,y)` or connecting `(x,y)` -> `(to_x,to_y)`), `line`, `highlight`, `bracket`, `check` (✓), `cross` (✗), `star` (★), `freehand` (`points`), `text` (progressive on-screen writing), and `clear` (erase all drawings/notes). Set `keep_existing: true` to layer multiple strokes & written notes together on screen.",
    parameters: {
      type: "object",
      properties: {
        style: {
          type: "string",
          enum: [
            "auto",
            "circle",
            "box",
            "underline",
            "arrow",
            "line",
            "highlight",
            "bracket",
            "check",
            "cross",
            "star",
            "freehand",
            "text",
            "clear",
          ],
          description:
            "Drawing/writing style (default 'auto'). Use 'text' to progressively write words/points directly on screen; 'circle'/'box'/'underline'/'highlight'/'arrow'/'line'/'bracket'/'check'/'cross'/'star'/'freehand' to draw shapes stroke-by-stroke; 'clear' to wipe the screen.",
        },
        x: { type: "number", description: "Anchor/center X coordinate (or arrow/line start X)" },
        y: { type: "number", description: "Anchor/center Y coordinate (or arrow/line start Y)" },
        to_x: { type: "number", description: "Optional end X for 'arrow', 'line', or 'highlight'" },
        to_y: { type: "number", description: "Optional end Y for 'arrow', 'line', or 'highlight'" },
        points: {
          type: "array",
          description: "Ordered vertices for `style: 'freehand'` in the chosen coordinate_space",
          items: {
            type: "object",
            properties: {
              x: { type: "number" },
              y: { type: "number" },
            },
            required: ["x", "y"],
          },
        },
        width: { type: "number", description: "Optional shape width or text note max width" },
        height: { type: "number", description: "Optional shape height" },
        text: {
          type: "string",
          description:
            "Text to write progressively character-by-character directly on screen in frosted glass cards (for `style: 'text'`, or as a companion written note beside a drawn shape). Long text automatically splits across multiple non-overlapping glass cards.",
        },
        label: { type: "string", description: "Optional short caption pill beside a drawn shape" },
        color: {
          type: "string",
          enum: ["coral", "amber", "emerald", "sky", "rose", "violet", "ink"],
          description: "Ink color preset (default 'coral'; use 'amber' for highlight, 'emerald' for check, 'rose' for cross/errors).",
        },
        keep_existing: {
          type: "boolean",
          description: "Keep previous on-screen strokes & written notes so you can layer multi-part sketches or bullet points (default false).",
        },
        font_size: {
          type: "number",
          description: "Optional text font size in pt (13..34, default 18) when writing on screen.",
        },
        hold_seconds: {
          type: "number",
          description: "How long the drawing/note stays visible before gently fading (text notes automatically scale with reading length up to 45s and pause while hovered; max 60s).",
        },
        coordinate_space: {
          type: "string",
          enum: ["normalized", "logical", "image"],
          description:
            "Coordinate space: 'normalized' (0..1000, default & preferred), 'image' (frame pixels), or 'logical' (macOS points).",
        },
        screen: {
          type: "number",
          description: "1-based display index when using 'normalized' or 'image' (default 1)",
        },
        spoken_text: {
          type: "string",
          description:
            "Optional brief spoken line played naturally right after finishing this stroke or written note.",
        },
        wait_for_speech: {
          type: "boolean",
          description:
            "Optional: wait for prior spoken narration to finish before drawing or clearing.",
        },
      },
      required: ["coordinate_space"],
    },
  },
  {
    name: "logs_query",
    description:
      "Read-only diagnostic query over Halo's local structured JSONL logs (`~/.halo/logs/halo-YYYY-MM-DD.jsonl`, already redacted). Use this autonomously whenever the user asks why a recent action/session failed, clicked wrong, stalled, or errored, or to inspect latency/tool/ASR/GUI-verification telemetry for a specific history record. (Diagnostic tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description:
            "History record / session ID (e.g. 'agent_...'), or 'current' for the active session, or 'latest' for the most recent saved session.",
        },
        run_id: {
          type: "string",
          description: "Optional specific run ID (e.g. 'run_...') to narrow down a replay or single execution.",
        },
        since_minutes: {
          type: "number",
          description: "Lookback window in minutes (default 60; up to 20160 = 14 days; auto-expands to 14 days when session_id or run_id is given).",
        },
        modules: {
          type: "array",
          items: {
            type: "string",
            enum: ["session", "asr", "tts", "llm", "tool", "screen", "gui", "system"],
          },
          description: "Optional subset of modules to filter.",
        },
        min_level: {
          type: "string",
          enum: ["debug", "info", "warn", "error"],
          description: "Minimum log level (default 'info').",
        },
        keyword: {
          type: "string",
          description: "Optional case-insensitive substring filter across event, message, error, and data.",
        },
        limit: {
          type: "number",
          description: "Max entries to return (1-100, default 40).",
        },
        view: {
          type: "string",
          enum: ["summary", "entries"],
          description: "Default 'summary' returns compact aggregated counts + recent errors + concise entries; 'entries' includes fuller error stacks.",
        },
      },
    },
  },
  {
    name: "wait",
    description:
      "Wait briefly (50 - 6000ms) only when a genuinely slow webpage, popup, reply, or animation is still loading. Halo continuously watches the live screen stream and returns early as soon as visual updates finish settling, automatically delivering the fresh live frame.",
    parameters: {
      type: "object",
      properties: {
        ms: { type: "number", description: "Maximum wait duration in milliseconds (50 - 6000)" },
        until_settled: {
          type: "boolean",
          description:
            "When true (default for waits >= 350ms with vision), watches Halo's live screen stream and returns early once screen updates finish settling.",
        },
      },
      required: ["ms"],
    },
  },
  {
    name: "wait_for_speech",
    description:
      "Wait until Halo's currently speaking or queued voice narration finishes playing (aborting immediately if the user interrupts). Useful when you want a spoken beat or closing remark to finish cleanly before the next action.",
    parameters: {
      type: "object",
      properties: {
        max_ms: {
          type: "number",
          description: "Optional max wait in milliseconds (500 - 25000, default 15000).",
        },
      },
    },
  },
  {
    name: "end_voice_session",
    description:
      "Gracefully end the active live voice session (equivalent to triggering the live-session end shortcut) AFTER finishing your farewell sentence. Call this whenever you understand from the user's natural speech that they are saying goodbye, wrapping up, or have nothing else for now. Speak a brief warm farewell in the same turn; Halo will finish speaking it before hanging up.",
    parameters: {
      type: "object",
      properties: {
        reason: {
          type: "string",
          description: "Optional brief semantic reason (e.g. 'user_farewell', 'nothing_else_needed').",
        },
      },
    },
  },
  {
    name: "enable_toolset",
    description:
      "Unlock additional specialized tool groups on demand when needed for the current task (web research, shell/clipboard, canvas drawing/sweep, memory/knowledge/skills, diagnostics, or MCP integrations).",
    parameters: {
      type: "object",
      properties: {
        groups: {
          type: "array",
          items: {
            type: "string",
            enum: ["web", "shell", "drawing", "memory", "diagnostics", "mcp", "all"],
          },
          description: "One or more tool groups to enable for the rest of this task.",
        },
      },
      required: ["groups"],
    },
  },
];
