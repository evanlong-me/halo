"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from "react";
import type { PreferredProvider, WaitlistWorkflow } from "@/lib/waitlist-db";
import { useI18n } from "./i18n-context";

export interface BoundDeviceClient {
  deviceName: string;
  boundAt: number;
  lastSeenAt: number;
}

export interface WaitlistMemberClient {
  position: number;
  maskedEmail: string;
  workflow: WaitlistWorkflow;
  preferredProvider: PreferredProvider;
  promoCode?: string | null;
  verifiedAt: number;
  betaEligible?: boolean;
  betaReason?: string;
  betaLimit?: number;
  boundDevice?: BoundDeviceClient | null;
}

interface WaitlistContextValue {
  totalCount: number;
  member: WaitlistMemberClient | null;
  loading: boolean;
  dialogOpen: boolean;
  communityDialogOpen: boolean;
  downloadDialogOpen: boolean;
  pendingEmail: string;
  cooldownSec: number;
  setDialogOpen: (open: boolean) => void;
  setCommunityDialogOpen: (open: boolean) => void;
  setDownloadDialogOpen: (open: boolean) => void;
  requestOtp: (email: string) => Promise<{ ok: true } | { ok: false; message: string }>;
  verifyOtp: (code: string) => Promise<{ ok: true } | { ok: false; message: string }>;
  resendOtp: () => Promise<{ ok: true } | { ok: false; message: string }>;
  updateProfile: (patch: {
    workflow?: WaitlistWorkflow;
    preferredProvider?: PreferredProvider;
  }) => Promise<boolean>;
  leaveWaitlist: () => Promise<void>;
}

const WaitlistContext = createContext<WaitlistContextValue | null>(null);

export function WaitlistProvider({
  initialCount,
  children,
}: {
  initialCount: number;
  children: ReactNode;
}) {
  const { locale, dict } = useI18n();
  const [totalCount, setTotalCount] = useState(initialCount);
  const [member, setMember] = useState<WaitlistMemberClient | null>(null);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [communityDialogOpen, setCommunityDialogOpen] = useState(false);
  const [downloadDialogOpen, setDownloadDialogOpen] = useState(false);

  useEffect(() => {
    try {
      if (new URLSearchParams(window.location.search).get("beta") !== "download") {
        return;
      }
      const timer = window.setTimeout(() => {
        setDownloadDialogOpen(true);
      }, 60);
      return () => window.clearTimeout(timer);
    } catch {
      return;
    }
  }, []);
  const [pendingEmail, setPendingEmail] = useState("");
  const [cooldownSec, setCooldownSec] = useState(0);

  useEffect(() => {
    let active = true;
    fetch("/api/waitlist", { cache: "no-store" })
      .then((res) =>
        res.ok
          ? (res.json() as Promise<{
              ok?: boolean;
              joined?: boolean;
              totalCount?: number;
              member?: WaitlistMemberClient;
            }>)
          : null,
      )
      .then((data) => {
          if (!active || !data?.ok) return;
          if (typeof data.totalCount === "number") {
            setTotalCount(data.totalCount);
          }
          if (data.joined && data.member) {
            setMember(data.member);
          }
        },
      )
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = window.setInterval(() => {
      setCooldownSec((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSec]);

  const mapError = useCallback(
    (code: string | undefined, retryAfterSec?: number): string => {
      if (code === "invalid_email") return dict.waitlist.errors.invalidEmail;
      if (code === "rate_limited") {
        return dict.waitlist.errors.rateLimited(retryAfterSec ?? 60);
      }
      if (code === "invalid_code") return dict.waitlist.errors.invalidCode;
      if (code === "invalid_or_expired_code") return dict.waitlist.errors.expiredCode;
      if (code === "recipient_suppressed") {
        return dict.waitlist.errors.recipientSuppressed;
      }
      if (code === "mail_unavailable" || code === "storage_unavailable") {
        return dict.waitlist.errors.mailUnavailable;
      }
      return dict.waitlist.errors.generic;
    },
    [dict],
  );

  const requestOtp = useCallback(
    async (rawEmail: string): Promise<{ ok: true } | { ok: false; message: string }> => {
      const email = rawEmail.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
        return { ok: false, message: dict.waitlist.errors.invalidEmail };
      }
      try {
        const res = await fetch("/api/waitlist/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "request", email, locale }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          error?: string;
          retryAfterSec?: number;
          cooldownSec?: number;
        };
        if (!res.ok || !data.ok) {
          if (data.error === "rate_limited" && typeof data.retryAfterSec === "number") {
            setCooldownSec(data.retryAfterSec);
          }
          return { ok: false, message: mapError(data.error, data.retryAfterSec) };
        }
        setPendingEmail(email);
        setCooldownSec(data.cooldownSec ?? 60);
        setDialogOpen(true);
        return { ok: true };
      } catch {
        return { ok: false, message: dict.waitlist.errors.generic };
      }
    },
    [dict, locale, mapError],
  );

  const verifyOtp = useCallback(
    async (code: string): Promise<{ ok: true } | { ok: false; message: string }> => {
      try {
        const res = await fetch("/api/waitlist/verify", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "verify",
            email: pendingEmail,
            code: code.trim(),
            locale,
          }),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          error?: string;
          totalCount?: number;
          member?: WaitlistMemberClient;
        };
        if (!res.ok || !data.ok || !data.member) {
          return { ok: false, message: mapError(data.error) };
        }
        setMember(data.member);
        if (typeof data.totalCount === "number") {
          setTotalCount(data.totalCount);
        }
        setDialogOpen(false);
        return { ok: true };
      } catch {
        return { ok: false, message: dict.waitlist.errors.generic };
      }
    },
    [dict, locale, mapError, pendingEmail],
  );

  const resendOtp = useCallback(async () => {
    if (!pendingEmail) return { ok: false as const, message: dict.waitlist.errors.invalidEmail };
    return requestOtp(pendingEmail);
  }, [dict, pendingEmail, requestOtp]);

  const updateProfile = useCallback(
    async (patch: {
      workflow?: WaitlistWorkflow;
      preferredProvider?: PreferredProvider;
    }): Promise<boolean> => {
      try {
        const res = await fetch("/api/waitlist", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(patch),
        });
        const data = (await res.json()) as { ok?: boolean; member?: WaitlistMemberClient };
        if (res.ok && data.ok && data.member) {
          setMember(data.member);
          return true;
        }
        return false;
      } catch {
        return false;
      }
    },
    [],
  );

  const leaveWaitlist = useCallback(async () => {
    try {
      const res = await fetch("/api/waitlist", { method: "DELETE" });
      const data = (await res.json()) as { ok?: boolean; totalCount?: number };
      setMember(null);
      setCommunityDialogOpen(false);
      if (typeof data.totalCount === "number") {
        setTotalCount(data.totalCount);
      }
    } catch {
      // Ignore network error
    }
  }, []);

  return (
    <WaitlistContext.Provider
      value={{
        totalCount,
        member,
        loading,
        dialogOpen,
        communityDialogOpen,
        downloadDialogOpen,
        pendingEmail,
        cooldownSec,
        setDialogOpen,
        setCommunityDialogOpen,
        setDownloadDialogOpen,
        requestOtp,
        verifyOtp,
        resendOtp,
        updateProfile,
        leaveWaitlist,
      }}
    >
      {children}
    </WaitlistContext.Provider>
  );
}

export function useWaitlist(): WaitlistContextValue {
  const ctx = useContext(WaitlistContext);
  if (!ctx) {
    throw new Error("useWaitlist must be used inside WaitlistProvider");
  }
  return ctx;
}
