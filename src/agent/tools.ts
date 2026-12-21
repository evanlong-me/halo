import type { ToolSpec } from "../llm/client";
import { getActiveMcpToolSpecs } from "./mcp";
import { settings } from "../llm/providers";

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
      "Grab a fresh full-resolution live video frame of everything currently visible across the user's macOS display(s).",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Why a fresh frame is needed" },
      },
    },
  },
  {
    name: "mouse_move",
    description:
      "Smoothly move/hover the macOS mouse cursor to coordinates (x, y) without clicking. ALWAYS pass `coordinate_space` ('normalized' 0..1000 preferred for visual targets, 'image' for raw frame pixels, or 'logical' for macOS points).",
    parameters: {
      type: "object",
      properties: {
        x: { type: "number", description: "X coordinate" },
        y: { type: "number", description: "Y coordinate" },
        coordinate_space: {
          type: "string",
          enum: ["normalized", "logical", "image"],
          description:
            "REQUIRED: 'normalized' for 0..1000 resolution-independent screen coordinates (0=left/top, 1000=right/bottom — preferred), 'image' for raw frame pixels, or 'logical' for macOS logical points.",
        },
        screen: {
          type: "number",
          description: "1-based display index when using coordinate_space='normalized' or 'image' on multi-monitor setups (default 1)",
        },
        label: { type: "string", description: "Short label of what is being hovered or introduced" },
        wait_for_speech: {
          type: "boolean",
          description:
            "Optional: when true, wait for any prior spoken narration to finish BEFORE gliding the mouse here.",
        },
      },
      required: ["x", "y", "coordinate_space"],
    },
  },
  {
    name: "mouse_click",
    description:
      "Smoothly move the macOS mouse to (x, y) and click. ALWAYS pass `coordinate_space`: use 'normalized' (0..1000, preferred for visual screen targets), 'image' for raw frame pixels, or 'logical' for macOS points.",
    parameters: {
      type: "object",
      properties: {
        x: { type: "number", description: "X coordinate" },
        y: { type: "number", description: "Y coordinate" },
        coordinate_space: {
          type: "string",
          enum: ["normalized", "logical", "image"],
          description:
            "REQUIRED: 'normalized' for 0..1000 resolution-independent coordinates (preferred), 'image' for raw frame pixels, or 'logical' for macOS logical points.",
        },
        screen: {
          type: "number",
          description: "1-based display index when using coordinate_space='normalized' or 'image' (default 1)",
        },
        button: { type: "string", enum: ["left", "right", "middle"], description: "Mouse button (default left)" },
        clicks: { type: "number", description: "1 for single, 2 for double, 3 for triple" },
        modifiers: {
          type: "array",
          items: { type: "string", enum: ["cmd", "shift", "opt", "ctrl"] },
          description: "Optional modifier keys held during click (e.g. ['cmd'] to open link in new tab, ['shift'] for range select)",
        },
        label: { type: "string", description: "Short label of what is being clicked" },
        wait_for_speech: {
          type: "boolean",
          description:
            "Optional: when true, wait for current spoken narration (e.g. closing remarks or intro) to finish BEFORE clicking.",
        },
      },
      required: ["x", "y", "coordinate_space"],
    },
  },
  {
    name: "mouse_drag",
    description:
      "Drag the macOS mouse from (from_x, from_y) to (to_x, to_y). ALWAYS pass `coordinate_space` ('normalized' 0..1000, 'image', or 'logical').",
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
            "REQUIRED: 'normalized' for 0..1000 screen coordinates (preferred), 'image' for frame pixels, or 'logical' for macOS logical points.",
        },
        screen: {
          type: "number",
          description: "1-based display index when using coordinate_space='normalized' or 'image' (default 1)",
        },
        button: { type: "string", enum: ["left", "right"], description: "Mouse button for dragging (default left)" },
        wait_for_speech: {
          type: "boolean",
          description: "Optional: wait for active speech to finish before dragging.",
        },
        modifiers: {
          type: "array",
          items: { type: "string", enum: ["cmd", "shift", "opt", "ctrl"] },
          description: "Optional modifier keys held during drag (e.g. ['opt'] to duplicate)",
        },
      },
      required: ["from_x", "from_y", "to_x", "to_y", "coordinate_space"],
    },
  },
  {
    name: "mouse_scroll",
    description:
      "Scroll at (x, y) using native macOS mouse wheel events. Negative dy scrolls down; positive dy scrolls up. ALWAYS pass `coordinate_space` ('normalized' 0..1000, 'logical', or 'image').",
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
            "REQUIRED: 'normalized' for 0..1000 screen coordinates (preferred), 'image' for frame pixels, or 'logical' for macOS logical points.",
        },
        screen: {
          type: "number",
          description: "1-based display index when using coordinate_space='normalized' or 'image' (default 1)",
        },
      },
      required: ["x", "y", "dy", "coordinate_space"],
    },
  },
  {
    name: "screen_sweep_sample",
    description:
      "Perform ONE smooth continuous native gesture while sampling Halo's 30fps live screen stream into ONE numbered contact-sheet grid image with exact normalized (0..1000) coordinates on every tile:\n- `mode: 'scrub'`: smoothly hover-wake and sweep along a video progress bar / timeline / slider (`from_x, from_y` -> `to_x, to_y`).\n- `mode: 'scroll'`: continuously scroll a long page/list at `(from_x, from_y)`.\n- `mode: 'probe'`: rapidly glide across 2-6 candidate UI spots (`points: [{x, y, action: 'hover'|'click', label}]`) to peek tabs, menus, hover previews, or candidate links in ONE fluid sweep instead of slow 1-spot-per-turn round-trips!",
    parameters: {
      type: "object",
      properties: {
        mode: {
          type: "string",
          enum: ["scrub", "scroll", "probe"],
          description:
            "'scrub' sweeps along (from_x, from_y) -> (to_x, to_y); 'scroll' performs multi-step native macOS mouse wheel scrolling at (from_x, from_y); 'probe' rapidly visits 2-6 candidate `points` (hover or click) in one smooth arc to inspect and compare them at once.",
        },
        from_x: { type: "number", description: "Start X coordinate (scrub start, scroll anchor, or first probe fallback)" },
        from_y: { type: "number", description: "Start Y coordinate (scrub start, scroll anchor, or first probe fallback)" },
        to_x: { type: "number", description: "End X coordinate (required when mode='scrub')" },
        to_y: { type: "number", description: "End Y coordinate (required when mode='scrub')" },
        points: {
          type: "array",
          description: "Required when mode='probe': 2-6 candidate points to inspect sequentially in one fluid sweep.",
          items: {
            type: "object",
            properties: {
              x: { type: "number", description: "Point X coordinate" },
              y: { type: "number", description: "Point Y coordinate" },
              action: {
                type: "string",
                enum: ["hover", "click"],
                description: "Whether to hover (default, e.g. tooltips/menus/player bars) or click (e.g. switch tabs/items to peek) at this point",
              },
              label: { type: "string", description: "Short label shown beside cursor and on the contact-sheet tile" },
            },
            required: ["x", "y"],
          },
        },
        dx: { type: "number", description: "Per-step horizontal scroll delta when mode='scroll' (default 0)" },
        dy: { type: "number", description: "Per-step vertical scroll delta when mode='scroll' (default -420; negative scrolls down)" },
        samples: {
          type: "number",
          description: "Number of frames to sample into the contact sheet (2-9; default 6 for scrub, 5 for scroll)",
        },
        hold_button: {
          type: "boolean",
          description: "For mode='scrub': true (default) drags smoothly holding left mouse button; false glides/hovers across the bar for hover-thumbnail previews.",
        },
        wake_hover: {
          type: "boolean",
          description: "For mode='scrub': true (default when hold_button=true) briefly hovers at the start point to wake auto-hidden video player controls before pressing down.",
        },
        coordinate_space: {
          type: "string",
          enum: ["normalized", "logical", "image"],
          description: "REQUIRED: 'normalized' (0..1000, preferred for visual bars/pages), 'image', or 'logical'.",
        },
        screen: {
          type: "number",
          description: "1-based display index when using coordinate_space='normalized' or 'image' (default 1)",
        },
        label: { type: "string", description: "Short Chinese status label shown beside cursor (e.g. '扫描进度条', '连贯试探', '连滚查找')" },
      },
      required: ["mode", "from_x", "from_y", "coordinate_space"],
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
        wait_for_speech: {
          type: "boolean",
          description:
            "Optional: wait for current spoken narration to finish before pressing this shortcut.",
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
            "Text to write progressively character-by-character directly on screen (for `style: 'text'`, or as a companion written note beside a drawn shape).",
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
          description: "How long the drawing/note stays visible before gently fading (default 6.8s, max 30s).",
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
    name: "feedback_prepare",
    description:
      "Open Halo's standalone floating feedback window pre-filled with a cloud bug/issue draft so the user can directly review, edit, and click '一键提交' right on screen (or explicitly tell Halo to submit on their behalf via `feedback_submit`). NEVER submits silently without explicit user authorization. Use after diagnosing an issue with `logs_query` or when the user asks to report a bug/problem. (Diagnostic tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        session_id: {
          type: "string",
          description: "Optional history/session ID whose redacted logs should be attached (defaults to current or latest session).",
        },
        category: {
          type: "string",
          enum: ["bug", "gui_accuracy", "voice", "model", "performance", "other"],
          description: "Issue category.",
        },
        title: {
          type: "string",
          description: "Concise Chinese or English issue title (<= 80 chars).",
        },
        description: {
          type: "string",
          description: "Clear pre-filled summary of symptom, repro context, and root-cause findings from logs.",
        },
        contact: {
          type: "string",
          description: "Optional user contact info (email/WeChat) if the user provided one.",
        },
        include_logs: {
          type: "boolean",
          description: "Whether to attach redacted session logs (default true).",
        },
      },
      required: ["category", "title", "description"],
    },
  },
  {
    name: "feedback_submit",
    description:
      "Submit the pending floating feedback draft (or prepare and submit one) on the user's behalf. ONLY call this when the user has EXPLICITLY authorized Halo to submit directly (e.g., '帮我直接提交', '你替我发出去', '不用我点了直接提交', '确认提交'). If the user has NOT explicitly asked Halo to submit for them, call `feedback_prepare` instead so the floating feedback window opens for them to review and click '一键提交'. (Diagnostic tool only — never recorded as a desktop trajectory step.)",
    parameters: {
      type: "object",
      properties: {
        user_authorized: {
          type: "boolean",
          description: "Must be true, confirming the user explicitly asked Halo to submit the feedback directly on their behalf.",
        },
        session_id: {
          type: "string",
          description: "Optional session ID if preparing a new draft.",
        },
        category: {
          type: "string",
          enum: ["bug", "gui_accuracy", "voice", "model", "performance", "other"],
          description: "Optional category update (required only if no draft is currently open).",
        },
        title: {
          type: "string",
          description: "Optional updated issue title (<= 80 chars).",
        },
        description: {
          type: "string",
          description: "Optional updated issue description.",
        },
        contact: {
          type: "string",
          description: "Optional contact info.",
        },
        include_logs: {
          type: "boolean",
          description: "Whether to attach redacted session logs (default true).",
        },
      },
      required: ["user_authorized"],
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
];

const MEMORY_TOOL_NAMES = new Set([
  "memory_save",
  "memory_search",
  "memory_forget",
  "memory_update_profile",
]);
const KNOWLEDGE_TOOL_NAMES = new Set(["kb_search", "kb_read", "kb_save"]);

const LOCAL_COMPACT_CORE_TOOLS = new Set([
  "mouse_click",
  "mouse_move",
  "mouse_drag",
  "mouse_scroll",
  "keyboard_type",
  "keyboard_hotkey",
  "open_app",
  "open_url",
  "annotate_screen",
  "clipboard_read",
  "clipboard_write",
  "run_shell",
  "web_search",
  "web_fetch",
  "update_plan",
  "capture_screen",
  "wait",
  "end_voice_session",
]);

const LOCAL_COMPACT_DESC: Record<string, string> = {
  update_plan: "Create/update a 3-8 step plan for multi-step tasks.",
  web_search: "Search the web for current info/news/docs.",
  web_fetch: "Fetch text/Markdown of an http(s) URL.",
  load_skill: "Load SKILL.md instructions for a matched skill.",
  memory_save: "Save a durable user fact or preference to memory.",
  memory_search: "Search saved user memories.",
  memory_forget: "Remove an outdated memory.",
  memory_update_profile: "Update the user's core profile.",
  kb_search: "Search local personal knowledge base notes.",
  kb_read: "Read a knowledge base note by slug/path.",
  kb_save: "Save or merge a note into the knowledge base.",
  capture_screen: "Grab a fresh screen frame if the page changed later.",
  mouse_move: "Hover cursor at (x, y); pass coordinate_space='normalized' (0..1000).",
  mouse_click: "Click at (x, y); pass coordinate_space='normalized' (0..1000).",
  mouse_drag: "Drag from (from_x, from_y) to (to_x, to_y); pass coordinate_space='normalized'.",
  mouse_scroll: "Scroll at (x, y) (negative dy scrolls down); pass coordinate_space='normalized'.",
  screen_sweep_sample: "Continuous scrub/scroll/probe sweep sampling frames.",
  keyboard_type: "Type text into the focused input (supports Chinese & press_enter).",
  keyboard_hotkey: "Press a shortcut like ['cmd','c'] or ['return'].",
  run_shell: "Run a zsh CLI command (never use for GUI clicks).",
  open_app: "Open or activate a macOS app by name.",
  open_url: "Open a URL in the default browser.",
  clipboard_read: "Read current macOS clipboard text.",
  clipboard_write: "Write text or files to the macOS clipboard.",
  annotate_screen: "Draw circle/box/arrow/highlight/text/clear directly on screen; coordinate_space='normalized'.",
  logs_query: "Query Halo local diagnostic logs.",
  feedback_prepare: "Open Halo's floating feedback window with a draft.",
  feedback_submit: "Submit feedback only when user explicitly authorizes.",
  wait: "Wait 50-1500ms only for slow loading.",
  wait_for_speech: "Wait for current TTS speech to finish.",
  end_voice_session: "End the live voice call after speaking a brief farewell.",
};

function compactSchemaForLocal(raw: unknown, depth = 0): unknown {
  if (depth > 4 || !raw || typeof raw !== "object") return raw;
  if (Array.isArray(raw)) return raw.map((item) => compactSchemaForLocal(item, depth + 1));
  const src = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === "description") {
      if (typeof v === "string" && depth <= 2) {
        const short = v.replace(/\s+/g, " ").trim().slice(0, 64);
        if (short) out[k] = short;
      }
      continue;
    }
    out[k] = compactSchemaForLocal(v, depth + 1);
  }
  return out;
}

