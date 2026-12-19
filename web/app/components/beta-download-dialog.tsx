"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useState, type FormEvent } from "react";
import type { DownloadRouteId, DownloadRouteInfo } from "@/lib/beta-download";
import {
  detectBrowserMacOsPreflight,
  type MacOsPreflightReport,
  type PreflightStatus,
} from "@/lib/macos-preflight";
import { CheckIcon, CopyIcon, HaloPointerMark } from "./halo-logo";
import { useI18n } from "./i18n-context";
import { useWaitlist } from "./waitlist-context";

interface BetaStatusResponse {
  ok: boolean;
  authenticated: boolean;
  betaLimit: number;
  country: string;
  recommendedRoute: DownloadRouteId;
  routes: DownloadRouteInfo[];
  installer: {
    version: string;
    build: number;
    publishedAt: string;
    filename: string;
    format: "dmg" | "tar.gz";
    sizeBytes: number;
    sha256: string | null;
    minMacos: string;
    arch: "arm64" | "universal";
    notarized: boolean;
    notes: string;
  } | null;
  member: {
    position: number;
    maskedEmail: string;
    betaEligible: boolean;
    betaReason: string;
    boundDevice: {
      deviceName: string;
      boundAt: number;
      lastSeenAt: number;
    } | null;
  } | null;
}

