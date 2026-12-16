"use client";
/* eslint-disable @next/next/no-img-element */

import { Dialog } from "@base-ui/react/dialog";
import { DownloadIcon, HaloPointerMark } from "./halo-logo";
import { useI18n } from "./i18n-context";
import { useWaitlist } from "./waitlist-context";

const COMMUNITY_QR_SRC = "/wechat-group-qr.jpg";

export function CommunityGroupDialog() {
  const { dict } = useI18n();
  const { member, communityDialogOpen, setCommunityDialogOpen } = useWaitlist();
  const open = Boolean(member) && communityDialogOpen;

  return (
    <Dialog.Root open={open} onOpenChange={setCommunityDialogOpen}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-[#0d192b]/38 backdrop-blur-md transition-opacity duration-200" />
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4">
          <Dialog.Popup className="pointer-events-auto flex max-h-[calc(100dvh-2rem)] w-full max-w-[396px] flex-col overflow-y-auto rounded-2xl bg-[#fcfbf8]/98 p-5 text-ink shadow-[0_32px_90px_-20px_rgba(15,35,68,0.3),0_0_0_0.5px_rgba(17,24,39,0.08)] outline-none sm:bg-white/95 sm:p-6 sm:backdrop-blur-2xl">
            <div className="flex items-start justify-between gap-4">
              <div className="flex items-center gap-2.5">
                <HaloPointerMark className="h-5 w-5 shrink-0 text-[#236c4e]" />
                <Dialog.Title className="text-[17.5px] font-semibold tracking-[-0.02em] text-ink">
                  {dict.waitlist.groupDialogTitle}
                </Dialog.Title>
              </div>
              <Dialog.Close
                aria-label={dict.waitlist.closeLabel}
                className="shrink-0 cursor-pointer rounded-lg px-2 py-1 text-[14px] text-ink-muted transition-colors duration-150 hover:bg-ink/[0.06] hover:text-ink"
              >
                Esc
              </Dialog.Close>
            </div>

            <Dialog.Description className="mt-2.5 text-[14px] leading-relaxed text-ink-secondary">
              {dict.waitlist.groupDialogDesc}
            </Dialog.Description>

            {/* Keep the native <img> interactive (no select-none / pointer-events-none) so mobile WeChat long-press recognition works directly */}
            <div className="mt-4 flex justify-center overflow-hidden rounded-2xl bg-[#191919] p-2.5 ring-1 ring-ink/[0.1] shadow-[0_16px_36px_-14px_rgba(14,34,26,0.26)]">
              <img
                src={COMMUNITY_QR_SRC}
                alt={dict.waitlist.groupQrAlt}
                width={673}
                height={1024}
                decoding="async"
                className="max-h-[min(410px,54dvh)] w-auto rounded-xl object-contain"
              />
            </div>

            <div className="mt-4 flex items-center justify-between gap-3 border-t border-ink/[0.08] pt-3.5">
              <p className="text-[12.5px] leading-snug text-ink-muted">
                {dict.waitlist.groupMobileHint}
              </p>
              <a
                href={COMMUNITY_QR_SRC}
                download="halo-beta-group-qr.jpg"
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-[#236c4e]/[0.1] px-3 text-[12.5px] font-medium text-[#1b4e38] transition-colors duration-150 hover:bg-[#236c4e]/[0.18]"
              >
                <DownloadIcon className="h-3.5 w-3.5" />
                <span>{dict.waitlist.groupSaveQr}</span>
              </a>
            </div>
          </Dialog.Popup>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
