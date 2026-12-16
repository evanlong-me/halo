"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface SmoothTabItem<T extends string> {
  id: T;
  label: string;
}

/**
 * Reusable spring-gliding sliding tab bar with real ResizeObserver measurements.
 * Styled to harmonize organically with Halo's sunlit wildflower meadow (Day)
 * and moonlit alpine twilight (Night) glass palette.
 */
export function SmoothTabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  variant = "pill",
  tone = "light",
  size = "md",
  className = "",
}: {
  items: readonly SmoothTabItem<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  variant?: "pill" | "glass" | "underline";
  tone?: "light" | "sky";
  size?: "sm" | "md";
  className?: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [indicator, setIndicator] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
    ready: boolean;
  }>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    ready: false,
  });

  const measure = useCallback(() => {
    const activeBtn = btnRefs.current.get(value);
    const container = containerRef.current;
    if (!activeBtn || !container) return;
    setIndicator({
      left: activeBtn.offsetLeft,
      top: activeBtn.offsetTop,
      width: activeBtn.offsetWidth,
      height: activeBtn.offsetHeight,
      ready: true,
    });
  }, [value]);

  useLayoutEffect(() => {
    measure();
  }, [measure, items]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const ro = new ResizeObserver(measure);
    ro.observe(container);
    for (const btn of btnRefs.current.values()) {
      ro.observe(btn);
    }
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure, items]);

  const isPill = variant === "pill";
  const isGlass = variant === "glass";
  const isUnderline = variant === "underline";
  const isSky = tone === "sky";

  const padCls =
    size === "sm"
      ? "px-2.5 py-1 text-[13px]"
      : "px-4 py-2 text-[14px]";

  const trackCls = isUnderline
    ? "gap-1 border-b border-ink/[0.1] pb-1"
    : isSky
      ? "rounded-full bg-white/18 p-1 ring-1 ring-white/25 backdrop-blur-md dark:bg-[#0d1726]/40 dark:ring-[#bfe0ff]/20"
      : isGlass
        ? "rounded-full bg-[#e8f1f8]/75 p-1 ring-1 ring-[#2b6cb0]/[0.12] backdrop-blur-md dark:bg-[#152234]/80 dark:ring-[#7cc4fa]/[0.16]"
        : "rounded-[20px] sm:rounded-full bg-gradient-to-b from-[#e8f2f9]/85 to-[#edf5f0]/85 p-1.5 ring-1 ring-[#2b6cb0]/[0.13] shadow-[inset_0_1px_2px_rgba(18,56,88,0.06)] backdrop-blur-xl dark:from-[#121e2e]/85 dark:to-[#112126]/85 dark:ring-[#7cc4fa]/[0.16] dark:shadow-[inset_0_1px_2px_rgba(0,0,0,0.4)]";

  const indicatorCls = isUnderline
    ? "bottom-0 left-0 h-[2px] rounded-full bg-gradient-to-r from-[#2b6cb0] to-[#1f7a5c] dark:from-[#7cc4fa] dark:to-[#34d399]"
    : isGlass
      ? isSky
        ? "top-0 left-0 rounded-full bg-white/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]"
        : "top-0 left-0 rounded-full bg-white shadow-[0_3px_10px_rgba(24,74,116,0.12),0_0_0_0.5px_rgba(43,108,176,0.14)] dark:bg-[#22364d] dark:shadow-[0_4px_12px_rgba(2,6,14,0.45),inset_0_1px_0_rgba(186,226,255,0.2)]"
      : "top-0 left-0 rounded-full bg-gradient-to-b from-white via-[#fcfffe] to-[#eff8f3] ring-1 ring-[#1f7a5c]/[0.2] shadow-[0_6px_18px_-6px_rgba(31,122,92,0.24),0_2px_6px_-2px_rgba(26,74,118,0.12),inset_0_1px_0_rgba(255,255,255,1)] dark:from-[#1f3b49]/95 dark:via-[#1a3441]/92 dark:to-[#152d36]/95 dark:ring-[#34d399]/[0.32] dark:shadow-[0_8px_22px_-6px_rgba(52,211,153,0.22),inset_0_1px_0_rgba(196,238,255,0.2)]";

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      className={`relative inline-flex max-w-full items-center ${trackCls} ${className}`}
    >
      {/* Spring-gliding measured active indicator (2D-aware for wrapped mobile rows) */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute transition-[transform,width,height,opacity] duration-350 ease-[cubic-bezier(0.22,1,0.36,1)] ${indicatorCls}`}
        style={
          isUnderline
            ? {
                transform: `translate3d(${indicator.left}px, 0, 0)`,
                width: `${indicator.width}px`,
                opacity: indicator.ready ? 1 : 0,
              }
            : {
                transform: `translate3d(${indicator.left}px, ${indicator.top}px, 0)`,
                width: `${indicator.width}px`,
                height: `${indicator.height}px`,
                opacity: indicator.ready ? 1 : 0,
              }
        }
      />

      {items.map((item) => {
        const active = item.id === value;
        const textCls = active
          ? isSky
            ? "text-white"
            : isPill
              ? "text-[#12372f] dark:text-[#ecfdf5]"
              : "text-[#14324a] dark:text-[#f0f7ff]"
          : isSky
            ? "text-white/80 hover:text-white"
            : "text-[#4a5f72] hover:text-[#12372f] dark:text-[#96abc4] dark:hover:text-[#e6f3ff]";
        return (
          <button
            key={item.id}
            ref={(el) => {
              if (el) btnRefs.current.set(item.id, el);
              else btnRefs.current.delete(item.id);
            }}
            role="tab"
            type="button"
            aria-selected={active}
            onClick={() => onChange(item.id)}
            className={`relative z-10 inline-flex items-center justify-center whitespace-nowrap rounded-full font-medium transition-colors duration-200 ${padCls} ${textCls}`}
          >
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
