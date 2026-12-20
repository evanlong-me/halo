import type { ToolSpec } from "../llm/client";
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
      "Capture a fresh screenshot of everything visible on the user's macOS screen(s) from Halo's low-latency 30fps live screen stream (multi-monitor setups are stitched into ONE composite frame: active screen on the left + secondary thumbnails on the right). Pass `high_res: true` only when reading very tiny text or dense code.",
    parameters: {
      type: "object",
      properties: {
        reason: { type: "string", description: "Why a fresh screenshot is needed" },
        high_res: {
          type: "boolean",
          description: "Optional: capture full 1920px detail for tiny text/dense code (default false = fast 1280px live stream frame)",
        },
      },
    },
  },
  {
    name: "get_ui_tree",
    description:
      "Read the Accessibility (AXUIElement) hierarchy of the frontmost macOS window PLUS any active floating overlays (including Halo's own focused windows/settings panels, or system overlays like Cmd+Shift+5 `screencaptureui` and Spotlight). Returns element roles, titles, values, bounding boxes (x, y, w, h), and exact logical center points (cx, cy). Pass `coordinate_space: 'logical'` when clicking coordinates from this tool.",
    parameters: {
      type: "object",
      properties: {
        max_nodes: { type: "number", description: "Max UI nodes to collect (default 120)" },
        include_system_overlays: {
          type: "boolean",
          description:
            "Also inspect active floating overlays such as Halo's own focused window, screencaptureui (Cmd+Shift+5), and Spotlight (default true)",
        },
        target_app: {
          type: "string",
          description:
            "Optional app name or bundle ID (e.g. 'Halo', 'screencaptureui', 'Spotlight') to inspect its AX windows directly instead of the frontmost app",
        },
      },
    },
  },
  {
    name: "mouse_move",
    description:
      "Smoothly move/hover the real macOS system mouse cursor to coordinates (x, y) without clicking (real native hover stays awake for hover menus, video player controls, tooltips, or guided step-by-step pointing). ALWAYS pass `coordinate_space` ('normalized' 0..1000 for visual targets, 'logical' for get_ui_tree (cx, cy), or 'image' for raw frame pixels).",
    parameters: {
      type: "object",
      properties: {
        x: { type: "number", description: "X coordinate" },
        y: { type: "number", description: "Y coordinate" },
        coordinate_space: {
          type: "string",
          enum: ["normalized", "logical", "image"],
          description:
            "REQUIRED: 'logical' for exact (cx, cy) from get_ui_tree (0px error), 'normalized' for 0..1000 resolution-independent screen coordinates (0=left/top, 1000=right/bottom — preferred for visual targets), or 'image' for raw frame pixels.",
        },
        screen: {
          type: "number",
          description: "1-based display index when using coordinate_space='normalized' or 'image' on multi-monitor setups (default 1)",
        },
        label: { type: "string", description: "Short label of what is being hovered or introduced" },
        wait_for_speech: {
          type: "boolean",
          description:
            "Optional: when true, wait for any prior spoken narration to finish BEFORE gliding the mouse here (for paced '鼠标走一步、语音介绍一步' demos).",
        },
      },
      required: ["x", "y", "coordinate_space"],
    },
  },
  {
    name: "mouse_click",
    description:
      "Smoothly move the real macOS system mouse to (x, y) and click. ALWAYS pass `coordinate_space`: use 'logical' for exact get_ui_tree (cx, cy) points, 'normalized' (0..1000) for visual screen targets, or 'image' for raw frame pixels.",
    parameters: {
      type: "object",
      properties: {
        x: { type: "number", description: "X coordinate" },
        y: { type: "number", description: "Y coordinate" },
        coordinate_space: {
          type: "string",
          enum: ["normalized", "logical", "image"],
          description:
            "REQUIRED: 'logical' for exact get_ui_tree (cx, cy) points (0px error), 'normalized' for 0..1000 resolution-independent coordinates (preferred for visual targets), or 'image' for raw frame pixels.",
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
      "Drag the real macOS system mouse from (from_x, from_y) to (to_x, to_y). ALWAYS pass `coordinate_space` ('normalized' 0..1000, 'logical', or 'image').",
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
            "REQUIRED: 'logical' for get_ui_tree points, 'normalized' for 0..1000 screen coordinates (preferred for visual targets), or 'image' for frame pixels",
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
      "Scroll at (x, y). Negative dy scrolls down; positive dy scrolls up. ALWAYS pass `coordinate_space` ('normalized' 0..1000, 'logical', or 'image').",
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
            "REQUIRED: 'logical' for get_ui_tree points, 'normalized' for 0..1000 screen coordinates (preferred for visual targets), or 'image' for frame pixels",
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
            "'scrub' sweeps along (from_x, from_y) -> (to_x, to_y); 'scroll' performs multi-step native trackpad scrolling at (from_x, from_y); 'probe' rapidly visits 2-6 candidate `points` (hover or click) in one smooth arc to inspect and compare them at once.",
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
          description: "REQUIRED: 'normalized' (0..1000, preferred for visual bars/pages), 'logical' (from get_ui_tree), or 'image'.",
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
    name: "board_present",
    description:
      "Show or update Halo's floating visual board (Halo Board) with short cards, Markdown, code, media, files, or HTML. Waits until the card finishes rendering before returning so voice narration flows naturally right after display. Keep content concise; use mode='append' or 'update' to reveal points progressively one beat at a time.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short board title" },
        subtitle: { type: "string", description: "Optional brief subtitle" },
        layout: {
          type: "string",
          enum: ["auto", "compact", "stage", "bento", "split", "compare", "freeform"],
          description: "Layout mode (default 'auto')",
        },
        mode: {
          type: "string",
          enum: ["replace", "append", "update"],
          description: "Replace items (default), append new items progressively, or update items by id",
        },
        items: {
          type: "array",
          description: "Items to display on the board",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Optional stable item id for later update or annotation" },
              kind: {
                type: "string",
                enum: ["message", "image", "video", "audio", "file", "markdown", "code", "html"],
              },
              title: { type: "string" },
              text: { type: "string", description: "Message, Markdown, or code text" },
              html: { type: "string", description: "Self-contained HTML/CSS/SVG snippet when kind='html'" },
              path: { type: "string", description: "Local file path to preview" },
              language: { type: "string" },
              span: { type: "number", enum: [1, 2], description: "Column span in bento layout (1 or 2)" },
            },
          },
        },
        spoken_text: {
          type: "string",
          description:
            "Optional brief spoken line played naturally RIGHT AFTER the board card finishes rendering.",
        },
        wait_for_speech: {
          type: "boolean",
          description:
            "Optional: wait for prior spoken narration to finish before updating the board.",
        },
      },
      required: ["items"],
    },
  },
  {
    name: "board_annotate",
    description:
      "Draw an animated hand-drawn annotation (circle, arrow, underline, highlight, box, note, spotlight) inside Halo Board. Waits until the hand-drawn stroke finishes animating before returning so speech naturally follows the finished drawing.",
    parameters: {
      type: "object",
      properties: {
        target_item_id: {
          type: "string",
          description: "Target item id on the board (defaults to first item)",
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
        label: { type: "string", description: "Short caption beside the annotation" },
        step: { type: "number", description: "Optional step number badge" },
        color: { type: "string", description: "Optional CSS color" },
        replace: { type: "boolean", description: "Replace previous annotations (default false)" },
        spotlight: { type: "boolean", description: "Dim other cards to focus the target" },
        spoken_text: {
          type: "string",
          description: "Optional brief spoken line played naturally AFTER the annotation stroke finishes drawing.",
        },
        wait_for_speech: {
          type: "boolean",
          description: "Optional: wait for prior spoken narration to finish before drawing this annotation.",
        },
      },
    },
  },
  {
    name: "board_control",
    description:
      "Control Halo Board: show, hide, clear, change layout, resize, toggle pin, remove an item, or clear annotations. Hide/clear/remove actions automatically wait for active speech to finish so the board never vanishes mid-sentence.",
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
        wait_for_speech: {
          type: "boolean",
          description: "Optional: explicitly wait for current spoken narration to finish before applying this control.",
        },
      },
      required: ["action"],
    },
  },
  {
    name: "annotate_screen",
    description:
      "Smoothly glide the real macOS mouse cursor along the annotation trajectory and draw a hand-drawn screen annotation frame-by-frame (non-blocking, click-through) without clicking. Waits until the cursor finishes tracing the full stroke before returning so voice narration flows naturally right after drawing. Supports `style`: `auto`, `circle`, `underline`, `box`, `arrow`, `bracket`.",
    parameters: {
      type: "object",
      properties: {
        x: { type: "number", description: "Center X coordinate" },
        y: { type: "number", description: "Center Y coordinate" },
        width: { type: "number", description: "Optional target width in the chosen coordinate_space" },
        height: { type: "number", description: "Optional target height in the chosen coordinate_space" },
        style: {
          type: "string",
          enum: ["auto", "circle", "underline", "box", "arrow", "bracket"],
          description:
            "Annotation trajectory (default 'auto'): 'underline' for titles/inputs/links, 'box' for cards/panels/videos, 'arrow' for small icons/edge controls, 'bracket' for vertical sidebars/lists, 'circle' for compact buttons.",
        },
        coordinate_space: {
          type: "string",
          enum: ["normalized", "logical", "image"],
          description:
            "REQUIRED: 'normalized' (0..1000, preferred for visual targets), 'logical' (get_ui_tree points), or 'image' (frame pixels)",
        },
        screen: {
          type: "number",
          description: "1-based display index when using 'normalized' or 'image' (default 1)",
        },
        label: { type: "string", description: "Short caption shown beside the annotation" },
        spoken_text: {
          type: "string",
          description:
            "Optional brief spoken line played naturally RIGHT AFTER the real cursor finishes drawing this annotation.",
        },
        wait_for_speech: {
          type: "boolean",
          description:
            "Optional: wait for prior spoken narration to finish before drawing this annotation.",
        },
      },
      required: ["x", "y", "label", "coordinate_space"],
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
      "Prepare a pre-filled cloud bug/issue feedback draft for the user to review and confirm in Halo's UI before submitting. NEVER submits silently without explicit user confirmation. Use after diagnosing a real issue with `logs_query` or when the user asks to report a bug/problem. (Diagnostic tool only — never recorded as a desktop trajectory step.)",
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
        include_logs: {
          type: "boolean",
          description: "Whether to attach redacted session logs (default true).",
        },
      },
      required: ["category", "title", "description"],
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

export function getToolsForMode(
  visionEnabled: boolean,
  opts?: { liveScreenShare?: boolean; liveVoiceMode?: boolean },
): ToolSpec[] {
  const mcpTools = getActiveMcpToolSpecs();
  const includeVoiceSessionTools = Boolean(opts?.liveVoiceMode || opts?.liveScreenShare);
  const baseTools = includeVoiceSessionTools
    ? ALL_TOOLS
    : ALL_TOOLS.filter((t) => t.name !== "end_voice_session");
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
