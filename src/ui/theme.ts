import { colorScheme, computed } from "nsh";

export interface ThemePalette {
  // Window & layered surfaces over native macOS hudWindow vibrancy
  bgWindow: string;
  bgFooter: string;
  bgRowHover: string;
  bgPillActive: string;
  bgPillSubtle: string;
  bgSubtleSurface: string;
  bgCard: string;
  bgCardHover: string;
  bgPopup: string;

  // Concentric radius tokens (window 16 = inset 8 + inner 8)
  radiusWindow: number;
  radiusRow: number;
  radiusControl: number;

  // Razor-thin structural hairlines (0.5pt outer = 1 Retina px)
  borderWindow: string;
  divider: string;
  dividerSoft: string;
  progressTrack: string;

  // Monochrome high-luxury ink hierarchy
  textPrimary: string;
  textBody: string;
  textSecondary: string;
  textMuted: string;
  textFaint: string;

  // Ghostty-matched unified typography
  font: string;

  // High-contrast monochrome primary action
  ctaBg: string;
  ctaBgHover: string;
  ctaText: string;

  // Overlay annotations (Guide mode)
  overlayBorder: string;
  overlayFill: string;
  overlayBadgeBg: string;
  overlayBadgeBorder: string;

  // Signature cursor accent & semantic accents
  accent: string;
  accentSoft: string;
  accentBorder: string;
  sky: string;
  skySoft: string;
  violet: string;
  violetSoft: string;

  // Ultra-restrained semantic dots & states
  dotActive: string;
  dotGuide: string;
  emerald: string;
  emeraldSoft: string;
  amber: string;
  amberSoft: string;
  rose: string;
  roseBg: string;
  roseBgHover: string;
  roseSurface: string;
}

const SHARED_METRICS = {
  radiusWindow: 16,
  radiusRow: 8,
  radiusControl: 7,
  font: "'Maple Mono NF CN', 'PingFang SC', Menlo, monospace",
} as const;

export const DARK_THEME: ThemePalette = {
  ...SHARED_METRICS,

  // Raycast Dark: smoked translucent obsidian glass over native dark hudWindow blur
  bgWindow: "rgba(15, 15, 18, 0.72)",
  bgFooter: "rgba(255, 255, 255, 0.03)",
  bgRowHover: "rgba(255, 255, 255, 0.075)",
  bgPillActive: "rgba(255, 255, 255, 0.13)",
  bgPillSubtle: "rgba(255, 255, 255, 0.065)",
  bgSubtleSurface: "rgba(255, 255, 255, 0.025)",
  bgCard: "rgba(255, 255, 255, 0.042)",
  bgCardHover: "rgba(255, 255, 255, 0.072)",
  bgPopup: "rgba(22, 22, 26, 0.96)",

  borderWindow: "rgba(255, 255, 255, 0.13)",
  divider: "rgba(255, 255, 255, 0.085)",
  dividerSoft: "rgba(255, 255, 255, 0.05)",
  progressTrack: "rgba(255, 255, 255, 0.10)",

  textPrimary: "#F5F5F7",
  textBody: "#D4D4D8",
  textSecondary: "#A1A1AA",
  textMuted: "#71717A",
  textFaint: "#4B4B55",

  ctaBg: "#F5F5F7",
  ctaBgHover: "#E4E4E7",
  ctaText: "#09090B",

  overlayBorder: "#FFFFFF",
  overlayFill: "rgba(255, 255, 255, 0.08)",
  overlayBadgeBg: "rgba(15, 15, 18, 0.90)",
  overlayBadgeBorder: "rgba(255, 255, 255, 0.14)",

  accent: "#FF6B42",
  accentSoft: "rgba(255, 107, 66, 0.14)",
  accentBorder: "rgba(255, 107, 66, 0.34)",
  sky: "#38BDF8",
  skySoft: "rgba(56, 189, 248, 0.14)",
  violet: "#A78BFA",
  violetSoft: "rgba(167, 139, 250, 0.15)",

  dotActive: "#F5F5F7",
  dotGuide: "#A1A1AA",
  emerald: "#34D399",
  emeraldSoft: "rgba(52, 211, 153, 0.14)",
  amber: "#FBBF24",
  amberSoft: "rgba(251, 191, 36, 0.15)",
  rose: "#F87171",
  roseBg: "rgba(248, 113, 113, 0.14)",
  roseBgHover: "rgba(248, 113, 113, 0.24)",
  roseSurface: "rgba(248, 113, 113, 0.08)",
};

