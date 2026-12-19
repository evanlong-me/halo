import { openUrl, signal } from "nsh";
import { shellInfo } from "nsh/updater";
import {
  Native,
  type DeviceHardwareIdentity,
  type RuntimeIntegrityReport,
  type VerifiedLicenseResult,
} from "../native";
import { logEvent } from "./logger";

export const DEFAULT_HALO_AUTH_BASE_URL = "https://halo.evanlong.me";
export const KEYCHAIN_SESSION_ACCOUNT = "session_v1";
export const HEARTBEAT_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
export const WAKE_HEARTBEAT_MIN_GAP_MS = 30 * 60 * 1000; // 30 min

export type AccountGateStatus =
  | "loading"
  | "unauthenticated"
  | "authenticated"
  | "device_mismatch"
  | "revoked"
  | "integrity_error";

export interface StoredLicenseEnvelope {
  canonical: string;
  signature: string;
  issuedAt: number;
  expiresAt: number;
}

export interface BetaAccountProfile {
  memberId: number;
  position: number;
  email: string;
  maskedEmail: string;
  betaReason: string;
  deviceName: string;
  boundAt: number;
  lastSeenAt: number;
  licenseIssuedAt: number;
  licenseExpiresAt: number;
  lastOnlineVerifiedAt: number | null;
}

interface StoredBetaSession {
  sessionToken: string;
  license: StoredLicenseEnvelope;
  member: {
    id: number;
    position: number;
    email: string;
    maskedEmail: string;
    betaReason?: string;
  };
  device: {
    deviceName: string;
    boundAt: number;
    lastSeenAt: number;
  };
}

export interface AccountStateSnapshot {
  status: AccountGateStatus;
  account: BetaAccountProfile | null;
  device: DeviceHardwareIdentity | null;
  integrity: RuntimeIntegrityReport | null;
  pendingEmail: string;
  otpSent: boolean;
  cooldownSec: number;
  busy: boolean;
  error: string | null;
  boundConflictDevice: {
    deviceName: string;
    boundAt: number;
  } | null;
}

export interface AccountAdapters {
  baseUrl: string;
  fetchFn: typeof fetch;
  getDeviceIdentity: () => Promise<DeviceHardwareIdentity>;
  checkRuntimeIntegrity: () => Promise<RuntimeIntegrityReport>;
  verifyLicense: (canonical: string, signature: string) => Promise<VerifiedLicenseResult>;
  keychainGet: (account: string) => Promise<string | null>;
  keychainSet: (account: string, value: string) => Promise<void>;
  keychainDelete: (account: string) => Promise<void>;
  getAppVersion: () => string;
  nowMs: () => number;
}

function defaultAdapters(): AccountAdapters {
  return {
    baseUrl: DEFAULT_HALO_AUTH_BASE_URL,
    fetchFn: fetch,
    getDeviceIdentity: () => Native.securityDeviceIdentity(),
    checkRuntimeIntegrity: () => Native.securityRuntimeIntegrity(),
    verifyLicense: (canonical, signature) => Native.securityVerifyLicense(canonical, signature),
    keychainGet: async (account) => (await Native.securityKeychainGet(account)).value ?? null,
    keychainSet: async (account, value) => {
      await Native.securityKeychainSet(account, value);
    },
    keychainDelete: async (account) => {
      await Native.securityKeychainDelete(account);
    },
    getAppVersion: () => {
      try {
        return shellInfo().version || "0.1.0";
      } catch {
        return "0.1.0";
      }
    },
    nowMs: () => Date.now(),
  };
}

let adapters: AccountAdapters = defaultAdapters();
let activeSessionToken: string | null = null;
let lastHeartbeatAtMs = 0;
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let cooldownTimer: ReturnType<typeof setInterval> | null = null;

function initialAccountState(): AccountStateSnapshot {
  return {
    status: "loading",
    account: null,
    device: null,
    integrity: null,
    pendingEmail: "",
    otpSent: false,
    cooldownSec: 0,
    busy: false,
    error: null,
    boundConflictDevice: null,
  };
}

