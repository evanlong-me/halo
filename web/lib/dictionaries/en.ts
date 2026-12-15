import type { Dictionary } from "./zh.ts";

export const en: Dictionary = {
  meta: {
    defaultTitle: "Halo · Native macOS Desktop Control and Visual Guide Agent",
    defaultDescription:
      "A native AppKit floating command bar and click-through visual overlay for macOS. Reads your screen, operates apps, and connects directly with your own API keys.",
    ogAlt: "Halo native macOS desktop control and visual guide agent",
  },
  nav: {
    modes: "Dual modes",
    architecture: "Native craft",
    models: "BYOK models",
    joinWaitlist: "Join waitlist",
    seedPass: "Seed pass active",
  },
  hero: {
    headline: "Your Mac, commanded in one line",
    subheadline:
      "A native AppKit command bar and visual overlay for macOS. Reads your screen, operates apps, and runs with your own API keys.",
    emailPlaceholder: "Enter your email for early macOS access",
    submitLabel: "Join waitlist",
    submittingLabel: "Sending code…",
    earlyBirdTitle: "First 100 seed users lock 50% off their first purchase at launch",
    earlyBirdRemaining: (filled, remaining) =>
      `${filled} / 100 claimed · ${remaining} early-bird spots left`,
    earlyBirdFull: (total) =>
      `First 100 early-bird spots claimed · ${total} total on waitlist`,
    platformNote: "macOS 14+ · Native Rust and AppKit · Local BYOK",
    shortcutHint: "Summon anywhere with ⌃Space",
  },
  demo: {
    inputPlaceholder: "Type a command to launch an agent…",
    modeControl: "Control",
    modeGuide: "Guide",
    footerPermissions: "Permissions 5/5",
    footerSettings: "Settings",
    scenarios: [
      {
        id: "control",
        label: "Organize desktop",
        command: "Archive desktop screenshots by month and report top power consumers",
        mode: "control",
        hint: "Automation",
        status: "Move mouse to reclaim control · Esc to stop",
        steps: [
          {
            kind: "tool",
            title: "capture_screen · Inspect main display and window stack",
            detail: "Found 14 loose desktop screenshots and 3 high-energy processes",
          },
          {
            kind: "tool",
            title: "run_shell · Archive files into ~/Desktop/Screenshots/2026-12",
            detail: "Moved 14 files safely with zero filename collisions",
          },
          {
            kind: "assistant",
            title:
              "Archived 14 screenshots into 2026-12. Top energy consumers right now are Xcode Indexer (41% CPU) and Chrome Renderer (18% CPU).",
          },
        ],
      },
      {
        id: "guide",
        label: "Visual overlay",
        command: "Show me where to enable Screen Recording in System Settings without clicking",
        mode: "guide",
        hint: "Guide",
        status: "Read-only vision and overlay annotations",
        steps: [
          {
            kind: "tool",
            title: "inspect_accessibility_tree · Locate System Settings window",
            detail: "Resolved coordinates for Privacy & Security > Screen Recording toggle",
          },
          {
            kind: "tool",
            title: "overlay_highlight · Render click-through ring and step label",
            detail: "Transparent overlay is active; click directly through to the switch",
          },
        ],
        overlayCallout: {
          targetApp: "System Settings · Privacy & Security",
          targetTitle: "Halo.app",
          stepLabel: "Step 1: Toggle Screen Recording on",
          ringCaption: "Click-through screen overlay",
        },
      },
      {
        id: "trajectory",
        label: "Trajectories",
        command: "Resume my release checklist trajectory and verify core macOS permissions",
        mode: "control",
        hint: "Sessions",
        status: "Resumed local trajectory · 12 memories compacted",
        steps: [
          {
            kind: "tool",
            title: "load_trajectory · Restore Release Checklist session",
            detail: "18 steps recorded · Earlier frames compacted into crisp action summary",
          },
          {
            kind: "tool",
            title: "check_macos_permissions · Verify 5 core TCC grants",
            detail: "Accessibility, Screen Recording, Automation, AppleEvents, Clipboard ready",
          },
          {
            kind: "assistant",
            title: "Context and core macOS permissions are ready. Proceed whenever you are.",
          },
        ],
      },
    ],
  },
  modesSection: {
    heading: "Take the wheel, or simply point the way",
    body: "Not every task belongs to automated clicks. Halo gives you two explicit modes inside one native panel, switchable with a single click.",
    controlTab: "Control mode",
    guideTab: "Guide mode",
    controlTitle: "See the screen and finish the job end to end",
    controlDesc:
      "Combines screen vision, the macOS Accessibility tree, native pointer and keyboard input, AppleScript, and zsh to execute multi-app workflows.",
    controlPoints: [
      "Move your physical mouse and Halo pauses immediately to yield control",
      "Press Esc at any millisecond for an instant hardware-level stop",
      "Every tool call and shell command is logged step by step",
    ],
    guideTitle: "Keep your cursor yours while Halo highlights the path",
    guideDesc:
      "Draws floating highlight rings and step callouts over any macOS window using a click-through overlay layer, ideal for sensitive settings or unfamiliar apps.",
    guidePoints: [
      "Strictly read-only screen observation with zero synthetic mouse or key events",
      "Overlay passes every pointer event straight through to the app underneath",
      "Updates visual annotations dynamically as you complete each step",
    ],
    guardCaption: "Mouse takeover guard active · Move pointer to pause",
  },
  bentoSection: {
    heading: "Built native for macOS speed",
    body: "No bundled browser shell. Built with Native Shell (TSX and Rust) directly on AppKit and CoreGraphics, Halo stays tucked in your menu bar until called.",
    nativeTitle: "Borderless hudWindow vibrancy",
    nativeDesc:
      "True macOS translucent material, continuous corner curvature, and accessory mode with zero Dock clutter. Wake with Ctrl+Space and dismiss on blur.",
    safetyTitle: "Physical takeover guard and Esc stop",
    safetyDesc:
      "A dedicated Rust cursor daemon watches for real user movement. Touch your trackpad or press Esc and execution halts immediately.",
    permissionsTitle: "Built-in macOS permissions center",
    permissionsDesc:
      "Live status checks for Accessibility, Screen Recording, and Automation, with one-click prompts and direct deep-links into System Settings.",
    trajectoriesTitle: "Persistent trajectories with compaction",
    trajectoriesDesc:
      "Every run stays on disk as a resumable agent session. Long workflows compact older steps automatically so context stays sharp.",
  },
  modelsSection: {
    heading: "Bring your own key, direct to any model",
    body: "No locked subscription and no middleman proxy. Plug in your own API keys and switch freely across global frontier models, Chinese vision models, or local Ollama.",
    globalGroup: "Global frontier",
    chinaGroup: "China vision",
    localGroup: "Local & custom",
    protocolLabel: "Protocol",
    defaultModelLabel: "Default vision model",
    endpointLabel: "Direct endpoint",
    privacyNote:
      "Your API keys stay in local macOS storage and connect straight from your Mac to each provider.",
  },
  closingSection: {
    heading: "Be among the first to run Halo",
    body: "We are onboarding early macOS power users in small seed waves. Verify your email now to lock your place in line.",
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
    passTitle: (pos) => `Seed pass ${pos} locked`,
    passEarlyBirdNote: "First 100 pioneer perk · 50% off your first purchase at launch",
    passSubtitle: (maskedEmail) =>
      `Verified as ${maskedEmail}. Your macOS build invite will arrive directly at this address.`,
    profilePrompt:
      "Optionally share your main workflow and preferred provider so we prioritize your setup:",
    workflowLabel: "Primary workflow",
    providerLabel: "Preferred provider",
    providerAny: "No preference",
    saveProfile: "Save preferences",
    savedProfile: "Preferences saved",
    leaveWaitlist: "Leave waitlist",
    workflows: {
      general: "Everyday productivity & cleanup",
      dev: "Engineering, terminal & release ops",
      research: "Research & screen summarization",
      automation: "Cross-app batch automation",
      design: "Design & operations workflows",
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
    note: "Halo · Native macOS desktop control and visual guide agent",
  },
};
