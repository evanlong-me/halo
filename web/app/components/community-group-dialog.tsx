"use client";
/* eslint-disable @next/next/no-img-element */

import { Dialog } from "@base-ui/react/dialog";
import { HaloPointerMark } from "./halo-logo";
import { useI18n } from "./i18n-context";
import { useWaitlist } from "./waitlist-context";

const COMMUNITY_QR_SRC = "/wechat-group-qr.png";

export function CommunityGroupDialog() {
  const { dict } = useI18n();
  const { member, communityDialogOpen, setCommunityDialogOpen } = useWaitlist();
  const open = Boolean(member) && communityDialogOpen;

  return (
    <Dialog.Root open={open} onOpenChange={setCommunityDialogOpen}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-[#0d192b]/28 backdrop-blur-md transition-opacity duration-200" />
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4">
          <Dialog.Popup className="pointer-events-auto w-full max-w-[336px] rounded-[24px] bg-[#fcfbf8]/98 p-6 text-ink shadow-[0_28px_80px_-20px_rgba(15,35,68,0.22),0_0_0_0.5px_rgba(17,24,39,0.07)] outline-none sm:bg-white/95 sm:backdrop-blur-2xl">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <HaloPointerMark className="h-[18px] w-[18px] shrink-0 text-ink" />
                <Dialog.Title className="text-[16px] font-semibold tracking-[-0.02em] text-ink">
                  {dict.waitlist.groupDialogTitle}
                </Dialog.Title>
              </div>
              <Dialog.Close
                aria-label={dict.waitlist.closeLabel}
                className="shrink-0 cursor-pointer rounded-lg px-2 py-1 text-[13px] text-ink-muted transition-colors duration-150 hover:bg-ink/[0.05] hover:text-ink"
              >
                Esc
              </Dialog.Close>
            </div>

            <Dialog.Description className="mt-1.5 text-[13.5px] leading-relaxed text-ink-muted">
              {dict.waitlist.groupDialogDesc}
            </Dialog.Description>

            {/* Transparent RGBA QR cutout floats cleanly inside a soft daytime porcelain container */}
            <div className="mt-4 flex justify-center rounded-2xl bg-[#f3f6f0]/80 p-5 ring-1 ring-[#236c4e]/[0.08]">
              <img
                src={COMMUNITY_QR_SRC}
                alt={dict.waitlist.groupQrAlt}
                width={481}
                height={544}
                decoding="async"
                className="max-h-[min(280px,50dvh)] w-full object-contain"
              />
            </div>
          </Dialog.Popup>
        </div>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
