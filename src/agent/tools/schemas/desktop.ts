import type { ToolSpec } from "../../../llm/protocol";

export const DESKTOP_TOOLS: ToolSpec[] = [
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
];
