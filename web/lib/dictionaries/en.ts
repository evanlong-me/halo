import type { Dictionary } from "./zh.ts";

export const en: Dictionary = {
  meta: {
    defaultTitle: "Halo · Local-First Native Mac Desktop Assistant",
    defaultDescription:
      "Built for macOS 14+. 5fps live video screen control, offline bilingual & dialect voice, local Markdown memory & Obsidian vault mounting, Skills & MCP auto-import, hardware-bound encrypted vault, and direct support for 20+ models and subscriptions.",
    ogAlt: "Halo local-first native Mac desktop assistant",
  },
  nav: {
    modes: "How it works",
    architecture: "Architecture",
    localFirst: "Local-first",
    models: "Models",
    joinWaitlist: "Join waitlist",
    seedPass: "Early access active",
  },
  hero: {
    headline: "Your Mac, in one line",
    subheadline:
      "Local voice, local memory, and a hardware-encrypted vault. 5fps live screen awareness—hold to speak or talk live while Halo gets it done.",
    emailPlaceholder: "Enter email for beta access",
    submitLabel: "Join waitlist",
    submittingLabel: "Sending…",
    earlyBirdTitle: "Priority beta · First 100 get a 50% universal voucher",
    earlyBirdRemaining: (filled, remaining) =>
      `${filled} / 100 claimed · ${remaining} left`,
    earlyBirdFull: (total) => `First 100 claimed · ${total} waiting`,
    platformNote: "macOS 14+ · Local-first · Direct",
  },
  modesSection: {
    heading: "Two ways to talk, one unified beat",
    body: "Hold to speak a task, or talk live while Halo acts—eyes, voice, and hands share one synchronized rhythm.",
    controlTab: "Push to talk",
    realtimeTab: "Live call",
    controlTitle: "Say it once, watch it glide",
    controlDesc: "The cursor starts moving before the tool call finishes streaming, typing cleanly with your input method.",
    controlPoints: [
      "Token-level speculative cursor pre-move shaves latency off every step",
      "Crosses web, Mac apps, displays & phone windows—plus curved pressure markups",
      "Replays saved flows in 1 click and crystallizes repeated work into SKILL.md",
    ],
    realtimeTitle: "Eyes, voice, and hands in sync",
    realtimeDesc: "Speaker-friendly full-duplex calls—works live with any connected model.",
    realtimePoints: [
      "5fps SCStream live vision drops stale speech and clears old markups on window shifts",
      "Offline bilingual & dialect ASR + WebRTC AEC3 echo cancellation—interrupt anytime",
      "Clicks, forms, and sketching flow smoothly with a gentle ~64ms soft pen lift on steer",
    ],
    guardCaption: "⎋ to stop · Move mouse to pause · Pre-action visual guard",
  },
  bentoSection: {
    heading: "Native craft, light and predictable",
    body: "Lives in your menu bar with no browser extensions—every step is visible, interruptible, and reversible.",
    nativeTitle: "5fps live video stream guards voice and hand",
    nativeDesc:
      "No clunky discrete screenshots or blind clicks. A sub-millisecond visual pulse detects switches, popups, and page loads so Halo pauses before stale clicks and waits for motion to settle.",
    safetyTitle: "Proactive help with a strict silence budget",
    safetyDesc:
      "Surfaces 3 contextual actions in <30ms from frontmost app and clipboard state. Preps quiet drafts for copied errors or long foreign text—backed by cooldowns and auto-backoff.",
    permissionsTitle: "4 permissions & a hardware-bound vault",
    permissionsDesc:
      "No browser extensions. API keys and OAuth tokens are encrypted locally with hardware-bound AES-256 + HMAC, and OTA updates preserve every macOS permission.",
    trajectoriesTitle: "Dual-brain routing, clear usage, 1-click replay",
    trajectoriesDesc:
      "Pair an optional fast decision model for visual checks and interrupt routing. Main and decision usage are tracked separately, with routine trajectories one click from replay.",
  },
  localFirstSection: {
    heading: "Local-first, built to grow with you",
    body: "No locked cloud account, no proprietary format. Your memory, notes, skills, and keys stay right on your Mac—readable and editable in any tool you already use.",
    tabs: [
      {
        id: "memory",
        tab: "Memory & soul",
        title: "Plain Markdown memory that learns from corrections",
        subtitle:
          "Profile, preferences, active projects, and journals live in plain local files you can read or edit anytime. When you steer or take over the mouse, Halo distills it into a protected lesson.",
        bullets: [
          "Hybrid recency × importance × relevance recall without bloating prompts",
          "Code-enforced protection locks keep pinned, manual, and lesson memories safe",
          "Idle Merge-before-Delete distillation compresses history with snapshots & 1-click rollback",
        ],
        pathLabel: "Local layout",
        tree: [
          { path: "~/.halo/memory/PROFILE.md", note: "Name, role & communication style" },
          { path: "~/.halo/memory/SOUL.md", note: "Tone, personality & boundaries" },
          { path: "~/.halo/memory/MEMORY.md", note: "6 structured memory categories", badge: "Locked" },
          { path: "~/.halo/memory/evolution.log.json", note: "Evolution log & 1-click rollback" },
          { path: "~/.halo/archive/memory/", note: "Historical snapshots & lossless archive" },
        ],
        footerNote: "Plain Markdown · Easy to inspect, edit, and back up",
      },
      {
        id: "knowledge",
        tab: "Knowledge & vault",
        title: "Built-in personal Wiki plus read-only Obsidian",
        subtitle:
          "Halo incrementally compiles research and long outputs into clean local topic notes, and mounts your existing Obsidian Vault or notes folder strictly read-only.",
        bullets: [
          "Maintains _index.md wiki links compatible with Obsidian or any Markdown editor",
          "External vaults are strictly read-only—Halo retrieves context without modifying files",
          "Zero prompt bloat: pulls only matching snippets on demand via fast local search",
        ],
        pathLabel: "Dual-track knowledge",
        tree: [
          { path: "~/.halo/knowledge/_index.md", note: "Human-readable wiki-link index" },
          { path: "~/.halo/knowledge/notes/*.md", note: "Incrementally merged topic notes" },
          { path: "~/.halo/knowledge/raw/", note: "Raw clips (soft-archived after 30d)" },
          { path: "~/Documents/Obsidian Vault/", note: "External notes folder", badge: "Read-only" },
        ],
        footerNote: "Stays on local disk · Plays nice with Obsidian",
      },
      {
        id: "ecosystem",
        tab: "Skills & MCP",
        title: "Open standards with 1-click migration",
        subtitle:
          "No need to rebuild your setup from scratch. Halo discovers existing Agent Skills automatically and imports MCP servers from Claude Desktop, Cursor, and more in one click.",
        bullets: [
          "Follows the open agentskills.io SKILL.md spec with progressive on-demand loading",
          "Repeated workflows crystallize into ~/.halo/skills/auto-*/SKILL.md automatically",
          "Full HTTP/SSE and persistent local stdio MCP support (npx / uvx / python)",
        ],
        pathLabel: "Discovery & import",
        tree: [
          { path: "~/.agents/skills/", note: "Universal open skills directory" },
          { path: "~/.claude/skills/ · ~/.codex/skills/", note: "Auto-discovered skills", badge: "Reuse" },
          { path: "Claude Desktop · Claude Code", note: "1-click import mcpServers" },
          { path: "Cursor · Antigravity", note: "1-click import mcpServers", badge: "1-click" },
          { path: "~/.halo/mcp.json", note: "Standard portable JSON config" },
        ],
        footerNote: "Open protocols · Configure once, reuse everywhere",
      },
      {
        id: "voice",
        tab: "Voice & vault",
        title: "Audio never leaves your Mac; keys stay encrypted",
        subtitle:
          "On-device voice recognition and speech synthesis download only when you choose, powered by pure-Rust CoreAudio. Credentials sit in a hardware-bound encrypted local vault.",
        bullets: [
          "Qwen3-ASR 0.6B pure-C Accelerate engine: offline bilingual & dialect STT",
          "Qwen3-TTS 1.7B MLX 24kHz synthesis with global & China mirror acceleration",
          "AES-256-CBC + HMAC-SHA256 vault, direct APIs, and keyless local Ollama support",
        ],
        pathLabel: "Local privacy boundary",
        tree: [
          { path: "halo-qwen-asr (0.6B)", note: "Pure-C offline STT · audio stays local", badge: "Offline" },
          { path: "Qwen3-TTS (1.7B MLX)", note: "24kHz lossless on-device voice" },
          { path: "WebRTC AEC3 + CoreAudio", note: "Pure-Rust echo cancellation" },
          { path: "HLV1 Vault (AES-256 + HMAC)", note: "Hardware-bound credential vault", badge: "Sealed" },
          { path: "127.0.0.1:11434/v1", note: "Keyless Ollama / LM Studio endpoint" },
        ],
        footerNote: "No forced model downloads · Audio and keys stay local",
      },
    ],
    pillars: [
      {
        index: "01",
        title: "Zero vendor lock-in",
        desc: "Memory, Wiki, skills, and config are all plain Markdown and JSON you can inspect, sync, or take anywhere.",
      },
      {
        index: "02",
        title: "Protected & reversible",
        desc: "Important lessons and external notes are code-locked. Automatic distillations snapshot originals for 1-click rollback.",
      },
      {
        index: "03",
        title: "Direct & offline-ready",
        desc: "No proxy server in the middle. Pair local Ollama with offline voice to keep sensitive work entirely on your Mac.",
      },
    ],
  },
  modelsSection: {
    heading: "20+ models, subscriptions & plans",
    body: "More than raw API keys—connect ChatGPT / Copilot subscriptions, OpenCode-tier gateways, domestic Coding & Token Plans, or local Ollama directly.",
    allGroup: "All",
    globalGroup: "Global",
    gatewayGroup: "Gateways",
    chinaGroup: "China plans",
    localGroup: "Local",
    capabilitiesLabel: "Capabilities",
    modelChoiceLabel: "Model choice",
    connectionLabel: "Auth & routing",
    decisionNoteTitle: "Optional dedicated decision model slot",
    decisionNoteBody:
      "Mount a fast, low-cost sidecar model alongside your main brain (TypeSafe Jev, Gemini Decision, DeepSeek Flash, GPT-6 Luna, Claude Haiku, etc.) to handle post-action visual verification, interrupt intent, and lane routing—faster feel, fewer tokens.",
    privacyNote: "Stored in a hardware-bound encrypted local vault. Connects directly—no proxy.",
  },
  closingSection: {
    heading: "Join priority beta",
    body: "macOS beta invites by queue—first 100 get a never-expiring 50% voucher.",
  },
  waitlist: {
    dialogTitle: "Verify your email to lock your spot",
    dialogDesc: (email) =>
      `We sent a 6-digit verification code to ${email}. Enter it below to confirm your place.`,
    codeLabel: "6-digit code",
    verifyButton: "Confirm waitlist spot",
    verifyingButton: "Verifying…",
    resendButton: "Resend code",
    resendCountdown: (sec) => `Resend in ${sec}s`,
    changeEmail: "Use another email",
    closeLabel: "Close",
    passTitle: (pos) => `Priority beta ${pos} reserved`,
    passEarlyBirdNote: "First 100 perk · 50% universal voucher (never expires) sent by email",
    passSubtitle: (maskedEmail) => `Verified as ${maskedEmail}. Beta invites roll out by queue order.`,
    profilePrompt:
      "Optionally share your main use case and preferred model so we prioritize your setup:",
    workflowLabel: "Primary use case",
    providerLabel: "Preferred model",
    providerAny: "No preference",
    saveProfile: "Save preferences",
    savedProfile: "Preferences saved",
    leaveWaitlist: "Leave waitlist",
    joinGroupButton: "Join User Group",
    joinGroupSublabel: "WeChat QR",
    groupDialogTitle: "Halo Beta Group",
    groupDialogDesc: "Scan with WeChat for beta builds and updates.",
    groupQrAlt: "Halo beta users WeChat group QR code",
    workflows: {
      general: "Everyday productivity & cleanup",
      dev: "Coding & daily batch tasks",
      research: "Research & screen summaries",
      automation: "Cross-app routine tasks",
      design: "Design & operations",
    },
    errors: {
      invalidEmail: "Please enter a valid email address.",
      rateLimited: (sec) => `Please wait ${sec} seconds before requesting another code.`,
      invalidCode: "That code does not match. Check your inbox and try again.",
      expiredCode: "This code has expired or hit the attempt limit. Request a new one.",
      mailUnavailable: "Email delivery is temporarily unavailable. Please try again soon.",
      recipientSuppressed:
        "This address is temporarily suppressed due to a previous bounce or complaint. Please try another email or contact mail@evanlong.me.",
      generic: "Something went wrong. Please try again.",
    },
  },
  footer: {
    note: "Halo · Local-first native desktop assistant for Mac.",
  },
};