export const LIGHT_THEME: ThemePalette = {
  ...SHARED_METRICS,

  // Raycast Light: bright airy frosted alabaster glass over native light hudWindow blur
  bgWindow: "rgba(246, 246, 248, 0.66)",
  bgFooter: "rgba(0, 0, 0, 0.032)",
  bgRowHover: "rgba(0, 0, 0, 0.058)",
  bgPillActive: "rgba(0, 0, 0, 0.10)",
  bgPillSubtle: "rgba(0, 0, 0, 0.052)",
  bgSubtleSurface: "rgba(0, 0, 0, 0.028)",
  bgCard: "rgba(255, 255, 255, 0.62)",
  bgCardHover: "rgba(255, 255, 255, 0.86)",
  bgPopup: "rgba(248, 248, 250, 0.96)",

  borderWindow: "rgba(0, 0, 0, 0.11)",
  divider: "rgba(0, 0, 0, 0.085)",
  dividerSoft: "rgba(0, 0, 0, 0.052)",
  progressTrack: "rgba(0, 0, 0, 0.10)",

  textPrimary: "#18181B",
  textBody: "#27272A",
  textSecondary: "#52525B",
  textMuted: "#71717A",
  textFaint: "#A1A1AA",

  ctaBg: "#18181B",
  ctaBgHover: "#27272A",
  ctaText: "#FAFAFA",

  overlayBorder: "#18181B",
  overlayFill: "rgba(24, 24, 27, 0.07)",
  overlayBadgeBg: "rgba(248, 248, 250, 0.94)",
  overlayBadgeBorder: "rgba(0, 0, 0, 0.12)",

  accent: "#E85024",
  accentSoft: "rgba(232, 80, 36, 0.11)",
  accentBorder: "rgba(232, 80, 36, 0.28)",
  sky: "#0284C7",
  skySoft: "rgba(2, 132, 199, 0.11)",
  violet: "#7C3AED",
  violetSoft: "rgba(124, 58, 237, 0.11)",

  dotActive: "#18181B",
  dotGuide: "#71717A",
  emerald: "#059669",
  emeraldSoft: "rgba(5, 150, 105, 0.11)",
  amber: "#D97706",
  amberSoft: "rgba(217, 119, 6, 0.12)",
  rose: "#DC2626",
  roseBg: "rgba(220, 38, 38, 0.10)",
  roseBgHover: "rgba(220, 38, 38, 0.17)",
  roseSurface: "rgba(220, 38, 38, 0.07)",
};

export const isLightMode = computed(() => colorScheme() === "light");
export const theme = computed<ThemePalette>(() =>
  colorScheme() === "light" ? LIGHT_THEME : DARK_THEME,
);

// Non-color static tokens (radii & font) remain constant across appearances
export const THEME = SHARED_METRICS;

export const TEXT_BASE = {
  fontFamily: SHARED_METRICS.font,
  fontSmoothing: "antialiased" as const,
} as const;

export const TRANSITION_FAST = {
  transitionProperty: "background-color, opacity",
  transitionDuration: "110ms" as const,
  transitionTimingFunction: "ease-out" as const,
} as const;

export const TRANSITION_APPEARANCE = {
  transitionProperty: "background-color, border-color",
  transitionDuration: "260ms" as const,
  transitionTimingFunction: "ease-out" as const,
} as const;
