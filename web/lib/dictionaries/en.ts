import type { Dictionary } from "./zh.ts";

export const en: Dictionary = {
  meta: {
    defaultTitle: "Halo · Open-Source Local-First Mac Assistant",
    defaultDescription:
      "An open-source macOS 14+ assistant that sees your screen, speaks offline, annotates directly on screen, mounts read-only notes, and connects to 20+ models locally.",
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
      "An open-source macOS assistant that sees your screen, speaks offline, and acts directly with your own models.",
    githubCta: "View on GitHub",
    meta: "macOS 14+ · Apple Silicon · MIT",
  },
  modesSection: {
    heading: "Two ways to work, one steady beat",
    body: "Hold to trigger fast execution, or stay on a live voice call while Halo sees and acts.",
    controlTab: "Push to talk",
    realtimeTab: "Live call",
    controlTitle: "Say it once, watch it finish",
    controlDesc:
      "Switch between zero-wait execution and smooth cursor control that types cleanly with your input method.",
    controlPoints: [
      "Batches clicks and typing with zero delay while streaming compact glass notes",
      "Draws click-through circles, arrows, highlights, and curved canvas brushwork",
      "Summarizes briefly and turns repeated flows into 1-click reusable skills",
    ],
    realtimeTitle: "Talk live while Halo sees and acts",
    realtimeDesc:
      "Speaker-friendly live voice with echo cancellation that works with any connected model.",
    realtimePoints: [
      "Follows window shifts live, ending outdated speech and clearing old marks",
      "Offline speech recognition with echo cancellation so you can interrupt anytime",
      "Seeing, speaking, and acting share one beat and pause cleanly when you cut in",
    ],
    guardCaption: "Esc to stop · Move mouse to pause · Confirms sensitive actions",
  },
  showcaseSection: {
    heading: "Built to work on your desktop",
    body: "A native macOS HUD designed for fast actions, visual guidance, and full control.",
    previewAlt: "Halo macOS floating HUD",
    tabs: [
      {
        id: "dualSpeed",
        tab: "Run & Voice",
        title: "Instant execution when focused, live voice when thinking",
        description:
          "Switch between Run and Voice right in the HUD. Run completes tasks at full speed with zero wait; Voice keeps seeing, speaking, and acting on one beat.",
        highlights: [
          {
            label: "Instant Run",
            detail: "Batches clicks and typing with zero wait, streaming concise glass notes on screen.",
          },
          {
            label: "Synced Voice",
            detail: "Live screen awareness keeps seeing, speaking, and acting aligned across window shifts.",
          },
          {
            label: "Page-aware pacing",
            detail: "Waits briefly while pages load or animate so actions always land cleanly.",
          },
        ],
      },
      {
        id: "visualCraft",
        tab: "Draw & Guide",
        title: "Point right on screen, sketch inside real canvases",
        description:
          "Draw circles, arrows, underlines, and notes over any window, or sketch curved strokes inside Freeform, Excalidraw, and Figma.",
        highlights: [
          {
            label: "Click-through marks",
            detail: "Circles, arrows, highlights, and notes float over any app without blocking clicks.",
          },
          {
            label: "Curved brushwork",
            detail: "Draws light, medium, and heavy strokes naturally inside real canvas apps.",
          },
          {
            label: "Smooth sweeps",
            detail: "Scrubs timelines and scrolls long pages in one continuous motion.",
          },
        ],
      },
      {
        id: "safetyNet",
        tab: "Always in control",
        title: "Built so you can step in at any millisecond",
        description:
          "Halo checks the live window before acting, confirms sensitive commands, and yields the moment you touch your mouse.",
        highlights: [
          {
            label: "Live window guard",
            detail: "Verifies the active window right before clicking and stops immediately if it shifts.",
          },
          {
            label: "Clear approvals",
            detail: "Prompts in a dedicated window before sensitive commands or system changes.",
          },
          {
            label: "Instant handoff",
            detail: "Touch your mouse or press Esc to pause on the spot without losing progress.",
          },
        ],
      },
      {
        id: "everydayReady",
        tab: "Ready for daily work",
        title: "Thoughtful macOS fundamentals out of the box",
        description:
          "Cross-Mac sync, native proxy support, and verified hot updates built in with zero browser extensions.",
        highlights: [
          {
            label: "Cross-Mac sync",
            detail: "Sync settings, tools, and memories over WebDAV with optional key redaction.",
          },
          {
            label: "Native networking",
            detail: "Supports System, Direct, HTTP, and SOCKS5 proxies with HTTP/3 and live checks.",
          },
          {
            label: "Signed hot updates",
            detail: "Lightweight verified updates delivered cleanly without reinstalling.",
          },
        ],
      },
    ],
  },
  bentoSection: {
    heading: "Engineered in the details",
    body: "From live capture to trajectory replay, web search, and local privacy, built for daily reliability on Mac.",
    tiles: [
      {
        id: "liveVision",
        category: "Live vision",
        title: "Sees live, never clicks blind",
        description:
          "Follows your screen continuously, waits for animations to settle, and clears outdated marks the moment windows shift.",
        details: ["Live window guard", "Multi-display mapping"],
        span: "7",
      },
      {
        id: "canvasSketch",
        category: "On-screen craft",
        title: "Point, annotate, and sketch",
        description:
          "Floats click-through circles and notes over any app, and sketches curved strokes inside canvas tools.",
        details: ["Click-through overlay", "Curved brushwork"],
        span: "5",
      },
      {
        id: "proactive",
        category: "Quiet context",
        title: "Helpful when needed, quiet otherwise",
        description:
          "Surfaces contextual quick commands on open and drafts help for copied errors, backing off cleanly if ignored.",
        details: ["Instant hints", "Quiet cooldowns"],
        span: "5",
      },
      {
        id: "routingReplay",
        category: "Routing & replay",
        title: "Pair models, replay repeated flows",
        description:
          "Add a fast helper model for screen checks and interrupts. Search past trajectories, track usage, and replay in one click.",
        details: ["Fast helper pairing", "Indexed replay"],
        span: "7",
      },
      {
        id: "connectivity",
        category: "Search & sync",
        title: "Web search, WebDAV, and proxy routing",
        description:
          "Built-in Exa, Tavily, Bocha, and SearXNG presets alongside WebDAV sync, native proxies, and signed hot updates.",
        details: ["5 search presets", "Redacted WebDAV sync"],
        span: "6",
      },
      {
        id: "privacyVault",
        category: "Privacy",
        title: "Four permissions, local vault",
        description:
          "API keys and tokens stay encrypted on your Mac and connect straight to providers with no relay server.",
        details: [],
        span: "6",
      },
    ],
    permissionsCaption: "Accessibility · Screen · Microphone · Automation",
  },
  localFirstSection: {
    heading: "Local-first, completely yours",
    body: "No locked cloud account or proprietary format. Memory, notes, skills, and keys stay right on your Mac.",
    tabs: [
      {
        id: "memory",
        tab: "Memory & habits",
        title: "Learns how you work, readable anytime",
        subtitle:
          "Preferences, SOUL style rules, and daily notes live in plain text on your Mac. Corrections become locked lessons for next time.",
        bullets: [
          "Manual entries and learned lessons stay locked during cleanup",
          "Saves a snapshot before tidying so you can roll back anytime",
        ],
        pathLabel: "Memory on your Mac",
        tree: [
          { path: "SOUL.md & profile", note: "Preferred name, tone, boundaries" },
          { path: "Memory & journal", note: "Ongoing projects and notes", tag: "Locked" },
          { path: "Correction lessons", note: "Saved when you steer", tag: "Locked" },
          { path: "Archive & rollback", note: "Snapshots before cleanup" },
        ],
        footerNote: "Plain text · Easy to edit, back up, or sync",
      },
      {
        id: "knowledge",
        tab: "Notes & vault",
        title: "Compiled notes plus read-only vault access",
        subtitle:
          "Organizes research into clean local Markdown notes and mounts your existing Obsidian or Notes folder read-only.",
        bullets: [
          "Your mounted folders stay read-only and are never edited",
          "Pairs with Exa, Tavily, Bocha, and SearXNG on demand",
        ],
        pathLabel: "Your local knowledge",
        tree: [
          { path: "Topic index", note: "Structured and easy to browse" },
          { path: "Compiled notes", note: "Synthesized from research" },
          { path: "Temporary web clips", note: "Archived after 30 days" },
          { path: "Obsidian / Markdown", note: "Search only, read-only", tag: "Read-only" },
        ],
        footerNote: "Stays on disk · Works cleanly with Obsidian",
      },
      {
        id: "ecosystem",
        tab: "Skills & MCP",
        title: "Reuses existing skills, imports tools in one click",
        subtitle:
          "Detects .agents, Claude, and Codex skills on disk with standard MCP OAuth and a local stdio server pool.",
        bullets: [
          "Repeated runs become reusable skills loaded on demand",
          "Imports MCP configs from Claude Desktop, Cursor, and Antigravity",
        ],
        pathLabel: "Discovery & import",
        tree: [
          { path: "Shared .agents skills", note: "Open, portable format" },
          { path: "Claude / Codex skills", note: "Detected and reused as-is", tag: "Reuse" },
          { path: "MCP OAuth & stdio", note: "Standard auth and server pool", tag: "Standard" },
          { path: "Claude Desktop · Cursor", note: "1-click tool import", tag: "1-click" },
        ],
        footerNote: "Open standard · Configure once, share everywhere",
      },
      {
        id: "voice",
        tab: "Voice & privacy",
        title: "Dual offline engines, audio stays on device",
        subtitle:
          "Download Fast Streaming ASR or Qwen3 multilingual recognition on demand, paired with local voices and echo cancellation.",
        bullets: [
          "Pick Fast Streaming (~239 MB) or Qwen3 multilingual as needed",
          "Pair with Ollama to keep voice and inference fully offline",
        ],
        pathLabel: "Your privacy boundary",
        tree: [
          { path: "Fast Streaming ASR", note: "Low-latency local input", tag: "Offline" },
          { path: "Qwen3 multilingual ASR", note: "Bilingual & dialect accuracy", tag: "Offline" },
          { path: "Qwen3-TTS voices", note: "Optional, speaker-friendly" },
          { path: "Encrypted local vault", note: "Only your Mac unlocks", tag: "Encrypted" },
        ],
        footerNote: "Optional downloads · Audio and keys stay local",
      },
    ],
  },
  modelsSection: {
    heading: "20+ models & subscriptions",
    body: "Sign in with ChatGPT or Copilot, connect direct APIs and gateways, or run free models locally.",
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
    body: "MIT licensed. Native for macOS 14+ on Apple Silicon.",
  },
  footer: {
    note: "Open-source, local-first desktop assistant for macOS.",
  },
};