function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${Math.round(bytes / 1024)} KB`;
}

function formatShortDate(unixSec: number, isEn: boolean): string {
  if (!unixSec) return "";
  try {
    return new Intl.DateTimeFormat(isEn ? "en-US" : "zh-CN", {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date(unixSec * 1000));
  } catch {
    return "";
  }
}

function StatusBadge({ status, isEn }: { status: PreflightStatus; isEn: boolean }) {
  if (status === "pass") {
    return (
      <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#236c4e]/12 px-2 py-0.5 text-[11.5px] font-medium text-[#1b573e]">
        <CheckIcon className="h-3 w-3" />
        {isEn ? "Passed" : "通过"}
      </span>
    );
  }
  if (status === "warn") {
    return (
      <span className="inline-flex shrink-0 items-center rounded-full bg-amber-500/14 px-2 py-0.5 text-[11.5px] font-medium text-amber-800">
        {isEn ? "Confirm" : "请确认"}
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center rounded-full bg-red-500/12 px-2 py-0.5 text-[11.5px] font-medium text-red-700">
      {isEn ? "Incompatible" : "不兼容"}
    </span>
  );
}

export function BetaDownloadDialog() {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const {
    member,
    downloadDialogOpen,
    setDownloadDialogOpen,
    requestOtp,
  } = useWaitlist();

  const [loading, setLoading] = useState(true);
  const [statusData, setStatusData] = useState<BetaStatusResponse | null>(null);
  const [preflight, setPreflight] = useState<MacOsPreflightReport | null>(null);
  const [selectedRoute, setSelectedRoute] = useState<DownloadRouteId>("global");
  const [manualOverride, setManualOverride] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [lastDownloadUrl, setLastDownloadUrl] = useState<string | null>(null);
  const [copiedSha, setCopiedSha] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);

  // Quick email verify inside download dialog when unauthenticated
  const [quickEmail, setQuickEmail] = useState("");
  const [quickSubmitting, setQuickSubmitting] = useState(false);
  const [quickError, setQuickError] = useState<string | null>(null);

  useEffect(() => {
    if (!downloadDialogOpen) return;
    let active = true;
    Promise.all([
      fetch("/api/beta/status", { cache: "no-store" }).then((r) =>
        r.ok ? (r.json() as Promise<BetaStatusResponse>) : null,
      ),
      detectBrowserMacOsPreflight(14),
    ])
      .then(([statusRes, pf]) => {
        if (!active) return;
        if (statusRes?.ok) {
          setStatusData(statusRes);
          setSelectedRoute(statusRes.recommendedRoute);
        }
        setPreflight(pf);
        setManualOverride(false);
        setLastDownloadUrl(null);
        setDownloadError(null);
      })
      .catch(() => {
        if (!active) return;
        setDownloadError(
          isEn
            ? "Could not load beta download status. Please try again."
            : "暂时无法获取内测安装包信息，请稍后重试。",
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [downloadDialogOpen, member?.position, member?.betaEligible, isEn]);

  const handleQuickVerify = async (e: FormEvent) => {
    e.preventDefault();
    if (quickSubmitting) return;
    setQuickError(null);
    setQuickSubmitting(true);
    const res = await requestOtp(quickEmail);
    setQuickSubmitting(false);
    if (!res.ok) {
      setQuickError(res.message);
      return;
    }
    // Keep user flow clean: OTP dialog will open automatically; close download dialog until verified
    setDownloadDialogOpen(false);
  };

  const handleStartDownload = async () => {
    if (downloading) return;
    setDownloading(true);
    setDownloadError(null);
    try {
      const res = await fetch("/api/beta/download", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ route: selectedRoute }),
      });
      const data = (await res.json()) as {
        ok?: boolean;
        url?: string;
        error?: string;
        position?: number;
        limit?: number;
      };
      if (!res.ok || !data.ok || !data.url) {
        if (data.error === "not_beta_eligible") {
          setDownloadError(
            isEn
              ? `Closed beta is currently limited to the first ${data.limit ?? 100} waitlist spots.`
              : `当前首批内测仅面向名单前 ${data.limit ?? 100} 名开放。`,
          );
        } else if (data.error === "installer_unavailable") {
          setDownloadError(
            isEn
              ? "The beta installer is being published. Please check back in a moment."
              : "内测安装包正在发布上传中，请稍候片刻再试。",
          );
        } else {
          setDownloadError(
            isEn
              ? "Failed to generate download link. Please try again."
              : "生成安全下载链接失败，请稍后重试。",
          );
        }
        return;
      }

      setLastDownloadUrl(data.url);
      const link = document.createElement("a");
      link.href = data.url;
      link.rel = "noopener noreferrer";
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch {
      setDownloadError(
        isEn
          ? "Network error while requesting download link."
          : "请求下载链接时网络异常，请重试。",
      );
    } finally {
      setDownloading(false);
    }
  };

  const effectiveMember = statusData?.member ?? (member ? {
    position: member.position,
    maskedEmail: member.maskedEmail,
    betaEligible: Boolean(member.betaEligible ?? member.position <= 100),
    betaReason: member.betaReason ?? (member.position <= 100 ? "top_100" : "waitlist_queue"),
    boundDevice: member.boundDevice ?? null,
  } : null);

  const betaLimit = statusData?.betaLimit ?? member?.betaLimit ?? 100;
  const installer = statusData?.installer ?? null;
  const cnRouteInfo = statusData?.routes.find((r) => r.id === "cn");
  const canProceedDownload = Boolean(
    effectiveMember?.betaEligible &&
      installer &&
      (preflight?.canDownloadDirectly || manualOverride),
  );

  const quarantineCmd = "xattr -cr /Applications/Halo.app";

  return (
    <Dialog.Root open={downloadDialogOpen} onOpenChange={setDownloadDialogOpen}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-[#0d192b]/38 backdrop-blur-md transition-opacity duration-200" />
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4">
          <Dialog.Popup className="pointer-events-auto max-h-[90dvh] w-full max-w-[540px] overflow-y-auto rounded-2xl bg-[#fcfbf8]/98 p-5 text-ink shadow-[0_32px_90px_-20px_rgba(15,35,68,0.32),0_0_0_0.5px_rgba(17,24,39,0.08)] outline-none sm:bg-white/96 sm:p-6 sm:backdrop-blur-2xl">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-2.5">
                <HaloPointerMark className="h-5 w-5 text-[#1b2a23]" />
                <div>
                  <Dialog.Title className="text-[18px] font-semibold tracking-[-0.02em] text-ink">
                    {isEn ? "Halo macOS Closed Beta" : "Halo macOS 内测版下载"}
                  </Dialog.Title>
                  <p className="text-[12.5px] text-ink-muted">
                    {isEn
                      ? `First ${betaLimit} waitlist members · 1 account binds 1 Mac`
                      : `仅限名单前 ${betaLimit} 名 · 1 个账号严格绑定 1 台 Mac`}
                  </p>
                </div>
              </div>
              <Dialog.Close
                aria-label={isEn ? "Close" : "关闭"}
                className="rounded-lg px-2 py-1 text-[13.5px] text-ink-muted transition-colors duration-150 hover:bg-ink/[0.06] hover:text-ink"
              >
                Esc
              </Dialog.Close>
            </div>

            {loading ? (
              <div className="py-10 text-center text-[14px] text-ink-muted">
                {isEn ? "Checking beta eligibility and Mac environment…" : "正在核验内测资格与当前 macOS 环境…"}
              </div>
            ) : !effectiveMember ? (
              /* State 1: Not verified yet */
              <div className="mt-5">
                <Dialog.Description className="text-[14.5px] leading-relaxed text-ink-secondary">
                  {isEn
                    ? `Enter your waitlist email to verify eligibility. The first ${betaLimit} members in waitlist order can download and activate Halo Beta.`
                    : `请输入你的候补名单邮箱完成验证。按报名顺序前 ${betaLimit} 名成员可直接下载并激活 Halo 内测版。`}
                </Dialog.Description>
                <form onSubmit={handleQuickVerify} className="mt-4 space-y-3">
                  <input
                    type="email"
                    required
                    value={quickEmail}
                    onChange={(e) => {
                      setQuickEmail(e.target.value);
                      if (quickError) setQuickError(null);
                    }}
                    placeholder={isEn ? "name@example.com" : "输入报名邮箱"}
                    className="h-11 w-full rounded-xl border border-ink/[0.12] bg-ink/[0.03] px-3.5 text-[15px] text-ink outline-none focus:border-[#236c4e]/60 focus:bg-white"
                  />
                  {quickError ? (
                    <p role="alert" className="text-[13px] text-red-600">
                      {quickError}
                    </p>
                  ) : null}
                  <button
                    type="submit"
                    disabled={quickSubmitting}
                    className="h-11 w-full cursor-pointer rounded-full bg-[#1b2a23] text-[14.5px] font-semibold text-[#fcfbf8] transition-colors hover:bg-[#263a31] disabled:opacity-50"
                  >
                    {quickSubmitting
                      ? isEn
                        ? "Sending code…"
                        : "发送验证码中…"
                      : isEn
                        ? "Verify Email & Check Access"
                        : "验证邮箱并检查内测资格"}
                  </button>
                </form>
              </div>
            ) : !effectiveMember.betaEligible ? (
              /* State 2: Verified but outside first 100 */
              <div className="mt-5 rounded-xl border border-ink/[0.08] bg-ink/[0.025] p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[15px] font-semibold text-ink">
                    #{String(effectiveMember.position).padStart(3, "0")}
                  </span>
                  <span className="rounded-full bg-amber-500/14 px-2.5 py-0.5 text-[12px] font-medium text-amber-800">
                    {isEn ? "Waiting for Next Wave" : "等待下一批开放"}
                  </span>
                </div>
                <p className="mt-2.5 text-[14px] leading-relaxed text-ink-secondary">
                  {effectiveMember.betaReason === "revoked"
                    ? isEn
                      ? "Beta access for this account is currently paused. Contact support if you need help."
                      : "该账号的内测资格当前已暂停，如有疑问请联系管理员。"
                    : isEn
                      ? `Your spot is #${effectiveMember.position}. Wave 1 Closed Beta is currently open to the first ${betaLimit} waitlist members. We will email ${effectiveMember.maskedEmail} as soon as the next batch opens.`
                      : `你的排队顺序为第 #${effectiveMember.position} 位。当前首批内测仅开放前 ${betaLimit} 名，下一批扩招时我们会第一时间发邮件通知 ${effectiveMember.maskedEmail}。`}
                </p>
              </div>
            ) : (
              /* State 3: Eligible! Show Pre-flight Check + Accelerated Download + First-open Guide */
              <div className="mt-4 space-y-4">
                {/* Eligible pass badge */}
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#236c4e]/20 bg-[#236c4e]/[0.06] px-3.5 py-2.5">
                  <div className="flex items-center gap-2 text-[13.5px]">
                    <span className="inline-flex h-2 w-2 rounded-full bg-[#236c4e]" />
                    <span className="font-semibold text-[#184c36]">
                      {isEn
                        ? `Beta Eligible · #${String(effectiveMember.position).padStart(3, "0")}`
                        : `已获得内测资格 · #${String(effectiveMember.position).padStart(3, "0")}`}
                    </span>
                    <span className="text-ink-muted">· {effectiveMember.maskedEmail}</span>
                  </div>
                  {effectiveMember.boundDevice ? (
                    <span className="text-[12px] text-[#1b573e]">
                      {isEn
                        ? `Bound: ${effectiveMember.boundDevice.deviceName}`
                        : `已绑定：${effectiveMember.boundDevice.deviceName}`}
                      {effectiveMember.boundDevice.boundAt
                        ? ` (${formatShortDate(effectiveMember.boundDevice.boundAt, isEn)})`
                        : ""}
                    </span>
                  ) : (
                    <span className="text-[12px] text-ink-muted">
                      {isEn ? "Not yet bound to a Mac" : "尚未绑定 Mac（首次登录绑定）"}
                    </span>
                  )}
                </div>

                {/* Step 1: Pre-download macOS Configuration Check */}
                <div className="rounded-xl border border-ink/[0.08] bg-ink/[0.02] p-3.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-ink">
                      {isEn ? "1. Pre-download macOS Check" : "1. 下载前 macOS 环境检测"}
                    </h3>
                    <span className="text-[11.5px] text-ink-muted">
                      {isEn ? "Requires Apple Silicon · macOS 14+" : "需 Apple Silicon · macOS 14+"}
                    </span>
                  </div>

                  {preflight ? (
                    <div className="mt-2.5 divide-y divide-ink/[0.06] text-[13px]">
                      <div className="flex items-center justify-between gap-3 py-2">
                        <div>
                          <p className="font-medium text-ink">
                            {isEn ? "Operating System" : "操作系统"}
                          </p>
                          <p className="text-[12px] text-ink-muted">
                            {preflight.isMacOs
                              ? isEn
                                ? "macOS detected"
                                : "已检测到 macOS"
                              : isEn
                                ? "Non-macOS device detected (Halo currently supports macOS only)"
                                : "当前非 macOS 设备（Halo 内测版仅支持 Mac）"}
                          </p>
                        </div>
                        <StatusBadge status={preflight.osCheck} isEn={isEn} />
                      </div>

                      <div className="flex items-center justify-between gap-3 py-2">
                        <div>
                          <p className="font-medium text-ink">
                            {isEn ? "Processor Architecture" : "芯片架构"}
                          </p>
                          <p className="text-[12px] text-ink-muted">
                            {preflight.chip === "apple_silicon"
                              ? isEn
                                ? "Apple Silicon (M-series) detected"
                                : "已检测到 Apple Silicon（M 系列芯片）"
                              : preflight.chip === "intel"
                                ? isEn
                                  ? "Intel Mac detected — this beta build is Apple Silicon (arm64) only"
                                  : "检测到 Intel 芯片 — 当前内测版仅支持 Apple Silicon (M1–M4)"
                                : isEn
                                  ? "Could not auto-verify chip — ensure this Mac uses Apple Silicon (M1–M4)"
                                  : "浏览器隐藏了芯片型号，请确认你的 Mac 为 Apple Silicon（M1 及以上）"}
                          </p>
                        </div>
                        <StatusBadge status={preflight.chipCheck} isEn={isEn} />
                      </div>

                      <div className="flex items-center justify-between gap-3 py-2">
                        <div>
                          <p className="font-medium text-ink">
                            {isEn ? "macOS Version" : "macOS 系统版本"}
                          </p>
                          <p className="text-[12px] text-ink-muted">
                            {preflight.detectedMacosVersion
                              ? preflight.versionCheck === "pass"
                                ? isEn
                                  ? `macOS ${preflight.detectedMacosVersion} (meets 14.0+ requirement)`
                                  : `检测到 macOS ${preflight.detectedMacosVersion}（满足 14.0+ 要求）`
                                : isEn
                                  ? `macOS ${preflight.detectedMacosVersion} is below minimum 14.0 Sonoma`
                                  : `检测到 macOS ${preflight.detectedMacosVersion}，低于最低要求 macOS 14.0 Sonoma`
                              : isEn
                                ? "Safari/browser hides exact OS version — confirm you run macOS 14.0 Sonoma or newer"
                                : "当前浏览器隐藏了精确版本号，请确认系统为 macOS 14.0 Sonoma 及以上"}
                          </p>
                        </div>
                        <StatusBadge status={preflight.versionCheck} isEn={isEn} />
                      </div>

                      <div className="flex items-center justify-between gap-3 pt-2">
                        <div>
                          <p className="font-medium text-ink">
                            {isEn ? "Permissions & Device Lock" : "权限与单机绑定说明"}
                          </p>
                          <p className="text-[12px] text-ink-muted">
                            {isEn
                              ? "Needs Accessibility, Screen Recording, Mic & Automation. First sign-in permanently locks this account to that Mac."
                              : "安装后需授予辅助功能、屏幕录制、麦克风与自动化权限；首次登录将永久锁定当前 Mac 硬件，无法自助换机。"}
                          </p>
                        </div>
                      </div>
                    </div>
                  ) : null}

                  {preflight?.needsManualOverride ? (
                    <label className="mt-2.5 flex cursor-pointer items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/[0.08] p-2.5 text-[12.5px] text-amber-950">
                      <input
                        type="checkbox"
                        checked={manualOverride}
                        onChange={(e) => setManualOverride(e.target.checked)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-[#1b2a23]"
                      />
                      <span>
                        {isEn
                          ? "I understand this device does not match requirements; I am downloading the Apple Silicon macOS 14+ installer to transfer to my Mac."
                          : "我已了解当前环境检测未通过，我正准备下载安装包并拷贝到符合条件的 Apple Silicon (macOS 14+) Mac 上安装。"}
                      </span>
                    </label>
                  ) : null}
                </div>

                {/* Step 2: Global + China Accelerated Route Selector & Download */}
                <div className="rounded-xl border border-ink/[0.08] bg-ink/[0.02] p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-[13px] font-semibold tracking-[-0.01em] text-ink">
                      {isEn ? "2. Download Route (Global / China)" : "2. 选择下载加速线路"}
                    </h3>
                    {installer ? (
                      <span className="font-mono text-[12px] text-ink-muted">
                        v{installer.version} · {formatFileSize(installer.sizeBytes)}
                      </span>
                    ) : null}
                  </div>

                  <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <button
                      type="button"
                      onClick={() => setSelectedRoute("cn")}
                      className={`cursor-pointer rounded-xl border p-2.5 text-left transition-colors ${
                        selectedRoute === "cn"
                          ? "border-[#236c4e] bg-[#236c4e]/[0.07]"
                          : "border-ink/[0.1] bg-white/80 hover:border-ink/[0.2]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-[13px] font-semibold text-ink">
                          {isEn ? "China Mainland CDN" : "中国大陆加速线路"}
                        </span>
                        {cnRouteInfo?.recommended ? (
                          <span className="rounded-full bg-[#236c4e] px-1.5 py-0.5 text-[10.5px] font-medium text-white">
                            {isEn ? "Recommended" : "推荐"}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-[11.5px] text-ink-muted">
                        {cnRouteInfo?.dedicated
                          ? isEn
                            ? "Dedicated China CDN edge acceleration"
                            : "国内专属 CDN 节点高速直连"
                          : isEn
                            ? "Auto-fallback to global edge until CN CDN is bound"
                            : "当前自动回落至全球边缘节点（国内专线就绪后自动切换）"}
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => setSelectedRoute("global")}
                      className={`cursor-pointer rounded-xl border p-2.5 text-left transition-colors ${
                        selectedRoute === "global"
                          ? "border-[#236c4e] bg-[#236c4e]/[0.07]"
                          : "border-ink/[0.1] bg-white/80 hover:border-ink/[0.2]"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="text-[13px] font-semibold text-ink">
                          {isEn ? "Global Edge (Cloudflare)" : "全球加速线路"}
                        </span>
                        {!cnRouteInfo?.recommended ? (
                          <span className="rounded-full bg-[#236c4e] px-1.5 py-0.5 text-[10.5px] font-medium text-white">
                            {isEn ? "Recommended" : "推荐"}
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-[11.5px] text-ink-muted">
                        {isEn
                          ? "Cloudflare R2 global edge with signed short-lived link"
                          : "Cloudflare 全球边缘节点 · 15 分钟签名短链"}
                      </p>
                    </button>
                  </div>

                  {installer?.sha256 ? (
                    <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg bg-ink/[0.04] px-2.5 py-1.5 text-[11.5px]">
                      <span className="truncate font-mono text-ink-muted">
                        SHA-256: {installer.sha256.slice(0, 20)}…{installer.sha256.slice(-8)}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (!installer.sha256) return;
                          void navigator.clipboard?.writeText(installer.sha256);
                          setCopiedSha(true);
                          window.setTimeout(() => setCopiedSha(false), 1800);
                        }}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-medium text-[#1b573e] hover:underline"
                      >
                        {copiedSha ? (
                          <>
                            <CheckIcon className="h-3 w-3" />
                            {isEn ? "Copied" : "已复制"}
                          </>
                        ) : (
                          <>
                            <CopyIcon className="h-3 w-3" />
                            {isEn ? "Copy" : "复制"}
                          </>
                        )}
                      </button>
                    </div>
                  ) : null}

                  {downloadError ? (
                    <p role="alert" className="mt-2.5 text-[13px] text-red-600">
                      {downloadError}
                    </p>
                  ) : null}

                  <button
                    type="button"
                    disabled={!canProceedDownload || downloading}
                    onClick={() => void handleStartDownload()}
                    className="mt-3 h-11 w-full cursor-pointer rounded-full bg-[#1b2a23] text-[14.5px] font-semibold text-[#fcfbf8] transition-colors hover:bg-[#263a31] disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {downloading
                      ? isEn
                        ? "Preparing signed download…"
                        : "正在生成签名下载链接…"
                      : installer
                        ? isEn
                          ? `Download ${installer.filename}`
                          : `下载内测安装包 (${installer.format.toUpperCase()})`
                        : isEn
                          ? "Installer publishing soon"
                          : "安装包即将发布"}
                  </button>

                  {lastDownloadUrl ? (
                    <p className="mt-2 text-center text-[12px] text-ink-muted">
                      {isEn ? "Download started. " : "已开始下载。若未自动弹出，"}
                      <a
                        href={lastDownloadUrl}
                        rel="noopener noreferrer"
                        className="font-medium text-[#1b573e] underline"
                      >
                        {isEn ? "Click here to retry" : "点击这里手动下载"}
                      </a>
                    </p>
                  ) : null}
                </div>

                {/* Step 3: Installation & First-Open Guide */}
                <div className="rounded-xl border border-ink/[0.08] bg-ink/[0.02] p-3.5 text-[12.5px] leading-relaxed text-ink-secondary">
                  <h3 className="text-[13px] font-semibold text-ink">
                    {isEn ? "3. Install & First Launch" : "3. 安装与首次打开指引"}
                  </h3>
                  <ol className="mt-1.5 list-decimal space-y-1 pl-4">
                    <li>
                      {installer?.format === "dmg"
                        ? isEn
                          ? "Open the downloaded .dmg and drag Halo.app into Applications."
                          : "双击下载好的 .dmg，将 Halo.app 拖入「应用程序 (Applications)」文件夹。"
                        : isEn
                          ? "Extract the archive and move Halo.app into Applications."
                          : "解压下载的安装包，并将 Halo.app 移入「应用程序 (Applications)」文件夹。"}
                    </li>
                    {installer && !installer.notarized ? (
                      <li>
                        <span>
                          {isEn
                            ? "If macOS Gatekeeper blocks first launch (beta build pending Apple notarization), open System Settings → Privacy & Security → Open Anyway, or run in Terminal:"
                            : "若首次打开提示“无法验证开发者 / 已损坏”（内测包暂未完成 Apple 公证），请在「系统设置 → 隐私与安全性」点击“仍要打开”，或在终端执行："}
                        </span>
                        <div className="mt-1.5 flex items-center justify-between gap-2 rounded-lg bg-ink/[0.06] px-2.5 py-1.5 font-mono text-[11.5px] text-ink">
                          <code className="truncate">{quarantineCmd}</code>
                          <button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard?.writeText(quarantineCmd);
                              setCopiedCmd(true);
                              window.setTimeout(() => setCopiedCmd(false), 1800);
                            }}
                            className="shrink-0 cursor-pointer font-sans text-[11.5px] font-medium text-[#1b573e] hover:underline"
                          >
                            {copiedCmd ? (isEn ? "Copied" : "已复制") : isEn ? "Copy" : "复制"}
                          </button>
                        </div>
                      </li>
                    ) : null}
                    <li>
                      {isEn
                        ? "Sign in inside Halo with your waitlist email & 6-digit code to bind this Mac."
                        : "打开 Halo 后使用当前内测邮箱接收 6 位验证码登录，系统将自动绑定此台 Mac。"}
                    </li>
                  </ol>
                </div>
              </div>
            )}
          </Dialog.Popup>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
