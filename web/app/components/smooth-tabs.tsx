"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface SmoothTabItem<T extends string> {
  id: T;
  label: string;
}

/**
 * Reusable spring-gliding sliding tab bar with real ResizeObserver measurements.
 * Supports both "pill" (high-contrast white or frosted glass indicator) and "underline" variants.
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
      ? "rounded-xl bg-white/18 p-1 backdrop-blur-md"
      : "rounded-xl bg-[#111318]/[0.055] p-1 backdrop-blur-md";

  const indicatorCls = isUnderline
    ? "bottom-0 left-0 h-[2px] rounded-full bg-ink"
    : isGlass
      ? isSky
        ? "top-0 left-0 rounded-lg bg-white/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.4)]"
        : "top-0 left-0 rounded-lg bg-white shadow-[0_2px_10px_rgba(15,32,62,0.09),0_0_0_0.5px_rgba(17,24,39,0.06)]"
      : "top-0 left-0 rounded-lg bg-[#111318] shadow-[0_4px_14px_rgba(17,19,24,0.2)]";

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
          ? isPill
            ? "text-white"
            : isSky
              ? "text-white"
              : "text-ink"
          : isSky
            ? "text-white/78 hover:text-white"
            : "text-ink-secondary hover:text-ink";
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
            className={`relative z-10 whitespace-nowrap rounded-lg font-medium transition-colors duration-200 ${padCls} ${textCls}`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
