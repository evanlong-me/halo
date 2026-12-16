"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

export interface SmoothTabItem<T extends string> {
  id: T;
  label: string;
  icon?: ReactNode;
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

  const padCls = isUnderline
    ? size === "sm"
      ? "px-1 py-2 text-[13.5px]"
      : "px-1 py-2.5 text-[14.5px]"
    : size === "sm"
      ? "px-2.5 py-1 text-[13px]"
      : "px-4 py-2 text-[14px]";

  const trackCls = isUnderline
    ? "gap-x-7 gap-y-1"
    : isSky
      ? "rounded-full bg-white/18 p-1 ring-1 ring-white/25 backdrop-blur-md"
      : isGlass
        ? "rounded-full bg-[#eef2ec]/85 p-1 ring-1 ring-[#236c4e]/[0.12] backdrop-blur-md"
        : "rounded-[20px] sm:rounded-full bg-[#eef2ec]/85 p-1 ring-1 ring-[#236c4e]/[0.12] backdrop-blur-xl";

  const indicatorCls = isUnderline
    ? "top-0 left-0 h-[1.5px] rounded-full bg-[#236c4e]"
    : isGlass
      ? isSky
        ? "top-0 left-0 rounded-full bg-white/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]"
        : "top-0 left-0 rounded-full bg-white shadow-[0_2px_10px_rgba(22,38,28,0.08)]"
      : "top-0 left-0 rounded-full bg-white shadow-[0_4px_14px_-4px_rgba(22,38,28,0.14)]";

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
                  transform: `translate3d(${indicator.left}px, ${indicator.top + indicator.height - 1}px, 0)`,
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
              ? "text-[#12372f]"
              : "text-[#14324a]"
          : isSky
            ? "text-white/80 hover:text-white"
            : "text-[#4a5f72] hover:text-[#12372f]";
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
            className={`relative z-10 inline-flex items-center justify-center gap-1.5 whitespace-nowrap font-medium transition-colors duration-200 ${
              isUnderline ? "" : "rounded-full"
            } ${padCls} ${textCls}`}
          >
            {item.icon ? <span className="shrink-0 opacity-85">{item.icon}</span> : null}
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}
