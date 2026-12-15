"use client";

import { useState, type FormEvent } from "react";
import { HALO_PROVIDERS } from "@/lib/halo-catalog";
import {
  WORKFLOW_OPTIONS,
  type PreferredProvider,
  type WaitlistWorkflow,
} from "@/lib/waitlist-db";
import { useI18n } from "./i18n-context";
import { useWaitlist } from "./waitlist-context";

export function WaitlistBar({
  inputId = "waitlist-email",
  compact = false,
}: {
  inputId?: string;
  compact?: boolean;
}) {
  const { dict } = useI18n();
  const { member, requestOtp, updateProfile, leaveWaitlist } = useWaitlist();
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
    const currentWorkflow = workflow === "general" && member.workflow !== "general" ? member.workflow : workflow;
    const currentProvider = provider === "any" && member.preferredProvider !== "any" ? member.preferredProvider : provider;

    return (
      <div className="mx-auto w-full max-w-[560px] rounded-2xl border border-white/14 bg-white/[0.04] p-5 text-left shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_20px_50px_rgba(0,0,0,0.45)] backdrop-blur-xl">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="h-2 w-2 rounded-full bg-emerald shadow-[0_0_12px_rgba(52,211,153,0.7)]"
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
        <p className="mt-1.5 text-[14px] leading-relaxed text-ink-secondary">
          {dict.waitlist.passSubtitle(member.maskedEmail)}
        </p>

        {!compact ? (
          <div className="mt-4 border-t border-white/[0.08] pt-4">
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
                  className="h-10 rounded-xl border border-white/12 bg-[#111117] px-3 text-[14px] text-ink outline-none transition-colors duration-150 focus:border-white/30"
                >
                  {WORKFLOW_OPTIONS.map((key) => (
                    <option key={key} value={key} className="bg-[#111117] text-ink">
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
                  className="h-10 rounded-xl border border-white/12 bg-[#111117] px-3 text-[14px] text-ink outline-none transition-colors duration-150 focus:border-white/30"
                >
                  <option value="any" className="bg-[#111117] text-ink">
                    {dict.waitlist.providerAny}
                  </option>
                  {HALO_PROVIDERS.map((p) => (
                    <option key={p.id} value={p.id} className="bg-[#111117] text-ink">
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className="text-[14px] text-emerald">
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
                className="rounded-xl bg-ink px-4 py-2 text-[14px] font-semibold text-[#09090b] transition-colors duration-150 hover:bg-[#e4e4e7] disabled:opacity-60"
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
    <div className="mx-auto w-full max-w-[520px]">
      <form
        onSubmit={handleSubmit}
        noValidate
        className="group relative flex flex-col gap-2 rounded-2xl border border-white/15 bg-[#111117]/88 p-1.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.14),0_20px_56px_rgba(0,0,0,0.65)] backdrop-blur-xl transition-colors duration-200 focus-within:border-[#ff6363]/55 sm:flex-row sm:items-center"
      >
        <label htmlFor={inputId} className="sr-only">
          {dict.hero.emailPlaceholder}
        </label>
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
          className="h-11 min-w-0 flex-1 bg-transparent px-3.5 text-[16px] text-ink placeholder:text-ink-muted outline-none"
        />
        <button
          type="submit"
          disabled={submitting}
          className="inline-flex h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-ink px-5 text-[15px] font-semibold text-[#09090b] shadow-[0_1px_2px_rgba(0,0,0,0.4)] transition-colors duration-150 hover:bg-[#e4e4e7] disabled:cursor-not-allowed disabled:opacity-65"
        >
          <span>{submitting ? dict.hero.submittingLabel : dict.hero.submitLabel}</span>
          {!submitting ? (
            <kbd className="hidden rounded border border-black/15 bg-black/[0.06] px-1.5 py-0.5 font-mono text-[12px] font-medium text-black/65 sm:inline-block">
              ↵
            </kbd>
          ) : null}
        </button>
      </form>
      {error ? (
        <p role="alert" className="mt-2.5 text-center text-[14px] text-[#ff7d7d]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
