import { colorScheme, computed } from "nsh";

export interface ThemePalette {
  // Window & layered surfaces over native macOS hudWindow vibrancy
  bgWindow: string;
  bgFooter: string;
  bgRowHover: string;
  bgPillActive: string;
  bgPillSubtle: string;
  bgKeycap: string;
  bgSubtleSurface: string;
  bgCard: string;
  bgCardHover: string;
  bgPopup: string;

  // Concentric radius & unified control sizing tokens
  radiusWindow: number;
  radiusCard: number;
  radiusRow: number;
  radiusControl: number;
  controlHeight: number;
  controlHeightSm: number;
  inputHeight: number;
  segmentHeight: number;
  iconBtnSize: number;
  iconBtnSizeSm: number;
  keycapHeight: number;
  headerHeight: number;
  footerHeight: number;

  // Razor-thin structural hairlines
  borderWindow: string;
  divider: string;
  dividerSoft: string;
  progressTrack: string;
  progressFill: string;

  // Monochrome ink hierarchy
  textPrimary: string;
  textBody: string;
  textSecondary: string;
  textKeycap: string;
  textMuted: string;
  textFaint: string;

  // Typography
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

  // Restrained semantic dots, footer icon accents & destructive/error states
  dotActive: string;
  dotGuide: string;
  emerald: string;
  amber: string;
  rose: string;
  iconViolet: string;
  roseBg: string;
  roseBgHover: string;
  roseSurface: string;
}

const SHARED_METRICS = {
  radiusWindow: 16,
  radiusCard: 10,
  radiusRow: 8,
  radiusControl: 7,
  controlHeight: 28,
  controlHeightSm: 24,
  inputHeight: 30,
  segmentHeight: 30,
  iconBtnSize: 28,
  iconBtnSizeSm: 24,
  keycapHeight: 20,
  headerHeight: 44,
  footerHeight: 44,
  font: "'Maple Mono NF CN', 'PingFang SC', Menlo, monospace",
} as const;

export const DARK_THEME: ThemePalette = {
  ...SHARED_METRICS,

  bgWindow: "rgba(15, 15, 18, 0.76)",
  bgFooter: "rgba(255, 255, 255, 0.028)",
  bgRowHover: "rgba(255, 255, 255, 0.068)",
  bgPillActive: "rgba(255, 255, 255, 0.13)",
  bgPillSubtle: "rgba(255, 255, 255, 0.06)",
  bgKeycap: "rgba(255, 255, 255, 0.085)",
  bgSubtleSurface: "rgba(255, 255, 255, 0.028)",
  bgCard: "rgba(255, 255, 255, 0.032)",
  bgCardHover: "rgba(255, 255, 255, 0.06)",
  bgPopup: "rgba(22, 22, 26, 0.96)",

  borderWindow: "rgba(255, 255, 255, 0.13)",
  divider: "rgba(255, 255, 255, 0.085)",
  dividerSoft: "rgba(255, 255, 255, 0.05)",
  progressTrack: "rgba(255, 255, 255, 0.12)",
  progressFill: "#FFFFFF",

  textPrimary: "#F5F5F7",
  textBody: "#D4D4D8",
  textSecondary: "#A1A1AA",
  textKeycap: "#A1A1AA",
  textMuted: "#71717A",
  textFaint: "#52525B",

  ctaBg: "#F5F5F7",
  ctaBgHover: "#E4E4E7",
  ctaText: "#09090B",

  overlayBorder: "#FFFFFF",
  overlayFill: "rgba(255, 255, 255, 0.08)",
  overlayBadgeBg: "rgba(15, 15, 18, 0.90)",
  overlayBadgeBorder: "rgba(255, 255, 255, 0.14)",

  dotActive: "#F5F5F7",
  dotGuide: "#A1A1AA",
  emerald: "#34D399",
  amber: "#FBBF24",
  rose: "#F87171",
  iconViolet: "#A78BFA",
  roseBg: "rgba(248, 113, 113, 0.12)",
  roseBgHover: "rgba(248, 113, 113, 0.22)",
  roseSurface: "rgba(248, 113, 113, 0.07)",
};

export const LIGHT_THEME: ThemePalette = {
  ...SHARED_METRICS,

  bgWindow: "rgba(246, 246, 248, 0.74)",
  bgFooter: "rgba(0, 0, 0, 0.026)",
  bgRowHover: "rgba(0, 0, 0, 0.052)",
  bgPillActive: "rgba(0, 0, 0, 0.095)",
  bgPillSubtle: "rgba(0, 0, 0, 0.048)",
  bgKeycap: "rgba(0, 0, 0, 0.058)",
  bgSubtleSurface: "rgba(0, 0, 0, 0.026)",
  bgCard: "rgba(255, 255, 255, 0.56)",
  bgCardHover: "rgba(255, 255, 255, 0.80)",
  bgPopup: "rgba(248, 248, 250, 0.97)",

  borderWindow: "rgba(0, 0, 0, 0.11)",
  divider: "rgba(0, 0, 0, 0.08)",
  dividerSoft: "rgba(0, 0, 0, 0.05)",
  progressTrack: "rgba(0, 0, 0, 0.10)",
  progressFill: "#18181B",

  textPrimary: "#18181B",
  textBody: "#27272A",
  textSecondary: "#52525B",
  textKeycap: "#52525B",
  textMuted: "#71717A",
  textFaint: "#A1A1AA",

  ctaBg: "#18181B",
  ctaBgHover: "#27272A",
  ctaText: "#FAFAFA",

  overlayBorder: "#18181B",
  overlayFill: "rgba(24, 24, 27, 0.07)",
  overlayBadgeBg: "rgba(248, 248, 250, 0.94)",
  overlayBadgeBorder: "rgba(0, 0, 0, 0.12)",

  dotActive: "#18181B",
  dotGuide: "#71717A",
  emerald: "#059669",
  amber: "#D97706",
  rose: "#DC2626",
  iconViolet: "#7C3AED",
  roseBg: "rgba(220, 38, 38, 0.09)",
  roseBgHover: "rgba(220, 38, 38, 0.16)",
  roseSurface: "rgba(220, 38, 38, 0.06)",
};

export const theme = computed<ThemePalette>(() =>
  colorScheme() === "light" ? LIGHT_THEME : DARK_THEME,
);

export const THEME = SHARED_METRICS;

export const TEXT_BASE = {
  fontFamily: SHARED_METRICS.font,
  fontSmoothing: "antialiased" as const,
} as const;

// Native macOS system UI font (SF Pro + PingFang SC fallback) for crisp keycap glyphs (⌘ ⇧ ⌥ ⌃ ⎋)
export const TEXT_KBD = {
  fontSmoothing: "antialiased" as const,
} as const;

export const TRANSITION_FAST = {
  transitionProperty: "background-color, border-color, opacity",
  transitionDuration: "140ms" as const,
  transitionTimingFunction: "ease-out" as const,
} as const;

export const TRANSITION_SMOOTH = {
  transitionProperty: "transform, opacity, background-color, border-color",
  transitionDuration: "220ms" as const,
  transitionTimingFunction: "cubic-bezier(0.22, 1, 0.36, 1)" as const,
} as const;

export const TRANSITION_APPEARANCE = {
  transitionProperty: "background-color, border-color",
  transitionDuration: "240ms" as const,
  transitionTimingFunction: "ease-out" as const,
} as const;
