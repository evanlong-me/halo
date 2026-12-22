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
      "Voice, memory, and keys stay right on your Mac. Live screen awareness—hold to speak or talk live while Halo gets it done.",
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
    body: "Lives in your menu bar with no browser extensions—every step is visible, easy to pause, and reversible.",
    nativeTitle: "Sees live, never clicks blind",
    nativeDesc:
      "No clunky snapshots or guesswork. When a page loads, a popup appears, or you switch windows, Halo waits a beat to look again instead of clicking or talking over the old screen.",
    safetyTitle: "Thoughtful help that stays quiet",
    safetyDesc:
      "Opens with 3 quick suggestions tailored to your current app. Quietly preps drafts for copied errors or long foreign text—backs off if ignored and clears itself automatically.",
    permissionsTitle: "4 permissions & encrypted local storage",
    permissionsDesc:
      "No browser extensions. Keys and sign-ins stay encrypted right on your Mac, connect directly to providers, and every system permission stays intact after updates.",
    trajectoriesTitle: "Smart pairing, clear usage, 1-click replay",
    trajectoriesDesc:
      "Optionally pair a lighter helper model to watch screen shifts and interrupts—faster feel, lower bill. Usage is logged clearly and routine tasks replay in one click.",
  },
  localFirstSection: {
    heading: "Local-first, completely yours",
    body: "No locked cloud account, no proprietary format. Your memory, notes, skills, and keys stay right on your Mac—easy to inspect, edit, or take with you.",
    tabs: [
      {
        id: "memory",
        tab: "Memory & habits",
        title: "Learns how you work, readable anytime",
        subtitle:
          "Your name, preferences, and active context live in plain text on your own Mac. Whenever you correct Halo or take over the mouse, it quietly notes the lesson for next time.",
        bullets: [
          "Recalls what matters by time and importance without rambling",
          "Pinned, manual, and lesson memories are locked so they are never wiped",
          "Tidies itself up while your Mac is idle, always saving a backup first",
        ],
        pathLabel: "Memory on your Mac",
        tree: [
          { path: "Profile & preferences", note: "How to address and help you" },
          { path: "Tone & boundaries", note: "Your style and what to avoid" },
          { path: "Long-term memory", note: "Ongoing projects & key facts", badge: "Locked" },
          { path: "Lessons from corrections", note: "Saved when you steer or pause", badge: "Locked" },
          { path: "Backups & undo", note: "Snapshots before any cleanup" },
        ],
        footerNote: "Plain text · Easy to inspect, edit, and back up",
      },
      {
        id: "knowledge",
        tab: "Notes & vault",
        title: "Auto-organized notes plus read-only vault access",
        subtitle:
          "Halo saves useful research into neat local notes and can connect to your existing Obsidian vault or notes folder strictly read-only.",
        bullets: [
          "Builds a clean index that opens smoothly in Obsidian or any text editor",
          "Your own folders stay strictly read-only—Halo reads without touching files",
          "Pulls only the relevant snippets when needed, saving tokens and cost",
        ],
        pathLabel: "Your local knowledge",
        tree: [
          { path: "Topic index", note: "Organized and easy to browse" },
          { path: "Compiled topic notes", note: "Updates cleanly without clutter" },
          { path: "Temporary web clips", note: "Archived gently after 30 days" },
          { path: "Your Obsidian / Notes folder", note: "Search only, never modified", badge: "Read-only" },
        ],
        footerNote: "Stays on your Mac · Plays nice with Obsidian",
      },
      {
        id: "ecosystem",
        tab: "Skills & tools",
        title: "Save repeated flows and import existing tools",
        subtitle:
          "No need to start from scratch. Halo recognizes existing skills on your Mac and imports tools you already set up in Claude, Cursor, and more in one click.",
        bullets: [
          "Turns repeated workflows into reusable skills automatically",
          "Loads only what the current task needs—clean and economical",
          "Brings over local and cloud tools without manual config copying",
        ],
        pathLabel: "Discovery & 1-click import",
        tree: [
          { path: "Shared skills folder", note: "Open, portable skill format" },
          { path: "Claude / Codex skills", note: "Recognized and reused as-is", badge: "Reuse" },
          { path: "Claude Desktop · Cursor", note: "Import tools in 1 click" },
          { path: "Antigravity tools", note: "Import tools in 1 click", badge: "1-click" },
          { path: "Unified config file", note: "Standard readable format" },
        ],
        footerNote: "Open format · Set up once, use everywhere",
      },
      {
        id: "voice",
        tab: "Voice & privacy",
        title: "Audio never leaves; keys stay locked on your Mac",
        subtitle:
          "Offline speech downloads only if you choose, running entirely on your Mac. Keys and sign-ins are encrypted locally and never pass through a middleman.",
        bullets: [
          "Offline bilingual & dialect voice that works even without internet",
          "Built-in echo cancellation so you can talk on speakers and cut in",
          "Connects directly to free local models to keep sensitive work completely offline",
        ],
        pathLabel: "Your privacy boundary",
        tree: [
          { path: "Offline speech recognition", note: "Bilingual & dialects · Local", badge: "Offline" },
          { path: "Natural voice playback", note: "Optional on-demand download" },
          { path: "Echo-free live call", note: "Interrupt easily on speakers" },
          { path: "Encrypted local vault", note: "Only your Mac can unlock", badge: "Encrypted" },
          { path: "Free local model link", note: "No key needed, works offline" },
        ],
        footerNote: "No forced downloads · Audio and keys stay local",
      },
    ],
    pillars: [
      {
        index: "01",
        title: "Zero lock-in",
        desc: "Memory, notes, skills, and settings are plain text you can move, edit, or back up anytime.",
      },
      {
        index: "02",
        title: "Locked & reversible",
        desc: "Important lessons and existing notes stay protected, with backups saved before every cleanup.",
      },
      {
        index: "03",
        title: "Direct & offline-ready",
        desc: "No proxy in the middle. Pair free local models with offline voice to keep sensitive work on your Mac.",
      },
    ],
  },
  modelsSection: {
    heading: "20+ models & subscriptions",
    body: "More than API keys—sign in with your ChatGPT or Copilot plan, connect multi-model and regional plans, or run free models locally.",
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
