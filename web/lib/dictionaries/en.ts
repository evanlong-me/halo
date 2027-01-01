import type { Dictionary } from "./zh.ts";

export const en: Dictionary = {
  meta: {
    defaultTitle: "Halo · Open-Source Local-First Mac Assistant",
    defaultDescription:
      "Open-source, local-first desktop assistant for macOS 14+. Dual-speed Run & Voice modes, 5fps live screen awareness, on-screen annotations and 4D brushwork, offline dual-engine voice, WebDAV sync, and 20+ direct models.",
    ogAlt: "Halo open-source local-first Mac desktop assistant",
  },
  nav: {
    modes: "Modes",
    showcase: "Overview",
    architecture: "Features",
    localFirst: "Local-first",
    models: "Models",
    github: "GitHub",
  },
  hero: {
    headline: "Your Mac, in one line",
    subheadline:
      "Open-source, local-first macOS assistant with dual-speed Run and Voice modes, live screen awareness, offline voice, and 20+ direct models.",
    githubCta: "View on GitHub",
    meta: "MIT · macOS 14+ · Apple Silicon · EN / 中文",
  },
  modesSection: {
    heading: "Two ways to work, one steady beat",
    body: "Hold to trigger fast execution, or stay on a live voice call while Halo sees your screen, speaks, and acts in sync.",
    controlTab: "Push to talk",
    realtimeTab: "Live call",
    controlTitle: "Say it once, watch it finish",
    controlDesc:
      "Switch between zero-wait Execution mode and smooth visible cursor control that types cleanly with your active input method.",
    controlPoints: [
      "Batches clicks and typing with zero speech delay while streaming compact glass result notes",
      "Draws click-through circles, arrows, highlights, timeline scrubs, and 4D curved brushwork",
      "Summarizes results briefly and saves repeated workflows as 1-click reusable skills",
    ],
    realtimeTitle: "Talk live while Halo sees and acts",
    realtimeDesc:
      "Backed by a continuous 5fps video stream and speaker-friendly echo cancellation that works with any connected model.",
    realtimePoints: [
      "Tracks live window and scene shifts, ending outdated speech smoothly and clearing old marks",
      "Offline bilingual and dialect recognition with echo cancellation so you can interrupt anytime",
      "Seeing, speaking, and clicking share one beat and pause gracefully whenever you cut in",
    ],
    guardCaption: "⎋ to stop · Move mouse to pause · Confirms sensitive commands",
  },
  showcaseSection: {
    heading: "Built to actually get work done on Mac",
    body: "From the native floating HUD and hand-drawn guides to cross-Mac sync and proxy routing, every daily detail is thoughtfully built.",
    previewCaption: "Real macOS capture of Halo v0.1.72 with built-in English & Chinese UI",
    previewAlt: "Real macOS screenshot of Halo v0.1.72 native English floating HUD panel",
    tabs: [
      {
        id: "dualSpeed",
        tab: "Dual-speed",
        title: "Fast execution when focused, live voice when thinking",
        description:
          "Flip between Run and Voice right in the top bar. Run completes multi-step tasks at full speed with zero waiting; Voice pairs live 5fps vision with natural speech.",
        highlights: [
          {
            label: "Instant Run mode",
            detail: "Batches adjacent clicks and text entry with zero narration wait, showing progressive glass notes.",
          },
          {
            label: "Synced Voice mode",
            detail: "A persistent 5fps stream keeps eyes, hands, and speech aligned and naturally closes stale lines on change.",
          },
          {
            label: "Motion-aware settling",
            detail: "Waits a brief beat while pages load or animate so Halo never reacts to half-rendered UI.",
          },
        ],
        footnote: "Lives in your menu bar with global hotkeys and zero browser extensions.",
      },
      {
        id: "visualCraft",
        tab: "Annotations & 4D",
        title: "Point right on screen, sketch inside real canvases",
        description:
          "Ask Halo to guide instead of clicking and it draws circles, arrows, underlines, and sequential notes directly on screen. In canvas apps like Freeform, Excalidraw, or Figma, it sketches curved strokes with pressure.",
        highlights: [
          {
            label: "Click-through screen marks",
            detail: "Circles, boxes, highlights, arrows, and progressive notes float cleanly without blocking clicks.",
          },
          {
            label: "4D curved brushwork",
            detail: "Switches between light guide lines, medium contours, and heavy anchor strokes instead of rigid sticks.",
          },
          {
            label: "Single-gesture sweeps",
            detail: "Scrubs timelines, scroll-scans long pages, and probes multiple spots in one continuous sweep.",
          },
        ],
        footnote: "Stale screen marks clear automatically as soon as the active window changes.",
      },
      {
        id: "safetyNet",
        tab: "Safety net",
        title: "Always interruptible, never clicks blind",
        description:
          "You stay in charge at every moment. Halo verifies the live screen before every sensitive action, confirms risky commands, and yields the instant you touch your mouse.",
        highlights: [
          {
            label: "Pre-action visual guard",
            detail: "Checks the live stream baseline in under a millisecond and brakes automatically if a window shifts.",
          },
          {
            label: "Dedicated action guard",
            detail: "Opens a focused confirmation window before sensitive shell commands or system changes.",
          },
          {
            label: "Physical takeover first",
            detail: "Moving your mouse or pressing Esc pauses Halo immediately while keeping task progress intact.",
          },
        ],
        footnote: "Uses only 4 macOS permissions: Accessibility, Screen, Mic, and Automation.",
      },
      {
        id: "everydayReady",
        tab: "Sync & daily polish",
        title: "Ready for everyday use across Macs",
        description:
          "Live bilingual UI switching, cross-Mac WebDAV sync with optional secret redaction, native HTTP/3 and proxy routing, MCP OAuth 2.1, and signed hot OTA updates.",
        highlights: [
          {
            label: "Built-in bilingual UI",
            detail: "Follow system locale or switch live between English and Simplified Chinese across every screen.",
          },
          {
            label: "WebDAV cross-Mac sync",
            detail: "Sync settings, MCP servers, and memories across Macs while keeping API keys redacted if desired.",
          },
          {
            label: "HTTP/3 & proxy control",
            detail: "Native NSURLSession supports System, Direct, HTTP, and SOCKS5 proxies plus signed hot updates.",
          },
        ],
        footnote: "Signed OTA packages and open MIT source with zero relay telemetry.",
      },
    ],
  },
  bentoSection: {
    heading: "Engineered in the details",
    body: "From the native live capture pipeline to indexed history, search presets, and strict privacy boundaries, Halo is built for daily reliability.",
    tiles: [
      {
        id: "liveVision",
        category: "Live vision",
        title: "Sees continuously, brakes on window shifts",
        description:
          "Uses a persistent 5fps ScreenCaptureKit stream instead of repeated screenshots. Waits for animations to settle and clears outdated marks the moment windows change.",
        details: ["Sub-millisecond guard", "Motion-aware settling", "Multi-display mapping"],
        span: "7",
      },
      {
        id: "canvasSketch",
        category: "On-screen craft",
        title: "Circles, notes, and curved canvas strokes",
        description:
          "Annotates any screen with click-through circles, arrows, highlights, and progressive cards. Inside whiteboard apps, switches smoothly to curved 4D brushwork.",
        details: ["Click-through overlay", "Light, medium, heavy strokes"],
        span: "5",
      },
      {
        id: "proactive",
        category: "Quiet initiative",
        title: "Helpful context that knows when to stay quiet",
        description:
          "Surfaces 3 context-aware quick commands on open with zero model cost. Quietly drafts help for copied errors or long foreign text under a strict cooldown budget.",
        details: ["Instant zero-LLM hints", "2h / 12h silence budget"],
        span: "5",
      },
      {
        id: "routingReplay",
        category: "Dual-slot & replay",
        title: "Main plus helper pairing, fast history replay",
        description:
          "Pair your main model with a lightweight decision sidecar for snappy checks and interrupt detection. Search 10,000+ indexed trajectories with token stats and replay flows in one click.",
        details: ["Gemini Decision · Jev · GPT-6 Luna", "Token telemetry", "Auto skill capture"],
        span: "7",
      },
      {
        id: "connectivity",
        category: "Search & sync",
        title: "Web search, WebDAV sync, and proxy routing",
        description:
          "Includes Smart Search, Exa, Tavily, Bocha, and SearXNG presets. Sync settings across Macs via WebDAV, route through native HTTP/3 or SOCKS5 proxies, and receive signed hot updates.",
        details: ["5 search presets", "Redacted WebDAV sync", "Signed hot OTA"],
        span: "6",
      },
      {
        id: "privacyVault",
        category: "Privacy & vault",
        title: "4 permissions, keys encrypted on device",
        description:
          "API keys, OAuth subscription tokens, and WebDAV credentials stay encrypted in your Mac vault and connect directly to providers with zero relay servers.",
        details: [],
        span: "6",
      },
    ],
    permissionsCaption: "Accessibility · Screen · Microphone · Automation",
  },
  localFirstSection: {
    heading: "Local-first, completely yours",
    body: "No locked cloud account or proprietary format. Memory, notes, skills, history, and keys stay right on your Mac.",
    tabs: [
      {
        id: "memory",
        tab: "Memory & habits",
        title: "Learns how you work, readable anytime",
        subtitle:
          "Your profile, SOUL style rules, and daily journal stay in plain text on your Mac. Corrections and takeovers become locked lessons for next time.",
        bullets: [
          "Manual notes and learned lessons stay locked and protected during cleanup",
          "Auto-Dream backs up before lossless merging so you can roll back anytime",
        ],
        pathLabel: "Memory on your Mac",
        tree: [
          { path: "SOUL.md & profile", note: "Preferred name, tone, and boundaries" },
          { path: "Long-term memory & journal", note: "Ongoing projects and daily notes", tag: "Locked" },
          { path: "Correction lessons", note: "Captured when you steer or pause", tag: "Locked" },
          { path: "Archive & rollback", note: "Snapshots before idle cleanup" },
        ],
        footerNote: "Plain text · Easy to edit, back up, or sync over WebDAV",
      },
      {
        id: "knowledge",
        tab: "Notes & vault",
        title: "Compiled topic notes plus read-only vault access",
        subtitle:
          "Compiles research into clean local Markdown notes and mounts your existing Obsidian or Notes folder strictly read-only.",
        bullets: [
          "Mounted folders stay read-only and are never modified",
          "Pairs with Smart Search, Exa, Tavily, Bocha, and SearXNG on demand",
        ],
        pathLabel: "Your local knowledge",
        tree: [
          { path: "Topic index", note: "Structured and easy to browse" },
          { path: "Compiled notes", note: "Merged cleanly from research" },
          { path: "Temporary web clips", note: "Archived gently after 30 days" },
          { path: "Obsidian / Notes folder", note: "Search only, never edited", tag: "Read-only" },
        ],
        footerNote: "Stays on disk · Works cleanly with Obsidian and Markdown",
      },
      {
        id: "ecosystem",
        tab: "Skills & MCP",
        title: "Discovers existing skills, standard MCP OAuth",
        subtitle:
          "Detects .agents, Claude, and Codex skills on disk while supporting standard MCP OAuth 2.1 (PKCE) and a persistent stdio server pool.",
        bullets: [
          "Repeated successful runs crystallize into reusable skills loaded on demand",
          "Scans and imports MCP configs from Claude Desktop, Cursor, and Antigravity",
        ],
        pathLabel: "Discovery & import",
        tree: [
          { path: "Shared .agents skills", note: "Open, portable skill format" },
          { path: "Claude / Codex skills", note: "Detected and reused as-is", tag: "Reuse" },
          { path: "MCP OAuth 2.1 + stdio", note: "PKCE auth and persistent pool", tag: "Standard" },
          { path: "Claude Desktop · Cursor", note: "1-click tool import", tag: "1-click" },
        ],
        footerNote: "Open standard · Configure once, share across tools",
      },
      {
        id: "voice",
        tab: "Voice & privacy",
        title: "Dual offline engines, audio stays on device",
        subtitle:
          "Download either Fast Streaming ASR or Qwen3 multilingual and dialect recognition on demand, paired with Qwen3-TTS local voices and echo cancellation.",
        bullets: [
          "Choose Fast Streaming ASR (~239 MB) or Qwen3 multilingual & dialect ASR as needed",
          "Pair with free local Ollama models to keep voice and reasoning fully offline",
        ],
        pathLabel: "Your privacy boundary",
        tree: [
          { path: "Fast Streaming ASR", note: "~239 MB · low-latency local input", tag: "Offline" },
          { path: "Qwen3 multilingual ASR", note: "Bilingual and dialect recognition", tag: "Offline" },
          { path: "Qwen3-TTS & echo cancel", note: "Optional voices, speaker-friendly" },
          { path: "Encrypted local vault", note: "Only your Mac unlocks secrets", tag: "Encrypted" },
        ],
        footerNote: "No forced downloads · Audio and keys stay local",
      },
    ],
  },
  modelsSection: {
    heading: "20+ models & subscriptions",
    body: "Sign in with ChatGPT or Copilot, connect direct APIs and multi-model gateways, or run free models locally.",
    allGroup: "All",
    directGroup: "Direct",
    gatewayGroup: "Gateways",
    localGroup: "Local",
    capabilitiesLabel: "Can do",
    modelChoiceLabel: "Models",
    connectionLabel: "Sign-in",
    privacyNote: "Keys and sign-ins are encrypted right on your Mac and connect directly.",
  },
  closingSection: {
    heading: "Open source, built for Mac",
    body: "MIT licensed and built natively for macOS 14+ on Apple Silicon, with English and Chinese UI.",
  },
  footer: {
    note: "Open-source, local-first desktop assistant for macOS.",
  },
};