export const accountState = signal<AccountStateSnapshot>(initialAccountState());

export function isAccountAuthorized(): boolean {
  return accountState().status === "authenticated";
}

function patchAccountState(patch: Partial<AccountStateSnapshot>): void {
  accountState.set({ ...accountState(), ...patch });
}

function startCooldownCountdown(seconds: number): void {
  if (cooldownTimer !== null) {
    clearInterval(cooldownTimer);
    cooldownTimer = null;
  }
  const initial = Math.max(0, Math.floor(seconds));
  patchAccountState({ cooldownSec: initial });
  if (initial <= 0) return;
  cooldownTimer = setInterval(() => {
    const cur = accountState().cooldownSec;
    if (cur <= 1) {
      patchAccountState({ cooldownSec: 0 });
      if (cooldownTimer !== null) {
        clearInterval(cooldownTimer);
        cooldownTimer = null;
      }
    } else {
      patchAccountState({ cooldownSec: cur - 1 });
    }
  }, 1000);
}

function formatDateShort(unixSec: number): string {
  if (!unixSec) return "";
  try {
    const d = new Date(unixSec * 1000);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  } catch {
    return "";
  }
}

export function mapAuthErrorMessage(
  code: string | undefined,
  extra?: {
    position?: number;
    limit?: number;
    retryAfterSec?: number;
    boundDevice?: { deviceName?: string; boundAt?: number };
  },
): string {
  switch (code) {
    case "invalid_email":
      return "请输入有效的内测报名邮箱地址。";
    case "not_in_waitlist":
      return "该邮箱尚未加入 Halo 候补名单，请先前往官网 halo.evanlong.me 报名。";
    case "not_beta_eligible": {
      const limit = extra?.limit ?? 100;
      const pos = extra?.position ? `#${String(extra.position).padStart(3, "0")}` : "";
      return pos
        ? `你的排队位次为 ${pos}，当前首批内测仅对名单前 ${limit} 名开放，请等待后续批次通知。`
        : `当前首批内测仅对名单前 ${limit} 名开放。`;
    }
    case "beta_revoked":
      return "该账号的内测资格已被暂停，请联系管理员核实。";
    case "rate_limited":
      return `请求过于频繁，请 ${extra?.retryAfterSec ?? 60} 秒后重试。`;
    case "invalid_code":
      return "验证码不正确，请检查邮箱中的 6 位数字。";
    case "invalid_or_expired_code":
      return "验证码已失效或输错次数过多，请重新获取。";
    case "device_already_bound": {
      const name = extra?.boundDevice?.deviceName || "另一台 Mac";
      const dateStr = extra?.boundDevice?.boundAt
        ? `（绑定于 ${formatDateShort(extra.boundDevice.boundAt)}）`
        : "";
      return `此账号已绑定设备「${name}」${dateStr}。内测期间 1 个账号仅限绑定 1 台 Mac，如需换机请联系管理员重置。`;
    }
    case "device_mismatch":
      return "当前 Mac 与该账号绑定的硬件设备不匹配，请使用原绑定设备登录。";
    case "device_revoked":
      return "该设备授权已被撤销，请联系管理员处理。";
    case "mail_unavailable":
      return "验证码邮件发送服务暂时不可用，请稍后重试。";
    default:
      return "验证请求失败，请检查网络后重试。";
  }
}

async function clearStoredSession(): Promise<void> {
  activeSessionToken = null;
  try {
    await adapters.keychainDelete(KEYCHAIN_SESSION_ACCOUNT);
  } catch {
    // Ignore Keychain cleanup errors
  }
}

async function saveStoredSession(session: StoredBetaSession): Promise<void> {
  activeSessionToken = session.sessionToken;
  await adapters.keychainSet(KEYCHAIN_SESSION_ACCOUNT, JSON.stringify(session));
}

