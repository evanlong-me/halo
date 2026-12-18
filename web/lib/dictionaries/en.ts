import type { Dictionary } from "./zh.ts";

export const en: Dictionary = {
  meta: {
    defaultTitle: "Halo · Your Native Mac Desktop Assistant",
    defaultDescription:
      "A calm, responsive Mac assistant. Hold to speak a task or start a live call—Halo acts or guides on screen. First 100 waitlist members get a never-expiring 50% voucher.",
    ogAlt: "Halo native Mac desktop assistant",
  },
  nav: {
    modes: "How it works",
    architecture: "Experience",
    models: "Models",
    joinWaitlist: "Join waitlist",
    seedPass: "Early access active",
  },
  hero: {
    headline: "Your Mac, in one line",
    subheadline: "Hold to speak a task, or start a live call—Halo acts or guides on screen.",
    emailPlaceholder: "Enter email for beta access",
    submitLabel: "Join waitlist",
    submittingLabel: "Sending…",
    earlyBirdTitle: "Priority beta · First 100 get a 50% universal voucher",
    earlyBirdRemaining: (filled, remaining) =>
      `${filled} / 100 claimed · ${remaining} left`,
    earlyBirdFull: (total) => `First 100 claimed · ${total} waiting`,
    platformNote: "macOS 14+ · Own keys",
  },
  modesSection: {
    heading: "Two ways to talk, one assistant",
    body: "Hold to speak for quick tasks, or start a live call to work together.",
    controlTab: "Push to talk",
    realtimeTab: "Live call",
    controlTitle: "Say it once—Halo acts or circles where to click",
    controlDesc: "A visible cursor acts smoothly and types with your current input method.",
    controlPoints: [
      "Visible cursor with zero-delay motion across apps, displays & phone windows",
      "Local bilingual & dialect voice; draws soft circles when you ask where",
      "Speaks a concise summary and logs steps & usage for 1-click replay",
    ],
    realtimeTitle: "Talk live while Halo sees and acts",
    realtimeDesc: "Tap one key to talk naturally—every model you connect works live.",
    realtimePoints: [
      "Sees your screen in real time with natural local voices",
      "Talks smoothly while acting—interrupt, steer, or stop anytime",
      "Clicks, fills forms, circles targets, or opens a visual board on cue",
    ],
    guardCaption: "Press ⎋ to stop · Optional pause on mouse move",
  },
  bentoSection: {
    heading: "Quietly fast, always in control",
    body: "Lives in your menu bar, out of the way.",
    nativeTitle: "Acts on screen, or explains on a board",
    nativeDesc:
      "No extensions—works across web, apps, displays, and phone windows, or opens a floating board with callouts to compare and explain.",
    safetyTitle: "Local voice, memory, quiet help",
    safetyDesc:
      "Offline voice handles English, Chinese, and dialects; remembers your habits and notes with gentle suggestions that never steal focus.",
    permissionsTitle: "Just 4 permissions, kept on update",
    permissionsDesc:
      "No browser extensions; connects to your tools and local notes when needed, and keeps all permissions intact across updates.",
    trajectoriesTitle: "Clear usage, 1-click replay",
    trajectoriesDesc:
      "Tracks steps, duration, and usage with spoken summaries—rerun tax filings or forms in one click.",
  },
  modelsSection: {
    heading: "Direct to your models",
    body: "No subscription bundle. Use your own keys—every provider supports screen actions and live calls.",
    globalGroup: "Global",
    chinaGroup: "China",
    localGroup: "Local",
    capabilitiesLabel: "Capabilities",
    modelChoiceLabel: "Model choice",
    connectionLabel: "Connection",
    privacyNote: "Keys stay on your Mac and connect straight to each provider.",
  },
  closingSection: {
    heading: "Reserve priority beta",
    body: "Priority macOS beta invites by queue—first 100 get a never-expiring 50% universal voucher.",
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
      generic: "Something went wrong. Please try again.",
    },
  },
  footer: {
    note: "Halo · Your native desktop assistant for Mac.",
  },
};
