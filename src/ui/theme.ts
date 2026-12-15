export const THEME = {
  // Raycast-grade dark translucent smoked glass over native macOS hudWindow blur
  bgWindow: "rgba(15, 15, 18, 0.72)",
  bgFooter: "rgba(255, 255, 255, 0.03)",
  bgRowHover: "rgba(255, 255, 255, 0.075)",
  bgPillActive: "rgba(255, 255, 255, 0.13)",
  bgPillSubtle: "rgba(255, 255, 255, 0.065)",

  // Concentric radius tokens (window 16 = inset 8 + inner 8)
  radiusWindow: 16,
  radiusRow: 8,
  radiusControl: 7,

  // Razor-thin structural hairlines (0.5pt outer = 1 Retina px)
  borderWindow: "rgba(255, 255, 255, 0.13)",
  divider: "rgba(255, 255, 255, 0.085)",
  dividerSoft: "rgba(255, 255, 255, 0.05)",

  // Monochrome high-luxury ink hierarchy
  textPrimary: "#F5F5F7",
  textSecondary: "#A1A1AA",
  textMuted: "#71717A",
  textFaint: "#4B4B55",

  // Ghostty-matched unified typography
  font: "'Maple Mono NF CN', 'PingFang SC', Menlo, monospace",

  // High-contrast monochrome primary action
  ctaBg: "#F5F5F7",
  ctaBgHover: "#E4E4E7",
  ctaText: "#09090B",

  // Ultra-restrained semantic dots
  dotActive: "#F5F5F7",
  dotGuide: "#A1A1AA",
  emerald: "#34D399",
  amber: "#FBBF24",
  rose: "#F87171",
  roseBg: "rgba(248, 113, 113, 0.14)",
} as const;

export const TEXT_BASE = {
  fontFamily: THEME.font,
  fontSmoothing: "antialiased" as const,
} as const;

export const TRANSITION_FAST = {
  transitionProperty: "background-color, opacity",
  transitionDuration: "110ms" as const,
  transitionTimingFunction: "ease-out" as const,
} as const;