async function loadStoredSession(): Promise<StoredBetaSession | null> {
  try {
    const raw = await adapters.keychainGet(KEYCHAIN_SESSION_ACCOUNT);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredBetaSession>;
    if (
      typeof parsed.sessionToken !== "string" ||
      !parsed.license ||
      typeof parsed.license.canonical !== "string" ||
      typeof parsed.license.signature !== "string" ||
      !parsed.member ||
      typeof parsed.member.id !== "number"
    ) {
      return null;
    }
    return parsed as StoredBetaSession;
  } catch {
    return null;
  }
}

export async function refreshAccountHeartbeat(opts?: { silent?: boolean }): Promise<boolean> {
  const token = activeSessionToken;
  const device = accountState().device ?? (await adapters.getDeviceIdentity().catch(() => null));
  if (!token || !device) {
    return false;
  }

  try {
    const res = await adapters.fetchFn(`${adapters.baseUrl}/api/auth/desktop/heartbeat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        deviceFingerprint: device.deviceFingerprint,
        osVersion: device.osVersion,
        appVersion: adapters.getAppVersion(),
      }),
    });

    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      license?: {
        canonical: string;
        signature: string;
        payload: { issuedAt: number; expiresAt: number };
      };
      member?: {
        id: number;
        position: number;
        email: string;
        maskedEmail: string;
        betaReason?: string;
      };
      device?: {
        deviceName: string;
        boundAt: number;
        lastSeenAt: number;
      };
    };

    if (!res.ok || !data.ok || !data.license || !data.member || !data.device) {
      const errCode = data.error;
      if (
        res.status === 401 ||
        res.status === 403 ||
        errCode === "unauthorized" ||
        errCode === "device_mismatch" ||
        errCode === "device_revoked" ||
        errCode === "beta_revoked"
      ) {
        await clearStoredSession();
        const nextStatus: AccountGateStatus =
          errCode === "device_mismatch"
            ? "device_mismatch"
            : errCode === "beta_revoked" || errCode === "device_revoked"
              ? "revoked"
              : "unauthenticated";
        patchAccountState({
          status: nextStatus,
          account: null,
          error: mapAuthErrorMessage(errCode),
        });
        logEvent({
          level: "warn",
          module: "system",
          event: "account.heartbeat_rejected",
          ok: false,
          msg: `Account heartbeat rejected: ${errCode ?? res.status}`,
        });
      } else if (!opts?.silent) {
        patchAccountState({ error: mapAuthErrorMessage(errCode) });
      }
      return false;
    }

    // Verify the refreshed Ed25519 signature natively in Rust before trusting it
    const verified = await adapters.verifyLicense(data.license.canonical, data.license.signature);
    if (!verified.valid) {
      await clearStoredSession();
      patchAccountState({
        status: verified.reason === "device_mismatch" ? "device_mismatch" : "unauthenticated",
        account: null,
        error: `本地证书校验失败（${verified.reason}），请重新登录。`,
      });
      return false;
    }

    const stored: StoredBetaSession = {
      sessionToken: token,
      license: {
        canonical: data.license.canonical,
        signature: data.license.signature,
        issuedAt: data.license.payload.issuedAt,
        expiresAt: data.license.payload.expiresAt,
      },
      member: data.member,
      device: data.device,
    };
    await saveStoredSession(stored);

    const nowMs = adapters.nowMs();
    lastHeartbeatAtMs = nowMs;
    patchAccountState({
      status: "authenticated",
      error: null,
      boundConflictDevice: null,
      account: {
        memberId: data.member.id,
        position: data.member.position,
        email: data.member.email,
        maskedEmail: data.member.maskedEmail,
        betaReason: data.member.betaReason ?? "top_100",
        deviceName: data.device.deviceName,
        boundAt: data.device.boundAt,
        lastSeenAt: data.device.lastSeenAt,
        licenseIssuedAt: data.license.payload.issuedAt,
        licenseExpiresAt: data.license.payload.expiresAt,
        lastOnlineVerifiedAt: Math.floor(nowMs / 1000),
      },
    });
    return true;
  } catch (err) {
    // Network unreachable: stay authenticated if offline license is still valid!
    logEvent({
      level: "warn",
      module: "system",
      event: "account.heartbeat_network_error",
      ok: false,
      msg: "Account heartbeat skipped due to network error (using offline grace)",
      error: err,
    });
    return false;
  }
}

export async function initAccountSession(): Promise<AccountGateStatus> {
  patchAccountState({ status: "loading", error: null });

  let integrity: RuntimeIntegrityReport;
  try {
    integrity = await adapters.checkRuntimeIntegrity();
  } catch {
    integrity = {
      ok: true,
      isBundled: false,
      debuggerAttached: false,
      injectionEnvDetected: false,
      suspiciousDylibs: [],
      codeSignatureValid: true,
      bundleSha256: null,
      reasons: [],
    };
  }

  let device: DeviceHardwareIdentity | null = null;
  try {
    device = await adapters.getDeviceIdentity();
  } catch (err) {
    logEvent({
      level: "error",
      module: "system",
      event: "account.device_identity_failed",
      ok: false,
      msg: "Failed to read native hardware identity",
      error: err,
    });
  }

  patchAccountState({ device, integrity });

  if (!integrity.ok) {
    patchAccountState({
      status: "integrity_error",
      account: null,
      error: `检测到异常运行环境（${integrity.reasons.join(", ")}），为保护内测安全已中止启动。`,
    });
    return "integrity_error";
  }

  const stored = await loadStoredSession();
  if (!stored) {
    patchAccountState({ status: "unauthenticated", account: null });
    return "unauthenticated";
  }

  // Native Rust Ed25519 + live IOKit hardware fingerprint + clock rollback check
  const localVerify = await adapters
    .verifyLicense(stored.license.canonical, stored.license.signature)
    .catch(
      (): VerifiedLicenseResult => ({
        valid: false,
        reason: "verify_bridge_failed",
        memberId: null,
        position: null,
        maskedEmail: null,
        issuedAt: null,
        expiresAt: null,
      }),
    );

  if (localVerify.valid) {
    activeSessionToken = stored.sessionToken;
    patchAccountState({
      status: "authenticated",
      error: null,
      account: {
        memberId: localVerify.memberId ?? stored.member.id,
        position: localVerify.position ?? stored.member.position,
        email: stored.member.email,
        maskedEmail: localVerify.maskedEmail ?? stored.member.maskedEmail,
        betaReason: stored.member.betaReason ?? "top_100",
        deviceName: stored.device.deviceName || device?.deviceName || "Mac",
        boundAt: stored.device.boundAt,
        lastSeenAt: stored.device.lastSeenAt,
        licenseIssuedAt: localVerify.issuedAt ?? stored.license.issuedAt,
        licenseExpiresAt: localVerify.expiresAt ?? stored.license.expiresAt,
        lastOnlineVerifiedAt: null,
      },
    });
    startAccountHeartbeatMonitor();
    // Refresh in background so revocation/reset takes effect promptly without blocking launch
    void refreshAccountHeartbeat({ silent: true });
    return "authenticated";
  }

  // If offline license expired, try online refresh once with stored session token
  if (localVerify.reason === "license_expired" && stored.sessionToken) {
    activeSessionToken = stored.sessionToken;
    const refreshed = await refreshAccountHeartbeat({ silent: true });
    if (refreshed) {
      startAccountHeartbeatMonitor();
      return "authenticated";
    }
  }

  await clearStoredSession();
  const status: AccountGateStatus =
    localVerify.reason === "device_mismatch" ? "device_mismatch" : "unauthenticated";
  patchAccountState({
    status,
    account: null,
    error:
      localVerify.reason === "device_mismatch"
        ? "检测到授权文件与本机硬件指纹不匹配，请在本账号绑定的原 Mac 上重新登录。"
        : localVerify.reason === "clock_rollback"
          ? "检测到系统时间异常回拨，请校准系统时间后重新登录。"
          : localVerify.reason === "license_expired"
            ? "离线授权已过期，请联网重新登录验证。"
            : null,
  });
  return status;
}

export async function requestDesktopOtp(rawEmail: string): Promise<boolean> {
  const email = rawEmail.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    patchAccountState({ error: mapAuthErrorMessage("invalid_email") });
    return false;
  }

  patchAccountState({ busy: true, error: null, boundConflictDevice: null });
  try {
    const res = await adapters.fetchFn(`${adapters.baseUrl}/api/auth/desktop/request-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, locale: "zh" }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      position?: number;
      limit?: number;
      retryAfterSec?: number;
      cooldownSec?: number;
    };

    if (!res.ok || !data.ok) {
      if (data.error === "rate_limited" && typeof data.retryAfterSec === "number") {
        startCooldownCountdown(data.retryAfterSec);
      }
      patchAccountState({
        busy: false,
        error: mapAuthErrorMessage(data.error, {
          position: data.position,
          limit: data.limit,
          retryAfterSec: data.retryAfterSec,
        }),
      });
      return false;
    }

    patchAccountState({
      busy: false,
      pendingEmail: email,
      otpSent: true,
      error: null,
    });
    startCooldownCountdown(data.cooldownSec ?? 60);
    return true;
  } catch {
    patchAccountState({
      busy: false,
      error: "无法连接到 Halo 授权服务器，请检查网络连接后重试。",
    });
    return false;
  }
}

