export type PreflightStatus = "pass" | "warn" | "fail";

export interface MacOsPreflightInput {
  userAgent: string;
  platform: string;
  maxTouchPoints?: number;
  uaDataPlatform?: string | null;
  uaDataArchitecture?: string | null;
  uaDataPlatformVersion?: string | null;
  webglRenderer?: string | null;
}

export interface MacOsPreflightReport {
  isMacOs: boolean;
  chip: "apple_silicon" | "intel" | "unknown";
  detectedMacosVersion: string | null;
  osCheck: PreflightStatus;
  chipCheck: PreflightStatus;
  versionCheck: PreflightStatus;
  canDownloadDirectly: boolean;
  needsManualOverride: boolean;
}

export function parseMajorMacosVersion(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const match = raw.trim().match(/^(\d+)(?:\.(\d+))?/);
  if (!match) return null;
  const major = Number.parseInt(match[1]!, 10);
  return Number.isFinite(major) ? major : null;
}

export function evaluateMacOsPreflight(
  input: MacOsPreflightInput,
  minMajorVersion = 14,
): MacOsPreflightReport {
  const ua = input.userAgent || "";
  const platform = (input.platform || "").toLowerCase();
  const uaPlatform = (input.uaDataPlatform || "").toLowerCase();
  const touchPoints = Number(input.maxTouchPoints ?? 0);

  // iPadOS reports "MacIntel" with maxTouchPoints > 1 in Safari.
  const isTouchIos =
    /iPhone|iPad|iPod/i.test(ua) || (platform.includes("mac") && touchPoints > 1);
  const isMacOs =
    !isTouchIos &&
    (uaPlatform === "macos" ||
      platform.includes("mac") ||
      (/Macintosh|Mac OS X/i.test(ua) && !/Windows|Android|Linux/i.test(ua)));

  if (!isMacOs) {
    return {
      isMacOs: false,
      chip: "unknown",
      detectedMacosVersion: null,
      osCheck: "fail",
      chipCheck: "warn",
      versionCheck: "warn",
      canDownloadDirectly: false,
      needsManualOverride: true,
    };
  }

  // Chip architecture detection:
  // 1. Chromium User-Agent Client Hints (`architecture`: "arm" vs "x86")
  // 2. WebGL unmasked renderer ("Apple M1/M2/M3/M4" or "Apple GPU" vs "Intel" / "AMD")
  const archHint = (input.uaDataArchitecture || "").toLowerCase();
  const renderer = (input.webglRenderer || "").toLowerCase();
  let chip: "apple_silicon" | "intel" | "unknown" = "unknown";

  if (archHint.includes("arm")) {
    chip = "apple_silicon";
  } else if (archHint.includes("x86")) {
    chip = "intel";
  } else if (/apple\s*(m\d|gpu)/i.test(renderer)) {
    chip = "apple_silicon";
  } else if (/intel|amd|radeon|nvidia/i.test(renderer)) {
    chip = "intel";
  }

  // macOS version detection:
  // Chromium exposes real version via uaDataPlatformVersion ("14.6.1", "15.2.0").
  // Safari freezes UA at "Mac OS X 10_15_7", so ignore frozen 10.15.x and mark as warn (confirm manually).
  let detectedMacosVersion: string | null = null;
  let versionCheck: PreflightStatus = "warn";

  const highEntropyMajor = parseMajorMacosVersion(input.uaDataPlatformVersion);
  if (highEntropyMajor !== null && highEntropyMajor >= 11) {
    detectedMacosVersion = input.uaDataPlatformVersion!.trim();
    versionCheck = highEntropyMajor >= minMajorVersion ? "pass" : "fail";
  } else {
    const uaMatch = ua.match(/Mac OS X (\d+)[_.](\d+)(?:[_.](\d+))?/i);
    if (uaMatch) {
      const maj = Number.parseInt(uaMatch[1]!, 10);
      const min = Number.parseInt(uaMatch[2]!, 10);
      if (maj >= 11) {
        detectedMacosVersion = `${maj}.${min}${uaMatch[3] ? `.${uaMatch[3]}` : ""}`;
        versionCheck = maj >= minMajorVersion ? "pass" : "fail";
      } else if (maj === 10 && min < 15) {
        detectedMacosVersion = `${maj}.${min}`;
        versionCheck = "fail";
      }
    }
  }

  const chipCheck: PreflightStatus =
    chip === "apple_silicon" ? "pass" : chip === "intel" ? "fail" : "warn";

  const hasHardFailure = chipCheck === "fail" || versionCheck === "fail";
  return {
    isMacOs: true,
    chip,
    detectedMacosVersion,
    osCheck: "pass",
    chipCheck,
    versionCheck,
    canDownloadDirectly: !hasHardFailure,
    needsManualOverride: hasHardFailure,
  };
}

/**
 * Runs live browser environment detection (macOS, Apple Silicon via Client Hints + WebGL, OS version).
 */
export async function detectBrowserMacOsPreflight(
  minMajorVersion = 14,
): Promise<MacOsPreflightReport> {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return {
      isMacOs: false,
      chip: "unknown",
      detectedMacosVersion: null,
      osCheck: "warn",
      chipCheck: "warn",
      versionCheck: "warn",
      canDownloadDirectly: false,
      needsManualOverride: true,
    };
  }

  let uaDataPlatform: string | null = null;
  let uaDataArchitecture: string | null = null;
  let uaDataPlatformVersion: string | null = null;

  try {
    const nav = navigator as Navigator & {
      userAgentData?: {
        platform?: string;
        getHighEntropyValues?: (
          hints: string[],
        ) => Promise<{ architecture?: string; platformVersion?: string; platform?: string }>;
      };
    };
    uaDataPlatform = nav.userAgentData?.platform ?? null;
    if (typeof nav.userAgentData?.getHighEntropyValues === "function") {
      const hints = await nav.userAgentData.getHighEntropyValues([
        "architecture",
        "platformVersion",
        "platform",
      ]);
      uaDataArchitecture = hints.architecture ?? null;
      uaDataPlatformVersion = hints.platformVersion ?? null;
      if (hints.platform) uaDataPlatform = hints.platform;
    }
  } catch {
    // Ignore Client Hints errors on Safari/Firefox
  }

  let webglRenderer: string | null = null;
  try {
    const canvas = document.createElement("canvas");
    const gl =
      (canvas.getContext("webgl2") as WebGLRenderingContext | null) ||
      (canvas.getContext("webgl") as WebGLRenderingContext | null);
    if (gl) {
      const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
      if (debugInfo) {
        const val = gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
        if (typeof val === "string") webglRenderer = val;
      }
      if (!webglRenderer) {
        const fallback = gl.getParameter(gl.RENDERER);
        if (typeof fallback === "string") webglRenderer = fallback;
      }
    }
  } catch {
    // Ignore WebGL restrictions
  }

  return evaluateMacOsPreflight(
    {
      userAgent: navigator.userAgent,
      platform: navigator.platform || "",
      maxTouchPoints: navigator.maxTouchPoints,
      uaDataPlatform,
      uaDataArchitecture,
      uaDataPlatformVersion,
      webglRenderer,
    },
    minMajorVersion,
  );
}
