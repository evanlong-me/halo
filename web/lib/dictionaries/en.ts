import type { Dictionary } from "./zh.ts";

export const en: Dictionary = {
  meta: {
    defaultTitle: "Halo · Your Native Mac Desktop Assistant",
    defaultDescription:
      "A calm, responsive native Mac assistant. Hold to speak a task or start a live voice call—Halo acts or guides right on screen. Join for priority macOS beta access; first 100 receive a single-use, never-expiring 50% universal voucher.",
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
    subheadline: "Hold to speak a task, or start a live voice call—Halo acts or guides right on screen.",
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
    body: "Hold to speak for quick actions or circle guides; start a live call to talk naturally while Halo sees your screen.",
    controlTab: "Push to talk",
    realtimeTab: "Live call",
    controlTitle: "Say it once—Halo acts or circles where to click",
    controlDesc:
      "A visible virtual cursor works smoothly alongside yours and types with your active input method—or draws gentle circles when you ask how.",
    controlPoints: [
      "Visible isolated cursor with selectable speed across apps, monitors & desktop phone windows",
      "Types using your active system input method, or draws click-through guiding circles",
      "Tracks clean steps, duration, and usage per task—replay recurring flows in one click",
    ],
    realtimeTitle: "Talk live while Halo sees your screen",
    realtimeDesc: "Tap one hotkey to talk naturally—when clicks or forms are needed, Halo steps in accurately.",
    realtimePoints: [
      "Understands your screen in real time with crisp, natural replies",
      "Interrupt anytime by voice or hotkey—you stay in control",
      "Acts on screen or circles elements right inside the call",
    ],
    guardCaption: "Press Esc to stop · Optional pause on mouse move",
  },
  bentoSection: {
    heading: "Quietly fast, always in control",
    body: "Lives in your menu bar, out of the way.",
    nativeTitle: "If it's on your screen, Halo can operate it",
    nativeDesc:
      "A visible isolated cursor and active input-method typing—no extensions, across web, Mac apps, monitors, and desktop phone windows.",
    safetyTitle: "Two hotkeys to speak, remembers your style",
    safetyDesc:
      "Hold Right Option to speak or press Option + Space for a live call, both customizable—with built-in memory, optional offline bilingual speech, and voiceprint lock.",
    permissionsTitle: "Just 4 permissions, kept across updates",
    permissionsDesc:
      "No browser extensions and clean separation between Agent and app settings. Subtle sound cues, light/dark glass, and automatic updates that keep your permissions intact.",
    trajectoriesTitle: "Clear usage, replay in one click",
    trajectoriesDesc:
      "Saves clean steps alongside per-task usage and duration so nothing is a mystery—rerun tax filings or routine forms in one click.",
  },
  modelsSection: {
    heading: "Direct to your models",
    body: "No subscription bundle. Use your own keys.",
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
    body: "Priority macOS beta invites by queue—first 100 receive a 50% universal voucher (single-use, never expires).",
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
