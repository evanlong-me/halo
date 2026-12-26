import type { Dictionary } from "./zh.ts";

export const en: Dictionary = {
  meta: {
    defaultTitle: "Halo · Open-Source Local-First Mac Assistant",
    defaultDescription:
      "Open-source, local-first desktop assistant for macOS 14+. Live screen awareness, offline voice, plain-text memory, read-only notes mounting, and 20+ direct models—all on your Mac.",
    ogAlt: "Halo open-source local-first Mac desktop assistant",
  },
  nav: {
    modes: "Modes",
    architecture: "Features",
    localFirst: "Local-first",
    models: "Models",
    github: "GitHub",
  },
  hero: {
    headline: "Your Mac, in one line",
    subheadline:
      "Open-source, local-first desktop assistant for macOS. Live screen awareness, offline voice, and 20+ models—all on your Mac.",
    githubCta: "View on GitHub",
    meta: "MIT · macOS 14+ · Apple Silicon",
  },
  modesSection: {
    heading: "Two ways to talk, one unified beat",
    body: "Hold to speak a task, or talk live while Halo acts—seeing, speaking, and clicking always stay in sync.",
    controlTab: "Push to talk",
    realtimeTab: "Live call",
    controlTitle: "Say it once, watch it happen",
    controlDesc: "A visible cursor that moves smoothly and types cleanly with your current input method.",
    controlPoints: [
      "Starts moving toward the target as soon as it decides—feels noticeably snappier",
      "Works across web, Mac apps, displays & phone windows, plus natural on-screen circles",
      "Speaks a brief summary and turns repeated tasks into 1-click reusable skills",
    ],
    realtimeTitle: "Talk live while Halo sees and acts",
    realtimeDesc: "Speaker-friendly live calls—works smoothly with any connected model.",
    realtimePoints: [
      "Follows screen changes live, stopping outdated speech and clearing old marks",
      "Offline bilingual & dialect voice with echo cancellation—interrupt or steer anytime",
      "Clicks, forms, and circles flow naturally with a smooth stop when you cut in",
    ],
    guardCaption: "⎋ to stop · Move mouse to pause · Steps aside on popups",
  },
  bentoSection: {
    heading: "Light, smart, always yours",
    body: "Lives in your menu bar with no extensions—visible, easy to pause, and reversible.",
    nativeTitle: "Sees live, never clicks blind",
    nativeDesc:
      "Waits a beat when pages load, popups appear, or windows switch—no blind clicks or stale speech.",
    safetyTitle: "Thoughtful help that stays quiet",
    safetyDesc:
      "Gives 3 quick suggestions on open and quiet drafts for copied errors—auto-quiets if ignored.",
    permissionsTitle: "4 permissions, encrypted locally",
    permissionsDesc:
      "Keys stay encrypted on your Mac and connect directly—no middleman.",
    trajectoriesTitle: "Smart pairing, 1-click replay",
    trajectoriesDesc:
      "Pair a fast helper model for screen checks and interrupts—faster feel, routine tasks one click away.",
  },
  localFirstSection: {
    heading: "Local-first, completely yours",
    body: "No locked cloud account or proprietary format. Memory, notes, skills, and keys stay on your Mac.",
    tabs: [
      {
        id: "memory",
        tab: "Memory & habits",
        title: "Learns how you work, readable anytime",
        subtitle:
          "Preferences and active context stay in plain text on your Mac. Corrections become quiet lessons for next time.",
        bullets: [
          "Manual and key lessons stay locked, never wiped",
          "Idle cleanup saves a backup first so you can undo",
        ],
        pathLabel: "Memory on your Mac",
        tree: [
          { path: "Profile & tone", note: "How to address and help you" },
          { path: "Long-term memory", note: "Ongoing tasks & facts", badge: "Locked" },
          { path: "Lessons learned", note: "Saved when you steer", badge: "Locked" },
          { path: "Backups & undo", note: "Snapshots before cleanup" },
        ],
        footerNote: "Plain text · Easy to edit, back up, or move",
      },
      {
        id: "knowledge",
        tab: "Notes & vault",
        title: "Organized notes plus read-only vault access",
        subtitle:
          "Compiles research into neat local notes and links your existing Obsidian or Notes folder read-only.",
        bullets: [
          "Your folders stay read-only—never modified",
          "Pulls only relevant snippets to keep costs low",
        ],
        pathLabel: "Your local knowledge",
        tree: [
          { path: "Topic index", note: "Clear and easy to browse" },
          { path: "Compiled notes", note: "Merged cleanly without clutter" },
          { path: "Temporary clips", note: "Archived after 30 days" },
          { path: "Obsidian / Notes folder", note: "Search only, never edited", badge: "Read-only" },
        ],
        footerNote: "Stays on your Mac · Plays nice with Obsidian",
      },
      {
        id: "ecosystem",
        tab: "Skills & tools",
        title: "Save repeated flows and import tools",
        subtitle:
          "Spots existing skills on your Mac and imports tools from Claude, Cursor, and more in one click.",
        bullets: [
          "Repeated tasks become reusable skills automatically",
          "Loads only what's needed—zero manual config copying",
        ],
        pathLabel: "Discovery & import",
        tree: [
          { path: "Shared skills folder", note: "Open, portable format" },
          { path: "Claude / Codex skills", note: "Reused as-is", badge: "Reuse" },
          { path: "Claude Desktop · Cursor", note: "1-click tool import", badge: "1-click" },
          { path: "Antigravity tools", note: "1-click tool import", badge: "1-click" },
        ],
        footerNote: "Open format · Set up once, use everywhere",
      },
      {
        id: "voice",
        tab: "Voice & privacy",
        title: "Audio stays local; keys stay locked",
        subtitle:
          "Offline speech runs on your Mac only when you choose. Keys stay encrypted locally with no middleman.",
        bullets: [
          "Bilingual & dialect voice that works offline on speakers",
          "Links free local models to keep sensitive work offline",
        ],
        pathLabel: "Your privacy boundary",
        tree: [
          { path: "Offline speech input", note: "Bilingual & dialects", badge: "Offline" },
          { path: "Natural playback", note: "Optional download" },
          { path: "Echo-free live call", note: "Interrupt on speakers" },
          { path: "Encrypted local vault", note: "Only your Mac unlocks", badge: "Locked" },
        ],
        footerNote: "No forced downloads · Audio and keys stay local",
      },
    ],
  },
  modelsSection: {
    heading: "20+ models & subscriptions",
    body: "Sign in with ChatGPT or Copilot, connect multi-model plans, or run free models locally.",
    allGroup: "All",
    globalGroup: "Global",
    gatewayGroup: "Plans",
    chinaGroup: "China plans",
    localGroup: "Local",
    capabilitiesLabel: "Can do",
    modelChoiceLabel: "Models",
    connectionLabel: "Sign-in",
    privacyNote: "Keys and sign-ins are encrypted right on your Mac and connect directly.",
  },
  closingSection: {
    heading: "Open source, built for Mac",
    body: "MIT licensed and built natively for macOS 14+.",
  },
  footer: {
    note: "Open-source, local-first desktop assistant for macOS.",
  },
};