export async function verifyDesktopOtpAndBind(rawCode: string): Promise<boolean> {
  const email = accountState().pendingEmail.trim().toLowerCase();
  const code = rawCode.replace(/\D/g, "").trim();
  if (!email) {
    patchAccountState({ error: "请先输入邮箱并获取验证码。" });
    return false;
  }
  if (!/^\d{6}$/.test(code)) {
    patchAccountState({ error: "请输入 6 位数字验证码。" });
    return false;
  }

  patchAccountState({ busy: true, error: null, boundConflictDevice: null });

  const integrity = await adapters.checkRuntimeIntegrity().catch(() => null);
  if (integrity && !integrity.ok) {
    patchAccountState({
      busy: false,
      status: "integrity_error",
      integrity,
      error: `检测到异常运行环境（${integrity.reasons.join(", ")}），无法激活。`,
    });
    return false;
  }

  const device = accountState().device ?? (await adapters.getDeviceIdentity().catch(() => null));
  if (!device || !device.deviceFingerprint) {
    patchAccountState({
      busy: false,
      error: "无法读取本机硬件标识，请重启 Halo 后再试。",
    });
    return false;
  }

  try {
    const res = await adapters.fetchFn(`${adapters.baseUrl}/api/auth/desktop/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        code,
        deviceFingerprint: device.deviceFingerprint,
        deviceName: device.deviceName,
        osVersion: device.osVersion,
        arch: device.arch,
        appVersion: adapters.getAppVersion(),
      }),
    });

    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      error?: string;
      position?: number;
      limit?: number;
      sessionToken?: string;
      license?: {
        canonical: string;
        signature: string;
        payload: { issuedAt: number; expiresAt: number };
      };
      member?: {
        id: number;
        position: number;
        email: string;
        maskedEmail: string;
        betaReason?: string;
      };
      device?: {
        deviceName: string;
        boundAt: number;
        lastSeenAt: number;
      };
      boundDevice?: {
        deviceName: string;
        boundAt: number;
      };
    };

    if (!res.ok || !data.ok || !data.sessionToken || !data.license || !data.member || !data.device) {
      const nextStatus: AccountGateStatus =
        data.error === "device_already_bound"
          ? "device_mismatch"
          : data.error === "beta_revoked" || data.error === "device_revoked"
            ? "revoked"
            : accountState().status === "loading"
              ? "unauthenticated"
              : accountState().status;
      patchAccountState({
        busy: false,
        status: nextStatus,
        boundConflictDevice: data.boundDevice ?? null,
        error: mapAuthErrorMessage(data.error, {
          position: data.position,
          limit: data.limit,
          boundDevice: data.boundDevice,
        }),
      });
      return false;
    }

    // Native Rust Ed25519 + hardware lock check
    const verified = await adapters.verifyLicense(data.license.canonical, data.license.signature);
    if (!verified.valid) {
      patchAccountState({
        busy: false,
        error: `本地签名校验未通过（${verified.reason}），请更新到最新版 Halo 后重试。`,
      });
      return false;
    }

    const stored: StoredBetaSession = {
      sessionToken: data.sessionToken,
      license: {
        canonical: data.license.canonical,
        signature: data.license.signature,
        issuedAt: data.license.payload.issuedAt,
        expiresAt: data.license.payload.expiresAt,
      },
      member: data.member,
      device: data.device,
    };
    await saveStoredSession(stored);

    const nowMs = adapters.nowMs();
    lastHeartbeatAtMs = nowMs;
    patchAccountState({
      busy: false,
      status: "authenticated",
      otpSent: false,
      error: null,
      boundConflictDevice: null,
      device,
      account: {
        memberId: data.member.id,
        position: data.member.position,
        email: data.member.email,
        maskedEmail: data.member.maskedEmail,
        betaReason: data.member.betaReason ?? "top_100",
        deviceName: data.device.deviceName,
        boundAt: data.device.boundAt,
        lastSeenAt: data.device.lastSeenAt,
        licenseIssuedAt: data.license.payload.issuedAt,
        licenseExpiresAt: data.license.payload.expiresAt,
        lastOnlineVerifiedAt: Math.floor(nowMs / 1000),
      },
    });
    startAccountHeartbeatMonitor();
    return true;
  } catch {
    patchAccountState({
      busy: false,
      error: "验证时网络异常，请检查网络后重试。",
    });
    return false;
  }
}

export async function signOutDesktopAccount(): Promise<void> {
  const token = activeSessionToken;
  stopAccountHeartbeatMonitor();
  await clearStoredSession();
  if (token) {
    void adapters
      .fetchFn(`${adapters.baseUrl}/api/auth/desktop/logout`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      })
      .catch(() => undefined);
  }
  patchAccountState({
    status: "unauthenticated",
    account: null,
    otpSent: false,
    error: null,
    boundConflictDevice: null,
  });
}

export function resetAccountLoginStep(): void {
  patchAccountState({
    status: "unauthenticated",
    otpSent: false,
    error: null,
    boundConflictDevice: null,
  });
}

export function startAccountHeartbeatMonitor(): void {
  if (heartbeatTimer !== null) return;
  heartbeatTimer = setInterval(() => {
    if (isAccountAuthorized()) {
      void refreshAccountHeartbeat({ silent: true });
    }
  }, HEARTBEAT_INTERVAL_MS);
}

export function stopAccountHeartbeatMonitor(): void {
  if (heartbeatTimer !== null) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
}

export function maybeRefreshAccountOnWake(): void {
  if (!isAccountAuthorized()) return;
  if (adapters.nowMs() - lastHeartbeatAtMs >= WAKE_HEARTBEAT_MIN_GAP_MS) {
    void refreshAccountHeartbeat({ silent: true });
  }
}

export function openBetaWebsite(): void {
  void openUrl(DEFAULT_HALO_AUTH_BASE_URL).catch(() => undefined);
}

export function formatOfflineGraceRemaining(expiresAtSec: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, expiresAtSec - Math.floor(nowMs / 1000));
  if (diffSec <= 0) return "需要联网刷新";
  const hours = Math.floor(diffSec / 3600);
  if (hours >= 24) {
    return `离线宽限剩余 ${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
  }
  return `离线宽限剩余 ${Math.max(1, hours)} 小时`;
}

// ============================================================================
// Test helpers
// ============================================================================

export function setAccountAdaptersForTest(patch: Partial<AccountAdapters>): void {
  adapters = { ...defaultAdapters(), ...patch };
}

export function resetAccountStateForTest(): void {
  stopAccountHeartbeatMonitor();
  if (cooldownTimer !== null) {
    clearInterval(cooldownTimer);
    cooldownTimer = null;
  }
  adapters = defaultAdapters();
  activeSessionToken = null;
  lastHeartbeatAtMs = 0;
  accountState.set(initialAccountState());
}
