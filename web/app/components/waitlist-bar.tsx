"use client";

import { useRef, useState, type FormEvent } from "react";
import { HALO_PROVIDERS } from "@/lib/halo-catalog";
import {
  PROVIDER_CHOICES,
  WORKFLOW_OPTIONS,
  type PreferredProvider,
  type WaitlistWorkflow,
} from "@/lib/waitlist-db";
import { CheckIcon, CopyIcon, MailIcon, QrCodeIcon } from "./halo-logo";
import { HaloSelect } from "./halo-select";
import { useI18n } from "./i18n-context";
import { useWaitlist } from "./waitlist-context";

export function WaitlistBar({
  inputId = "waitlist-email",
  compact = false,
  tone = "sky",
}: {
  inputId?: string;
  compact?: boolean;
  tone?: "sky" | "light";
}) {
  const { dict, locale } = useI18n();
  const isEn = locale === "en";
  const isSky = tone === "sky";
  const {
    member,
    requestOtp,
    updateProfile,
    leaveWaitlist,
    setCommunityDialogOpen,
    setDownloadDialogOpen,
  } = useWaitlist();
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedPromo, setCopiedPromo] = useState(false);

  const [workflowDraft, setWorkflowDraft] = useState<WaitlistWorkflow | null>(null);
  const [providerDraft, setProviderDraft] = useState<PreferredProvider | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const savedTimerRef = useRef<number | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setSubmitting(true);
    const res = await requestOtp(email);
    setSubmitting(false);
    if (!res.ok) {
      setError(res.message);
    }
  };

  if (member) {
    const queueLabel = `#${String(member.position).padStart(3, "0")}`;
    const currentWorkflow = workflowDraft ?? member.workflow;
    const currentProvider = providerDraft ?? member.preferredProvider;

    const persistPreference = async (
      nextWorkflow: WaitlistWorkflow,
      nextProvider: PreferredProvider,
    ) => {
      setWorkflowDraft(nextWorkflow);
      setProviderDraft(nextProvider);
      setSavingProfile(true);
      setSavedNotice(false);
      const ok = await updateProfile({
        workflow: nextWorkflow,
        preferredProvider: nextProvider,
      });
      setSavingProfile(false);
      if (ok) {
        setSavedNotice(true);
        if (savedTimerRef.current !== null) {
          window.clearTimeout(savedTimerRef.current);
        }
        savedTimerRef.current = window.setTimeout(() => {
          setSavedNotice(false);
          savedTimerRef.current = null;
        }, 2200);
      }
    };

    const workflowOptions = WORKFLOW_OPTIONS.map((key) => ({
      value: key,
      label: dict.waitlist.workflows[key],
    }));

    const allowedProviderIds = new Set<string>(PROVIDER_CHOICES);
    const providerOptions = [
      { value: "any" as PreferredProvider, label: dict.waitlist.providerAny },
      ...HALO_PROVIDERS.filter((p) => allowedProviderIds.has(p.id)).map((p) => ({
        value: p.id as PreferredProvider,
        label: p.name,
      })),
    ];

    return (
      <div className="halo-view-enter mx-auto w-full max-w-[520px] text-left">
        {/* Open 1-line status bar — zero outer card clutter */}
        <div className="flex items-center justify-between gap-3 px-1">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[13.5px]">
            <span
              aria-hidden="true"
              className={`h-2 w-2 shrink-0 rounded-full ${
                isSky
                  ? "bg-[#6ee7b7] shadow-[0_0_10px_rgba(110,231,183,0.75)]"
                  : "bg-[#236c4e]"
              }`}
            />
            <span
              className={`font-semibold tracking-[-0.015em] tabular-nums ${
                isSky ? "text-white drop-shadow-[0_1px_8px_rgba(10,24,20,0.35)]" : "text-ink"
              }`}
            >
              {isEn ? `Priority Beta ${queueLabel}` : `优先内测 ${queueLabel}`}
            </span>
            <span
              className={`truncate text-[13px] ${
                isSky ? "text-white/82 drop-shadow-[0_1px_8px_rgba(10,24,20,0.32)]" : "text-ink-muted"
              }`}
            >
              · {member.maskedEmail}
            </span>
            {savingProfile || savedNotice ? (
              <span
                className={`inline-flex items-center gap-1 text-[12px] font-medium ${
                  isSky ? "text-[#a7f3d0]" : "text-[#236c4e]"
                }`}
              >
                {savedNotice ? (
                  <>
                    <CheckIcon className="h-3 w-3" />
                    <span>{isEn ? "Saved" : "已保存"}</span>
                  </>
                ) : (
                  <span>{isEn ? "Saving…" : "保存中…"}</span>
                )}
              </span>
            ) : null}
          </div>

          <button
            type="button"
            onClick={() => void leaveWaitlist()}
            className={`shrink-0 cursor-pointer text-[13px] transition-opacity duration-150 ${
              isSky
                ? "text-white/75 hover:text-white drop-shadow-[0_1px_8px_rgba(10,24,20,0.3)]"
                : "text-ink-muted hover:text-ink"
            }`}
          >
            {dict.waitlist.leaveWaitlist}
          </button>
        </div>

        {/* Botanical perforated coupon ticket stub */}
        {member.promoCode ? (
          <div className="mt-2.5 drop-shadow-[0_14px_30px_rgba(14,34,26,0.18)]">
            <div className="halo-voucher-ticket flex items-stretch overflow-hidden rounded-[18px] bg-[#fcfbf8]/95 text-ink ring-1 ring-[#236c4e]/[0.16] backdrop-blur-2xl">
              {/* Left 50% botanical stub */}
              <div className="flex w-[96px] shrink-0 flex-col items-center justify-center bg-gradient-to-br from-[#236c4e]/[0.13] via-[#236c4e]/[0.07] to-transparent px-2.5 py-3.5 text-center sm:w-[108px]">
                <span className="font-mono text-[22px] leading-none font-bold tracking-[-0.04em] text-[#1d5e43] tabular-nums sm:text-[24px]">
                  50%
                </span>
                <span className="mt-1 text-[10.5px] font-medium tracking-[0.02em] text-[#236c4e]/85 sm:text-[11px]">
                  {isEn ? "UNIVERSAL" : "通用折扣券"}
                </span>
              </div>

              {/* Right code & copy action separated by dashed tear-line */}
              <div className="flex min-w-0 flex-1 items-center justify-between gap-2.5 border-l border-dashed border-[#236c4e]/28 px-3.5 py-3 sm:px-4">
                <div className="min-w-0">
                  <p className="truncate font-mono text-[14.5px] font-semibold tracking-[0.06em] text-[#161b18] sm:text-[15.5px]">
                    {member.promoCode}
                  </p>
                  <p className="mt-0.5 truncate text-[11.5px] text-ink-muted">
                    {isEn ? "Never expires · Emailed" : "永不过期 · 已发邮箱"}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    if (!member.promoCode) return;
                    void navigator.clipboard?.writeText(member.promoCode);
                    setCopiedPromo(true);
                    window.setTimeout(() => setCopiedPromo(false), 1800);
                  }}
                  className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium transition-colors duration-150 ${
                    copiedPromo
                      ? "bg-[#236c4e] text-white"
                      : "bg-[#236c4e]/[0.1] text-[#1b4e38] hover:bg-[#236c4e]/[0.17]"
                  }`}
                >
                  {copiedPromo ? (
                    <>
                      <CheckIcon className="h-3.5 w-3.5" />
                      <span>{isEn ? "Copied" : "已复制"}</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon className="h-3.5 w-3.5" />
                      <span>{isEn ? "Copy" : "复制"}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        ) : null}

        {/* Beta Download Entry — unlocked for first 100 / whitelisted members */}
        {(() => {
          const betaLimit = member.betaLimit ?? 100;
          const isBetaEligible = Boolean(member.betaEligible ?? member.position <= betaLimit);
          return (
            <button
              type="button"
              onClick={() => setDownloadDialogOpen(true)}
              className={`group mt-2.5 flex h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-full px-4 text-[13.5px] font-semibold outline-none select-none transition-[background-color,box-shadow,color] duration-150 ${
                isBetaEligible
                  ? "bg-[#1b2a23] text-[#fcfbf8] shadow-[0_14px_30px_-12px_rgba(12,32,26,0.42)] hover:bg-[#263a31]"
                  : isSky
                    ? "bg-white/82 text-[#161b18] shadow-[0_10px_28px_-12px_rgba(12,32,26,0.22)] backdrop-blur-xl hover:bg-white"
                    : "bg-ink/[0.06] text-ink hover:bg-ink/[0.1]"
              }`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span
                  aria-hidden="true"
                  className={`h-2 w-2 shrink-0 rounded-full ${
                    isBetaEligible ? "bg-[#6ee7b7]" : "bg-amber-500"
                  }`}
                />
                <span className="truncate">
                  {isBetaEligible
                    ? isEn
                      ? "Download Halo macOS Beta"
                      : "下载 Halo macOS 内测版"
                    : isEn
                      ? `Wave 1 Beta (First ${betaLimit}) · View Status`
                      : `首批内测仅开放前 ${betaLimit} 名 · 查看进度`}
                </span>
              </span>
              <span
                className={`inline-flex shrink-0 items-center gap-1 text-[12.5px] font-medium ${
                  isBetaEligible ? "text-[#a7f3d0]" : "text-ink-muted"
                }`}
              >
                <span>
                  {isBetaEligible
                    ? isEn
                      ? "Pre-flight check"
                      : "环境检测与下载"
                    : `#${String(member.position).padStart(3, "0")}`}
                </span>
                <span
                  aria-hidden="true"
                  className="transition-transform duration-150 group-hover:translate-x-0.5"
                >
                  →
                </span>
              </span>
            </button>
          );
        })()}

        {/* Minimalist frosted daylight user-group entry */}
        <button
          type="button"
          onClick={() => setCommunityDialogOpen(true)}
          className={`group mt-2.5 flex h-10 w-full cursor-pointer items-center justify-between gap-3 rounded-full px-3.5 text-[13.5px] outline-none select-none transition-[background-color,box-shadow,color] duration-150 ${
            isSky
              ? "bg-white/88 text-[#161b18] shadow-[0_10px_28px_-12px_rgba(12,32,26,0.28),0_0_0_0.5px_rgba(255,255,255,0.92)] backdrop-blur-xl hover:bg-white"
              : "bg-white/92 text-[#161b18] shadow-[0_8px_22px_-12px_rgba(20,38,28,0.14),0_0_0_0.5px_rgba(35,108,78,0.16)] backdrop-blur-xl hover:bg-white"
          }`}
        >
          <span className="flex min-w-0 items-center gap-2">
            <QrCodeIcon className="h-3.5 w-3.5 shrink-0 text-[#236c4e]" />
            <span className="truncate font-medium text-[#161b18]">
              {dict.waitlist.joinGroupButton}
            </span>
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 text-[12.5px] text-ink-muted transition-colors duration-150 group-hover:text-[#236c4e]">
            <span>{dict.waitlist.joinGroupSublabel}</span>
            <span
              aria-hidden="true"
              className="transition-transform duration-150 group-hover:translate-x-0.5"
            >
              →
            </span>
          </span>
        </button>

        {/* Open Base UI preference selectors — auto-save on change, zero extra buttons or text wall */}
        {!compact ? (
          <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
            <HaloSelect
              value={currentWorkflow}
              onValueChange={(next) => void persistPreference(next, currentProvider)}
              options={workflowOptions}
              prefix={isEn ? "Focus" : "场景"}
              ariaLabel={dict.waitlist.workflowLabel}
              tone={tone}
              disabled={savingProfile}
            />
            <HaloSelect
              value={currentProvider}
              onValueChange={(next) => void persistPreference(currentWorkflow, next)}
              options={providerOptions}
              prefix={isEn ? "Model" : "模型"}
              ariaLabel={dict.waitlist.providerLabel}
              tone={tone}
              disabled={savingProfile}
            />
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="mx-auto w-full min-w-0 max-w-full sm:max-w-[520px]">
      <form
        onSubmit={handleSubmit}
        noValidate
        className="group relative flex w-full min-w-0 max-w-full flex-row items-center gap-1.5 rounded-full p-1.5 pl-3.5 sm:pl-5"
      >
        {/* Separate frosted pill background from input compositing layer to prevent iOS WebKit caret drift */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-full bg-white/95 shadow-[0_20px_50px_-18px_rgba(15,35,68,0.22),0_0_0_0.5px_rgba(255,255,255,0.95)] transition-[background-color,box-shadow] duration-200 group-focus-within:bg-white group-focus-within:shadow-[0_24px_60px_-18px_rgba(15,35,68,0.28),0_0_0_1px_rgba(17,24,39,0.18)] sm:bg-white/92 sm:backdrop-blur-2xl"
        />
        <label htmlFor={inputId} className="sr-only">
          {dict.hero.emailPlaceholder}
        </label>
        <MailIcon className="relative z-10 h-4 w-4 shrink-0 text-ink-muted/80" />
        <input
          id={inputId}
          type="email"
          inputMode="email"
          autoComplete="email"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            if (error) setError(null);
          }}
          placeholder={dict.hero.emailPlaceholder}
          className="relative z-10 w-full min-w-0 flex-1 appearance-none rounded-none border-0 bg-transparent py-2.5 pr-1 text-[16px] leading-[1.35] text-ink caret-[#236c4e] placeholder:text-ink-muted outline-none"
        />
        <button
          type="submit"
          disabled={submitting}
          className="relative z-10 inline-flex h-11 shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-full bg-[#1b2a23] px-4 text-[14px] font-medium text-[#fcfbf8] transition-colors duration-150 hover:bg-[#263a31] disabled:cursor-not-allowed disabled:opacity-65 sm:px-5 sm:text-[15px]"
        >
          <span>{submitting ? dict.hero.submittingLabel : dict.hero.submitLabel}</span>
          {!submitting ? (
            <kbd className="hidden rounded-full bg-white/14 px-1.5 py-0.5 font-mono text-[11.5px] font-medium text-white/80 sm:inline-block">
              ↵
            </kbd>
          ) : null}
        </button>
      </form>
      {error ? (
        <div className="mt-2.5 flex justify-center">
          <p
            role="alert"
            className={
              isSky
                ? "inline-flex items-center rounded-full bg-white/94 px-3.5 py-1 text-[13px] font-medium text-[#b91c1c] shadow-sm backdrop-blur-md"
                : "text-center text-[13.5px] font-medium text-[#b91c1c]"
            }
          >
            {error}
          </p>
        </div>
      ) : null}
    </div>
  );
}
