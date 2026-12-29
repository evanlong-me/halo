export interface PermissionItem {
  id: string;
  name: string;
  category: "core" | "extended";
  status: "granted" | "denied" | "unknown";
  required: boolean;
  canPrompt: boolean;
  settingsUrl: string;
  detail: string;
}

export interface RuntimeIdentity {
  executable: string;
  bundlePath: string | null;
  isBundled: boolean;
  pid: number;
}

export interface DeviceHardwareIdentity {
  deviceFingerprint: string;
  deviceName: string;
  model: string;
  cpuBrand: string;
  osVersion: string;
  arch: string;
}

export interface RuntimeIntegrityReport {
  ok: boolean;
  isBundled: boolean;
  debuggerAttached: boolean;
  injectionEnvDetected: boolean;
  suspiciousDylibs: string[];
  codeSignatureValid: boolean;
  bundleSha256: string | null;
  reasons: string[];
}

export interface VerifiedLicenseResult {
  valid: boolean;
  reason: string;
  memberId: number | null;
  position: number | null;
  maskedEmail: string | null;
  issuedAt: number | null;
  expiresAt: number | null;
}

export type NetworkProxyMode = "system" | "direct" | "custom";

export interface NetworkProxyConfig {
  mode: NetworkProxyMode;
  proxyUrl: string;
  noProxy: string;
  http3Enabled?: boolean;
}

export interface SystemProxyInfo {
  httpEnabled: boolean;
  httpProxy: string;
  httpPort: number;
  httpsEnabled: boolean;
  httpsProxy: string;
  httpsPort: number;
  socksEnabled: boolean;
  socksProxy: string;
  socksPort: number;
  pacEnabled: boolean;
  pacUrl: string;
  suggestedProxyUrl: string;
  summary: string;
}

export interface NativeHttpStartResult {
  ok: boolean;
  requestId?: number;
  error?: string;
}

export interface NativeHttpPollResult {
  ok: boolean;
  ready?: boolean;
  status?: number;
  headers?: Record<string, string>;
  protocol?: string;
  chunkBase64?: string;
  done?: boolean;
  error?: string;
}

export interface OAuthPkcePair {
  verifier: string;
  challenge: string;
  state: string;
}

export interface OAuthLoopbackStartResult {
  ok: boolean;
  sessionId: number;
  port: number;
  redirectUri: string;
  error?: string | null;
}

export interface OAuthLoopbackPollResult {
  status: "idle" | "waiting" | "done" | "error" | "cancelled";
  sessionId: number;
  code?: string | null;
  state?: string | null;
  error?: string | null;
  errorDescription?: string | null;
}

export interface CodexLocalAuthResult {
  exists: boolean;
  path: string;
  accessToken?: string | null;
  refreshToken?: string | null;
  idToken?: string | null;
  accountId?: string | null;
  error?: string | null;
}
