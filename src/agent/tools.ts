import type { ToolSpec } from "../llm/client";
import { getActiveMcpToolSpecs } from "./mcp";
import { isVoiceInteractionMode, settings } from "../llm/providers";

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
      "Drag the macOS mouse from (from_x, from_y) to (to_x, to_y) for UI dragging (sliders, window selection, drag-and-drop). For drawing/painting/sketching on a canvas app, ALWAYS prefer `mouse_sketch` instead so strokes curve naturally like a human hand. ALWAYS pass `coordinate_space` ('normalized' 0..1000, 'image', or 'logical').",
    parameters: {
      type: "object",
      properties: {
        from_x: { type: "number" },
        from_y: { type: "number" },
        to_x: { type: "number" },
        to_y: { type: "number" },
        points: {
          type: "array",
          description:
            "Optional intermediate curved waypoints [{x, y}] for a single smooth curved drag/lasso path instead of a straight line.",
          items: {
            type: "object",
            properties: {
              x: { type: "number" },
              y: { type: "number" },
            },
            required: ["x", "y"],
          },
        },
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
    name: "mouse_sketch",
    description:
      "Draw organic, curved, human-paced 4D brushstrokes (position, curvature, rhythm, and real light/medium/heavy brush pressure) directly inside any canvas/whiteboard/painting app (PaintMoo, Excalidraw, Freeform, Kleki, Figma, Photoshop, Sketchbook, etc.). Holds the real mouse with native macOS TabletPoint pressure + velocity-dwell coupling ('重笔轻笔'), Catmull-Rom bend slowdown ('绕弯儿'), and subtle hand-drawn contour ('勾勒感'). Keep each beat compact (1 to 3 expressive curved strokes) so live vision, brain, voice, and hand stay continuously co-scheduled instead of executing blindly.",
    parameters: {
      type: "object",
      properties: {
        strokes: {
          type: "array",
          description:
            "1 to 4 continuous curved brushstrokes to sketch in this micro-beat. Each stroke contains ordered `points` along one flowing contour and optional per-stroke `weight` ('light' | 'medium' | 'heavy').",
          items: {
            type: "object",
            properties: {
              weight: {
                type: "string",
                enum: ["light", "medium", "heavy"],
                description:
                  "Optional brush pressure weight for THIS stroke: 'light' (轻笔起稿/辅线/飞白), 'medium' (中笔常规轮廓), 'heavy' (重笔压实骨架/转折顿挫/厚涂).",
              },
              points: {
                type: "array",
                description:
                  "Ordered waypoints along ONE continuous curved stroke (4-16 points recommended for rich human curves).",
                items: {
                  type: "object",
                  properties: {
                    x: { type: "number" },
                    y: { type: "number" },
                    pause_ms: {
                      type: "number",
                      description:
                        "Optional brief thinking hesitation (60-350ms) while keeping brush down at a key turn/inflection point.",
                    },
                    pressure: {
                      type: "number",
                      description:
                        "Optional explicit brush force at this waypoint in 0.1..1.0 (e.g. 0.25 light entry -> 0.90 heavy bend -> 0.20 feathery lift).",
                    },
                  },
                  required: ["x", "y"],
                },
              },
            },
            required: ["points"],
          },
        },
        weight: {
          type: "string",
          enum: ["light", "medium", "heavy"],
          description:
            "Default brush force for strokes that omit per-stroke `weight`: 'light' (轻笔起稿/轻描), 'medium' (中笔稳行, default), 'heavy' (重笔顿挫/压实).",
        },
        style: {
          type: "string",
          enum: ["sketch", "fluid", "precise"],
          description:
            "'sketch' (default): organic hand-drawn outlining with gentle wrist contour, visible bend slowdown, and brief thinking pauses; 'fluid': sweeping continuous oil/ink brushwork; 'precise': clean smooth curve with zero wobble.",
        },
        pace: {
          type: "string",
          enum: ["thoughtful", "delicate", "expressive"],
          description:
            "'thoughtful' (default): natural unhurried '边画边想、边画边绕弯儿' sketching rhythm; 'delicate': slower careful fine detail; 'expressive': bolder sweeping brush flow.",
        },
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
        label: {
          type: "string",
          description: "Short 2-6 char label for this sketching beat (e.g. '轻笔起稿', '重笔勾马颈', '轻扫鬃毛').",
        },
        wait_for_speech: {
          type: "boolean",
          description:
            "Optional: defaults to false so voice narration flows naturally WHILE sketching. Set true only if speech must finish before touching the canvas.",
        },
      },
      required: ["strokes", "coordinate_space"],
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
      "Unlock additional specialized tool groups on demand when needed for the current task (web research, shell/clipboard, canvas drawing/sweep, memory/knowledge/skills, diagnostics/feedback, or MCP integrations).",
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
  diagnostics: new Set(["logs_query", "feedback_prepare", "feedback_submit"]),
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
    promptHint?: string;
    extraToolGroups?: Iterable<ExecutionToolsetGroup>;
  },
): ToolSpec[] {
  const s = settings();
  const mcpTools = getActiveMcpToolSpecs();
  const includeVoiceSessionTools = Boolean(opts?.liveVoiceMode || opts?.liveScreenShare);
  const executionMode = opts?.executionMode ?? !isVoiceInteractionMode(s);
  const useSlimExecution = Boolean(executionMode && opts?.slimExecutionTools);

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
    useSlimExecution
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
