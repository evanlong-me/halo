"use client";

import { useState } from "react";
import { CheckIcon, CopyIcon, TerminalIcon } from "./halo-logo";
import { useI18n } from "./i18n-context";

const CLONE_COMMAND = "git clone https://github.com/evanlong-me/halo.git";

export function GitClonePill({ tone = "sky" }: { tone?: "sky" | "light" }) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const isSky = tone === "sky";
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(CLONE_COMMAND);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      aria-label={isEn ? "Copy git clone command" : "复制 git clone 命令"}
      className={`group inline-flex h-10 max-w-full cursor-pointer items-center gap-2.5 rounded-full px-3.5 text-left font-mono text-[12.5px] transition-[background-color,box-shadow,color] duration-150 ${
        isSky
          ? "bg-white/14 text-white/95 ring-1 ring-white/25 backdrop-blur-xl hover:bg-white/22"
          : "bg-white/88 text-ink ring-1 ring-ink/[0.1] backdrop-blur-xl hover:bg-white"
      }`}
    >
      <TerminalIcon
        className={`h-3.5 w-3.5 shrink-0 ${isSky ? "text-white/75" : "text-[#236c4e]"}`}
      />
      <code className="truncate">{CLONE_COMMAND}</code>
      <span
        className={`inline-flex shrink-0 items-center gap-1 pl-1 font-sans text-[12px] font-medium ${
          copied
            ? isSky
              ? "text-[#6ee7b7]"
              : "text-[#236c4e]"
            : isSky
              ? "text-white/75 group-hover:text-white"
              : "text-ink-muted group-hover:text-ink"
        }`}
      >
        {copied ? (
          <>
            <CheckIcon className="h-3.5 w-3.5" />
            <span>{isEn ? "Copied" : "已复制"}</span>
          </>
        ) : (
          <CopyIcon className="h-3.5 w-3.5" />
        )}
      </span>
    </button>
  );
}
