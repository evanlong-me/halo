"use client";

import { useState, type FormEvent } from "react";
import { HALO_PROVIDERS } from "@/lib/halo-catalog";
import {
  WORKFLOW_OPTIONS,
  type PreferredProvider,
  type WaitlistWorkflow,
} from "@/lib/waitlist-db";
import { CheckIcon, CopyIcon, MailIcon, TicketIcon } from "./halo-logo";
import { useI18n } from "./i18n-context";
import { useWaitlist } from "./waitlist-context";

export function WaitlistBar({
  inputId = "waitlist-email",
  compact = false,
}: {
  inputId?: string;
  compact?: boolean;
}) {
  const { dict, locale } = useI18n();
  const isEn = locale === "en";
  const { member, requestOtp, updateProfile, leaveWaitlist } = useWaitlist();
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedPromo, setCopiedPromo] = useState(false);

  const [workflow, setWorkflow] = useState<WaitlistWorkflow>(member?.workflow ?? "general");
  const [provider, setProvider] = useState<PreferredProvider>(
    member?.preferredProvider ?? "any",
  );
  const [savingProfile, setSavingProfile] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);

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
    const isEarlyBird = member.position <= 100;
    const currentWorkflow =
      workflow === "general" && member.workflow !== "general" ? member.workflow : workflow;
    const currentProvider =
      provider === "any" && member.preferredProvider !== "any"
        ? member.preferredProvider
        : provider;

    return (
      <div className="halo-view-enter halo-glass-light mx-auto w-full max-w-[540px] rounded-2xl p-5 text-left text-ink">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="h-2 w-2 rounded-full bg-[#1f7a5c]"
            />
            <p className="text-[16px] font-semibold tracking-[-0.015em] text-ink tabular-nums">
              {dict.waitlist.passTitle(queueLabel)}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void leaveWaitlist()}
            className="text-[14px] text-ink-muted transition-colors duration-150 hover:text-ink"
          >
            {dict.waitlist.leaveWaitlist}
          </button>
        </div>

        {isEarlyBird ? (
          <p className="mt-1.5 text-[14px] font-medium text-[#236c4e]">
            {dict.waitlist.passEarlyBirdNote}
          </p>
        ) : null}

        {member.promoCode ? (
          <div className="mt-3 flex items-center justify-between gap-3 rounded-xl bg-[#236c4e]/[0.07] px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-2.5">
              <TicketIcon className="h-4 w-4 shrink-0 text-[#236c4e]" />
              <div className="min-w-0">
                <p className="truncate font-mono text-[14px] font-semibold tracking-[0.06em] text-ink">
                  {member.promoCode}
                </p>
                <p className="text-[12px] text-ink-muted">
                  {isEn ? "50% universal voucher · Single-use, never expires" : "50% 通用折扣券 · 一次性有效，永不过期"}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                if (!member.promoCode) return;
                void navigator.clipboard?.writeText(member.promoCode);
                setCopiedPromo(true);
                window.setTimeout(() => setCopiedPromo(false), 1800);
              }}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-white/85 px-3 py-1.5 text-[12.5px] font-medium text-ink transition-colors hover:bg-white"
            >
              {copiedPromo ? (
                <>
                  <CheckIcon className="h-3.5 w-3.5 text-[#236c4e]" />
                  <span>{isEn ? "Copied" : "已复制"}</span>
                </>
              ) : (
                <>
                  <CopyIcon className="h-3.5 w-3.5 text-ink-secondary" />
                  <span>{isEn ? "Copy" : "复制"}</span>
                </>
              )}
            </button>
          </div>
        ) : null}

        <p className="mt-1.5 text-[14px] leading-relaxed text-ink-secondary">
          {dict.waitlist.passSubtitle(member.maskedEmail)}
        </p>

        {!compact ? (
          <div className="mt-4 border-t border-ink/[0.08] pt-4">
            <p className="text-[14px] text-ink-secondary">{dict.waitlist.profilePrompt}</p>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <label className="flex flex-col gap-1.5">
                <span className="text-[14px] text-ink-muted">{dict.waitlist.workflowLabel}</span>
                <select
                  value={currentWorkflow}
                  onChange={(e) => {
                    setWorkflow(e.target.value as WaitlistWorkflow);
                    setSavedNotice(false);
                  }}
                  className="h-10 rounded-xl bg-ink/[0.05] px-3 text-[14px] text-ink outline-none transition-colors duration-150 focus:bg-ink/[0.08]"
                >
                  {WORKFLOW_OPTIONS.map((key) => (
                    <option key={key} value={key} className="bg-surface text-ink">
                      {dict.waitlist.workflows[key]}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1.5">
                <span className="text-[14px] text-ink-muted">{dict.waitlist.providerLabel}</span>
                <select
                  value={currentProvider}
                  onChange={(e) => {
                    setProvider(e.target.value as PreferredProvider);
                    setSavedNotice(false);
                  }}
                  className="h-10 rounded-xl bg-ink/[0.05] px-3 text-[14px] text-ink outline-none transition-colors duration-150 focus:bg-ink/[0.08]"
                >
                  <option value="any" className="bg-surface text-ink">
                    {dict.waitlist.providerAny}
                  </option>
                  {HALO_PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id} className="bg-surface text-ink">
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className="text-[14px] text-ink-secondary">
                {savedNotice ? dict.waitlist.savedProfile : ""}
              </span>
              <button
                type="button"
                disabled={savingProfile}
                onClick={async () => {
                  setSavingProfile(true);
                  const ok = await updateProfile({
                    workflow: currentWorkflow,
                    preferredProvider: currentProvider,
                  });
                  setSavingProfile(false);
                  if (ok) setSavedNotice(true);
                }}
                className="rounded-full bg-[#1b2a23] px-5 py-2 text-[14px] font-medium text-[#fcfbf8] transition-colors duration-150 hover:bg-[#263a31] disabled:opacity-60"
              >
                {dict.waitlist.saveProfile}
              </button>
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="mx-auto w-full sm:max-w-[520px]">
      <form
        onSubmit={handleSubmit}
        noValidate
        className="flex flex-row items-center gap-1.5 rounded-full bg-white/92 p-1.5 pl-4 shadow-[0_20px_50px_-18px_rgba(15,35,68,0.22),0_0_0_0.5px_rgba(255,255,255,0.95)] backdrop-blur-2xl transition-[background-color,box-shadow] duration-200 focus-within:bg-white focus-within:shadow-[0_24px_60px_-18px_rgba(15,35,68,0.28),0_0_0_1px_rgba(17,24,39,0.18)] sm:pl-5"
      >
        <label htmlFor={inputId} className="sr-only">
          {dict.hero.emailPlaceholder}
        </label>
        <MailIcon className="h-4 w-4 shrink-0 text-ink-muted/80" />
        <input
          id={inputId}
          type="email"
          inputMode="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => {
            setEmail(e.target.value);
            if (error) setError(null);
          }}
          placeholder={dict.hero.emailPlaceholder}
          className="h-11 min-w-0 flex-1 bg-transparent pr-1 text-[15px] text-ink placeholder:text-ink-muted outline-none sm:text-[16px]"
        />
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex h-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full bg-[#1b2a23] px-4.5 text-[14.5px] font-medium text-[#fcfbf8] transition-colors duration-150 hover:bg-[#263a31] disabled:cursor-not-allowed disabled:opacity-65 sm:px-5 sm:text-[15px]"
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
        <p role="alert" className="mt-2.5 text-center text-[14px] text-[#dc2626]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
