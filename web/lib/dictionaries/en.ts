import type { Dictionary } from "./zh.ts";

export const en: Dictionary = {
  meta: {
    defaultTitle: "Halo · Your Native Mac Desktop Assistant",
    defaultDescription:
      "Hold to speak or talk live—Halo sees your screen and handles it on macOS 14+. First 100 waitlist members get a never-expiring 50% voucher.",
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
    subheadline: "Hold to speak or talk live—Halo sees your screen and handles it.",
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
    body: "Hold to speak a task, or talk live while Halo acts.",
    controlTab: "Push to talk",
    realtimeTab: "Live call",
    controlTitle: "Say it once, watch it happen",
    controlDesc: "A visible cursor that acts smoothly with your current input method.",
    controlPoints: [
      "Visible cursor across web, Mac apps, displays & phone windows",
      "Draws circles, arrows, and handwritten callouts right on screen",
      "Speaks a brief summary and replays routine flows in 1 click",
    ],
    realtimeTitle: "Talk live while Halo sees and acts",
    realtimeDesc: "One key to talk—works live with any connected model.",
    realtimePoints: [
      "Sees your screen in real time with offline bilingual & dialect voice",
      "Talks while acting—interrupt, steer, or stop anytime",
      "Clicks, fills forms, and marks up the screen seamlessly",
    ],
    guardCaption: "⎋ to stop · Move mouse to pause",
  },
  bentoSection: {
    heading: "Light, fast, always yours",
    body: "Lives in your menu bar, out of the way.",
    nativeTitle: "Acts, circles, and writes on screen",
    nativeDesc:
      "No extensions—works across web, apps, displays, and phone windows, with direct on-screen markups.",
    safetyTitle: "Local voice, quiet memory",
    safetyDesc:
      "Offline bilingual & dialect voice; long-term memory and notes stay on your Mac.",
    permissionsTitle: "4 permissions, kept on update",
    permissionsDesc:
      "No browser extensions; automatic updates keep every system permission intact.",
    trajectoriesTitle: "Clear usage, 1-click replay",
    trajectoriesDesc:
      "Logs steps and usage so routine flows replay in one click.",
  },
  modelsSection: {
    heading: "Direct to your models",
    body: "Bring your own keys—every provider supports screen actions and live calls.",
    globalGroup: "Global",
    chinaGroup: "China",
    localGroup: "Local",
    capabilitiesLabel: "Capabilities",
    modelChoiceLabel: "Model choice",
    connectionLabel: "Connection",
    privacyNote: "Keys stay on your Mac and connect directly.",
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
    note: "Halo · Your native desktop assistant for Mac.",
  },
};