function compactToolSpecForLocal(t: ToolSpec): ToolSpec {
  const shortDesc =
    LOCAL_COMPACT_DESC[t.name] ??
    (t.description || t.name).replace(/\s+/g, " ").trim().slice(0, 90);
  const compactedParams = compactSchemaForLocal(t.parameters) as ToolSpec["parameters"];
  return {
    name: t.name,
    description: shortDesc,
    parameters: compactedParams,
  };
}

function selectRelevantMcpToolsForLocal(
  mcpTools: ToolSpec[],
  userPromptHint?: string,
  maxMcp = 6,
): ToolSpec[] {
  if (mcpTools.length === 0) return [];
  const query = (userPromptHint ?? "").trim().toLowerCase();
  if (!query) return [];
  const wantsImage = /(生图|画图|配图|改图|修图|海报|图标|logo|生成.*图|image|picture|draw)/i.test(query);
  const wantsDocs = /(文档|api|sdk|库|library|docs|context7)/i.test(query);
  const wantsFiles = /(文件|目录|读取|写入|保存|file|folder|dir|path)/i.test(query);
  const wantsFetch = /(网页|链接|抓取|http|https|url|fetch)/i.test(query);
  const wantsSearch = /(搜|查|最新|新闻|价格|天气|search|exa)/i.test(query);
  const tokens = query
    .split(/[\s,，。！？!?、;；:：/\\()[\]{}"'`]+/)
    .filter((tok) => tok.length >= 2);

  const scored = mcpTools
    .map((t) => {
      const hay = `${t.name} ${t.description || ""}`.toLowerCase();
      let score = 0;
      if (wantsImage && /image|img|relay|paint|photo/.test(hay)) score += 6;
      if (wantsDocs && /doc|library|context7/.test(hay)) score += 5;
      if (wantsFiles && /file|dir|read_text|write_file|list_dir/.test(hay)) score += 3;
      if (wantsFetch && /fetch|url|web/.test(hay)) score += 3;
      if (wantsSearch && /search|exa/.test(hay)) score += 4;
      for (const tok of tokens) {
        if (hay.includes(tok)) score += 2;
      }
      return { tool: t, score };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);

  return scored.slice(0, maxMcp).map((x) => compactToolSpecForLocal(x.tool));
}

export function getToolsForMode(
  visionEnabled: boolean,
  opts?: {
    liveScreenShare?: boolean;
    liveVoiceMode?: boolean;
    compactForLocal?: boolean;
    userPromptHint?: string;
  },
): ToolSpec[] {
  const s = settings();
  const mcpTools = getActiveMcpToolSpecs();
  const includeVoiceSessionTools = Boolean(opts?.liveVoiceMode || opts?.liveScreenShare);
  const baseTools = ALL_TOOLS.filter((t) => {
    if (!includeVoiceSessionTools && t.name === "end_voice_session") return false;
    if (!s.memoryEnabled && MEMORY_TOOL_NAMES.has(t.name)) return false;
    if (!s.knowledgeEnabled && KNOWLEDGE_TOOL_NAMES.has(t.name)) return false;
    if (!s.skillsEnabled && t.name === "load_skill") return false;
    return true;
  });

  if (opts?.compactForLocal) {
    const hint = (opts.userPromptHint ?? "").toLowerCase();
    const wantsMemory = /(记住|记忆|忘掉|忘记|偏好|称呼|叫我|profile|memory|remember)/i.test(hint);
    const wantsKnowledge = /(知识库|笔记|文档|存档|kb|knowledge|obsidian|note)/i.test(hint);
    const wantsDiag = /(日志|报错|bug|反馈|问题|慢|卡|feedback|log)/i.test(hint);
    const wantsSkill = /(技能|skill|工作流)/i.test(hint);
    const filteredBase = baseTools
      .filter((t) => {
        if (!visionEnabled && (t.name === "capture_screen" || t.name === "screen_sweep_sample")) {
          return false;
        }
        if (LOCAL_COMPACT_CORE_TOOLS.has(t.name)) return true;
        if (wantsMemory && MEMORY_TOOL_NAMES.has(t.name)) return true;
        if (wantsKnowledge && KNOWLEDGE_TOOL_NAMES.has(t.name)) return true;
        if (wantsDiag && (t.name === "logs_query" || t.name === "feedback_prepare" || t.name === "feedback_submit")) {
          return true;
        }
        if (wantsSkill && t.name === "load_skill") return true;
        return false;
      })
      .map(compactToolSpecForLocal);
    const selectedMcp = selectRelevantMcpToolsForLocal(mcpTools, opts.userPromptHint, 6);
    return [...filteredBase, ...selectedMcp];
  }

  if (!visionEnabled) {
    return [
      ...baseTools.filter((t) => t.name !== "capture_screen" && t.name !== "screen_sweep_sample"),
      ...mcpTools,
    ];
  }
  const core = opts?.liveScreenShare
    ? baseTools.map((t) =>
        t.name === "capture_screen"
          ? {
              ...t,
              description:
                "Grab an immediate guaranteed-fresh real-time screen frame from Halo's live screen stream. Live frames are already pushed automatically when the user speaks, when the screen changes, and after actions—call this only when you want an instant fresh check (e.g. after a slow webpage or animation finishes loading).",
            }
          : t,
      )
    : baseTools;
  return [...core, ...mcpTools];
}
