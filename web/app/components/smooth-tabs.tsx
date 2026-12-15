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
  size = "md",
  className = "",
}: {
  items: readonly SmoothTabItem<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  variant?: "pill" | "glass" | "underline";
  size?: "sm" | "md";
  className?: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [indicator, setIndicator] = useState<{ left: number; width: number; ready: boolean }>({
    left: 0,
    width: 0,
    ready: false,
  });

  const measure = useCallback(() => {
    const activeBtn = btnRefs.current.get(value);
    const container = containerRef.current;
    if (!activeBtn || !container) return;
    setIndicator({
      left: activeBtn.offsetLeft,
      width: activeBtn.offsetWidth,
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

  const padCls =
    size === "sm"
      ? "px-2.5 py-1 text-[13px]"
      : "px-4 py-2 text-[14px]";

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      className={`relative inline-flex max-w-full items-center ${
        isUnderline
          ? "gap-1 border-b border-white/[0.08] pb-1"
          : "rounded-xl bg-white/[0.055] p-1 backdrop-blur-md"
      } ${className}`}
    >
      {/* Spring-gliding measured active indicator */}
      <span
        aria-hidden="true"
        className={`pointer-events-none absolute transition-[transform,width,opacity] duration-350 ease-[cubic-bezier(0.22,1,0.36,1)] ${
          isUnderline
            ? "bottom-0 left-0 h-[2px] rounded-full bg-ink shadow-[0_0_12px_rgba(255,255,255,0.65)]"
            : isGlass
              ? "top-1 bottom-1 left-0 rounded-lg bg-white/[0.14] shadow-[inset_0_1px_0_rgba(255,255,255,0.16)]"
              : "top-1 bottom-1 left-0 rounded-lg bg-ink shadow-[0_2px_12px_rgba(255,255,255,0.18)]"
        }`}
        style={{
          transform: `translate3d(${indicator.left}px, 0, 0)`,
          width: `${indicator.width}px`,
          opacity: indicator.ready ? 1 : 0,
        }}
      />

      {items.map((item) => {
        const active = item.id === value;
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
            className={`relative z-10 whitespace-nowrap rounded-lg font-medium transition-colors duration-200 ${padCls} ${
              active
                ? isPill
                  ? "text-[#09090b]"
                  : "text-ink"
                : "text-ink-secondary hover:text-ink"
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}
