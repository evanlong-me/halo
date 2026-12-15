export const THEME = {
  // Pure opaque matte obsidian — eliminates NSVisualEffectView transparent corner bleed
  bgWindow: "#0C0C0E",
  bgFooter: "#101013",
  bgRowHover: "rgba(255, 255, 255, 0.055)",
  bgPillActive: "rgba(255, 255, 255, 0.12)",
  bgPillSubtle: "rgba(255, 255, 255, 0.05)",

  // Razor-thin structural hairlines ONLY (0.5pt outer = 1 Retina px)
  borderWindow: "rgba(255, 255, 255, 0.09)",
  divider: "rgba(255, 255, 255, 0.075)",
  dividerSoft: "rgba(255, 255, 255, 0.045)",

  // Monochrome high-luxury ink hierarchy
  textPrimary: "#F4F4F5",
  textSecondary: "#9A9AA3",
  textMuted: "#63636D",
  textFaint: "#3F3F48",

  // Ghostty-matched unified typography (Maple Mono NF CN with clean macOS fallbacks)
  font: "'Maple Mono NF CN', 'PingFang SC', Menlo, monospace",

  // Signature monochrome high-contrast primary action
  ctaBg: "#F4F4F5",
  ctaBgHover: "#E4E4E7",
  ctaText: "#09090B",

  // Ultra-restrained semantic dots
  dotActive: "#F4F4F5",
  dotGuide: "#A1A1AA",
  emerald: "#34D399",
  amber: "#FBBF24",
  rose: "#F87171",
  roseBg: "rgba(248, 113, 113, 0.12)",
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
