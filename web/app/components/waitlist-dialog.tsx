"use client";

import { Dialog } from "@base-ui/react/dialog";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { HaloPointerMark } from "./halo-logo";
import { useI18n } from "./i18n-context";
import { useWaitlist } from "./waitlist-context";

function WaitlistOtpForm({
  pendingEmail,
  cooldownSec,
  onClose,
  verifyOtp,
  resendOtp,
}: {
  pendingEmail: string;
  cooldownSec: number;
  onClose: () => void;
  verifyOtp: (code: string) => Promise<{ ok: true } | { ok: false; message: string }>;
  resendOtp: () => Promise<{ ok: true } | { ok: false; message: string }>;
}) {
  const { dict } = useI18n();
  const [digits, setDigits] = useState<string[]>(["", "", "", "", "", ""]);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      inputRefs.current[0]?.focus();
    }, 40);
    return () => window.clearTimeout(timer);
  }, []);

  const code = digits.join("");

  const handleDigitChange = (idx: number, raw: string) => {
    const clean = raw.replace(/\D/g, "");
    setError(null);
    if (!clean) {
      const next = [...digits];
      next[idx] = "";
      setDigits(next);
      return;
    }

    if (clean.length > 1) {
      const next = [...digits];
      for (let i = 0; i < 6 && i < clean.length; i += 1) {
        next[i] = clean[i] ?? "";
      }
      setDigits(next);
      const focusIdx = Math.min(5, clean.length);
      inputRefs.current[focusIdx]?.focus();
      return;
    }

    const next = [...digits];
    next[idx] = clean;
    setDigits(next);
    if (idx < 5) {
      inputRefs.current[idx + 1]?.focus();
    }
  };

  const handleKeyDown = (idx: number, key: string) => {
    if (key === "Backspace" && !digits[idx] && idx > 0) {
      const next = [...digits];
      next[idx - 1] = "";
      setDigits(next);
      inputRefs.current[idx - 1]?.focus();
    } else if (key === "ArrowLeft" && idx > 0) {
      inputRefs.current[idx - 1]?.focus();
    } else if (key === "ArrowRight" && idx < 5) {
      inputRefs.current[idx + 1]?.focus();
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || code.length !== 6) return;
    setSubmitting(true);
    setError(null);
    const res = await verifyOtp(code);
    setSubmitting(false);
    if (!res.ok) {
      setError(res.message);
    }
  };

  const handleResend = async () => {
    if (resending || cooldownSec > 0) return;
    setResending(true);
    setError(null);
    const res = await resendOtp();
    setResending(false);
    if (!res.ok) {
      setError(res.message);
    }
  };

  return (
    <>
      <Dialog.Description className="mt-3 text-[15px] leading-relaxed text-ink-secondary">
        {dict.waitlist.dialogDesc(pendingEmail)}
      </Dialog.Description>

      <form onSubmit={handleSubmit} className="mt-5">
        <span className="block text-[14px] font-medium text-ink-secondary">
          {dict.waitlist.codeLabel}
        </span>
        <div className="mt-2.5 grid grid-cols-6 gap-2">
          {digits.map((digit, idx) => (
            <input
              key={idx}
              ref={(el) => {
                inputRefs.current[idx] = el;
              }}
              type="text"
              inputMode="numeric"
              autoComplete={idx === 0 ? "one-time-code" : "off"}
              maxLength={6}
              aria-label={`${dict.waitlist.codeLabel} ${idx + 1}`}
              value={digit}
              onChange={(e) => handleDigitChange(idx, e.target.value)}
              onKeyDown={(e) => handleKeyDown(idx, e.key)}
              className="h-13 w-full rounded-xl border border-ink/[0.12] bg-ink/[0.03] text-center font-mono text-[22px] font-semibold text-ink outline-none transition-colors duration-150 focus:border-[#2563a8]/55 focus:bg-surface dark:focus:border-[#7cc4fa]/60"
            />
          ))}
        </div>

        {error ? (
          <p role="alert" className="mt-3 text-[14px] text-[#dc2626] dark:text-[#f87171]">
            {error}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={submitting || code.length !== 6}
          className="mt-5 h-11 w-full rounded-xl bg-[#111318] text-[15px] font-semibold text-white transition-colors duration-150 hover:bg-[#232936] disabled:cursor-not-allowed disabled:opacity-45 dark:bg-[#f1f5fa] dark:text-[#0b111b] dark:hover:bg-white"
        >
          {submitting ? dict.waitlist.verifyingButton : dict.waitlist.verifyButton}
        </button>
      </form>

      <div className="mt-4 flex items-center justify-between border-t border-ink/[0.08] pt-4 text-[14px]">
        <button
          type="button"
          onClick={onClose}
          className="text-ink-muted transition-colors duration-150 hover:text-ink"
        >
          {dict.waitlist.changeEmail}
        </button>
        <button
          type="button"
          disabled={cooldownSec > 0 || resending}
          onClick={() => void handleResend()}
          className="font-medium text-ink-secondary tabular-nums transition-colors duration-150 hover:text-ink disabled:cursor-not-allowed disabled:text-ink-muted"
        >
          {cooldownSec > 0
            ? dict.waitlist.resendCountdown(cooldownSec)
            : dict.waitlist.resendButton}
        </button>
      </div>
    </>
  );
}

export function WaitlistVerifyDialog() {
  const { dict } = useI18n();
  const {
    dialogOpen,
    setDialogOpen,
    pendingEmail,
    cooldownSec,
    verifyOtp,
    resendOtp,
  } = useWaitlist();

  return (
    <Dialog.Root open={dialogOpen} onOpenChange={setDialogOpen}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-[#0d192b]/35 backdrop-blur-md transition-opacity duration-200 dark:bg-[#040811]/65" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 w-[calc(100%-2rem)] max-w-[440px] -translate-x-1/2 -translate-y-1/2 rounded-2xl bg-white/92 p-6 text-ink shadow-[0_32px_90px_-20px_rgba(15,35,68,0.28),0_0_0_0.5px_rgba(17,24,39,0.08)] backdrop-blur-2xl outline-none dark:bg-[#111926]/94 dark:shadow-[0_36px_96px_-20px_rgba(2,6,14,0.75),0_0_0_0.5px_rgba(168,206,248,0.18)]">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <HaloPointerMark className="h-5 w-5 text-ink" />
              <Dialog.Title className="text-[18px] font-semibold tracking-[-0.02em] text-ink">
                {dict.waitlist.dialogTitle}
              </Dialog.Title>
            </div>
            <Dialog.Close
              aria-label={dict.waitlist.closeLabel}
              className="rounded-lg px-2 py-1 text-[14px] text-ink-muted transition-colors duration-150 hover:bg-ink/[0.06] hover:text-ink"
            >
              Esc
            </Dialog.Close>
          </div>

          {dialogOpen ? (
            <WaitlistOtpForm
              key={pendingEmail}
              pendingEmail={pendingEmail}
              cooldownSec={cooldownSec}
              onClose={() => setDialogOpen(false)}
              verifyOtp={verifyOtp}
              resendOtp={resendOtp}
            />
          ) : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
