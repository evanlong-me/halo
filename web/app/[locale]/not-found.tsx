import type { Metadata } from "next";
import Link from "next/link";
import { HaloPointerMark } from "../components/halo-logo";

export const metadata: Metadata = {
  title: "404",
  robots: { index: false, follow: false },
};

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center bg-canvas px-6 text-center text-ink">
      <HaloPointerMark className="h-7 w-7 text-ink" />
      <h1 className="mt-6 text-[28px] font-semibold tracking-[-0.03em] text-ink">
        Page not found
      </h1>
      <p className="mt-2 max-w-[42ch] text-[16px] text-ink-secondary">
        The requested route does not exist on Halo.
      </p>
      <Link
        href="/en"
        className="mt-6 inline-flex h-10 items-center rounded-xl bg-ink px-5 text-[14px] font-semibold text-canvas transition-opacity duration-150 hover:opacity-90"
      >
        Return home
      </Link>
    </main>
  );
}
