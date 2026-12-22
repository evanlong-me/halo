import type { Dictionary } from "./zh.ts";

export const en: Dictionary = {
  meta: {
    defaultTitle: "Halo · Local-First Native Mac Desktop Assistant",
    defaultDescription:
      "Built for macOS 14+. Voice, memory, notes, and keys stay right on your Mac—live screen awareness, offline bilingual & dialect voice, read-only notes mounting, 1-click tool import, and direct support for 20+ models and subscriptions.",
    ogAlt: "Halo local-first native Mac desktop assistant",
  },
  nav: {
    modes: "How it works",
    architecture: "Experience",
    localFirst: "Local-first",
    models: "Models",
    joinWaitlist: "Join waitlist",
    seedPass: "Early access active",
  },
  hero: {
    headline: "Your Mac, in one line",
    subheadline:
      "Voice, memory, and keys stay on your Mac. Live screen awareness—hold to speak or talk live, and Halo gets it done.",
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
      "Keys stay encrypted on your Mac and connect directly; permissions remain intact after updates.",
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
    pillars: [
      {
        index: "01",
        title: "Zero lock-in",
        desc: "Memory, notes, and skills are plain text you can move anywhere.",
      },
      {
        index: "02",
        title: "Locked & reversible",
        desc: "Key lessons stay protected with backups before every cleanup.",
      },
      {
        index: "03",
        title: "Direct & offline-ready",
        desc: "No proxy in the middle; pair local models with offline voice.",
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
    decisionNoteTitle: "Optional: pair a fast helper model",
    decisionNoteBody:
      "Let your main model handle the big thinking while a fast, low-cost helper watches screen changes and interrupts—quicker feel, lower monthly bill.",
    privacyNote: "Keys and sign-ins are encrypted right on your Mac and connect directly.",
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
