"use client";

import { Tabs } from "@base-ui/react/tabs";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  dispatchHaloCancelAssist,
  dispatchHaloClickAssist,
  dispatchHaloCursorCue,
} from "./halo-scroll-cursor";

export interface SmoothTabItem<T extends string> {
  id: T;
  label: string;
  icon?: ReactNode;
  hoverLabel?: string;
}

interface BoxMetrics {
  left: number;
  top: number;
  width: number;
  height: number;
  ready: boolean;
}

/**
 * Base UI (@base-ui/react/tabs) powered spring-gliding tab bar with dual-layer sliding hover mist,
 * botanical active indicator, mobile horizontal scroll support, and Halo simulated-cursor
 * hover-to-click assist on desktop.
 */
export function SmoothTabs<T extends string>({
  items,
  value,
  onChange,
  ariaLabel,
  variant = "pill",
  tone = "light",
  size = "md",
  autoClickOnHover = true,
  className = "",
}: {
  items: readonly SmoothTabItem<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  variant?: "pill" | "glass" | "underline";
  tone?: "light" | "sky";
  size?: "sm" | "md";
  autoClickOnHover?: boolean;
  className?: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const btnRefs = useRef<Map<string, HTMLElement>>(new Map());
  const hoverTimerRef = useRef<number | null>(null);
  const fallbackTimerRef = useRef<number | null>(null);
  const pressTimerRef = useRef<number | null>(null);
  const activeTokenRef = useRef<string | null>(null);
  const tokenSeqRef = useRef(0);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);

  const [indicator, setIndicator] = useState<BoxMetrics>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    ready: false,
  });
  const [hoverBox, setHoverBox] = useState<BoxMetrics>({
    left: 0,
    top: 0,
    width: 0,
    height: 0,
    ready: false,
  });
  const [assistingId, setAssistingId] = useState<T | null>(null);
  const [pressedId, setPressedId] = useState<T | null>(null);

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  const cancelPendingHover = useCallback(() => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    if (fallbackTimerRef.current !== null) {
      window.clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
    if (activeTokenRef.current) {
      dispatchHaloCancelAssist(activeTokenRef.current);
      activeTokenRef.current = null;
    }
    setAssistingId(null);
  }, []);

  useEffect(() => {
    return () => {
      cancelPendingHover();
      if (pressTimerRef.current !== null) {
        window.clearTimeout(pressTimerRef.current);
      }
    };
  }, [cancelPendingHover]);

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
    let cancelled = false;
    if (typeof document !== "undefined" && document.fonts?.ready) {
      void document.fonts.ready.then(() => {
        if (!cancelled) measure();
      });
    }
    return () => {
      cancelled = true;
      ro.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [measure, items]);

  const triggerTactilePress = useCallback((id: T) => {
    setPressedId(id);
    if (pressTimerRef.current !== null) {
      window.clearTimeout(pressTimerRef.current);
    }
    pressTimerRef.current = window.setTimeout(() => {
      setPressedId(null);
      pressTimerRef.current = null;
    }, 150);
  }, []);

  const handlePointerEnter = (item: SmoothTabItem<T>, e: ReactPointerEvent<HTMLElement>) => {
    const btn = btnRefs.current.get(item.id);
    if (btn) {
      setHoverBox({
        left: btn.offsetLeft,
        top: btn.offsetTop,
        width: btn.offsetWidth,
        height: btn.offsetHeight,
        ready: true,
      });
    }

    if (!autoClickOnHover || e.pointerType !== "mouse" || item.id === valueRef.current) {
      return;
    }
    if (
      typeof window === "undefined" ||
      window.innerWidth < 768 ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches ||
      window.matchMedia("(pointer: coarse)").matches
    ) {
      return;
    }

    cancelPendingHover();

    tokenSeqRef.current += 1;
    const token = `tab-${item.id}-${tokenSeqRef.current}`;
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      const targetEl = btnRefs.current.get(item.id);
      if (!targetEl || !targetEl.isConnected || item.id === valueRef.current) return;

      activeTokenRef.current = token;
      setAssistingId(item.id);

      let committed = false;
      const commitSwitch = () => {
        if (committed) return;
        committed = true;
        if (fallbackTimerRef.current !== null) {
          window.clearTimeout(fallbackTimerRef.current);
          fallbackTimerRef.current = null;
        }
        if (activeTokenRef.current === token) {
          activeTokenRef.current = null;
        }
        setAssistingId(null);
        if (item.id !== valueRef.current) {
          triggerTactilePress(item.id);
          onChangeRef.current(item.id);
        }
      };

      dispatchHaloClickAssist({
        el: targetEl,
        label: item.hoverLabel || item.label,
        token,
        onClick: commitSwitch,
      });

      fallbackTimerRef.current = window.setTimeout(commitSwitch, 320);
    }, 115);
  };

  const handlePointerLeaveTab = (id: T) => {
    if (assistingId === id || hoverTimerRef.current !== null) {
      cancelPendingHover();
    }
  };

  const handleContainerPointerLeave = () => {
    setHoverBox((prev) => (prev.ready ? { ...prev, ready: false } : prev));
    cancelPendingHover();
  };

  const handleValueChange = (nextValue: unknown) => {
    if (typeof nextValue !== "string") return;
    const nextId = nextValue as T;
    cancelPendingHover();
    triggerTactilePress(nextId);
    if (nextId !== value) {
      onChange(nextId);
    }
    const item = items.find((i) => i.id === nextId);
    const btn = btnRefs.current.get(nextId);
    if (btn && item) {
      const r = btn.getBoundingClientRect();
      dispatchHaloCursorCue({
        x: r.left + r.width * 0.52,
        y: r.top + r.height * 0.55,
        label: item.hoverLabel || item.label,
        click: true,
      });
    }
  };

  const isGlass = variant === "glass";
  const isUnderline = variant === "underline";
  const isSky = tone === "sky";

  const padCls = isUnderline
    ? size === "sm"
      ? "px-2.5 py-2 text-[13.5px]"
      : "px-3 py-2.5 text-[14px] sm:text-[14.5px]"
    : size === "sm"
      ? "px-2.5 py-1 text-[12.5px] sm:px-3 sm:text-[13px]"
      : "px-4 py-2 text-[14px]";

  const trackCls = isUnderline
    ? "gap-x-1 border-b border-[#161b18]/[0.08] pb-[1px] sm:gap-x-1.5"
    : isSky
      ? "rounded-full bg-white/18 p-1 ring-1 ring-white/25 backdrop-blur-md"
      : isGlass
        ? "rounded-full bg-[#edf2ec]/88 p-1 ring-1 ring-[#236c4e]/[0.12] backdrop-blur-md"
        : "rounded-[20px] sm:rounded-full bg-[#edf2ec]/88 p-1 ring-1 ring-[#236c4e]/[0.12] backdrop-blur-xl";

  const indicatorCls = isUnderline
    ? "top-0 left-0 h-[2px] rounded-full bg-[#236c4e] shadow-[0_1px_6px_rgba(35,108,78,0.26)]"
    : isGlass
      ? isSky
        ? "top-0 left-0 rounded-full bg-white/30 shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]"
        : "top-0 left-0 rounded-full bg-white shadow-[0_2px_10px_-2px_rgba(22,38,28,0.12),0_0_0_0.5px_rgba(35,108,78,0.08)]"
      : "top-0 left-0 rounded-full bg-white shadow-[0_4px_14px_-4px_rgba(22,38,28,0.14),0_0_0_0.5px_rgba(35,108,78,0.08)]";

  return (
    <Tabs.Root value={value} onValueChange={handleValueChange}>
      <Tabs.List
        ref={containerRef}
        aria-label={ariaLabel}
        onPointerLeave={handleContainerPointerLeave}
        className={`relative inline-flex max-w-full items-center ${trackCls} ${className}`}
      >
        {/* Layer 1: Whisper-soft sliding hover wash */}
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute top-0 left-0 transition-[transform,width,height,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] ${
            isUnderline
              ? "rounded-lg bg-[#236c4e]/[0.065]"
              : isSky
                ? "rounded-full bg-white/14"
                : "rounded-full bg-[#236c4e]/[0.06]"
          }`}
          style={{
            transform: isUnderline
              ? `translate3d(${hoverBox.left}px, ${hoverBox.top + 2}px, 0)`
              : `translate3d(${hoverBox.left}px, ${hoverBox.top}px, 0)`,
            width: `${hoverBox.width}px`,
            height: isUnderline ? `${Math.max(0, hoverBox.height - 6)}px` : `${hoverBox.height}px`,
            opacity: hoverBox.ready ? 1 : 0,
          }}
        />

        {/* Layer 2: Spring-gliding measured active indicator */}
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute transition-[transform,width,height,opacity] duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${indicatorCls}`}
          style={
            isUnderline
              ? {
                  transform: `translate3d(${indicator.left + 8}px, ${indicator.top + indicator.height - 1}px, 0)`,
                  width: `${Math.max(0, indicator.width - 16)}px`,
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
          const isAssisting = assistingId === item.id;
          const isPressed = pressedId === item.id;
          const textCls = active
            ? isSky
              ? "text-white"
              : "text-[#143528]"
            : isSky
              ? "text-white/80 hover:text-white"
              : isAssisting
                ? "text-[#1b4a36]"
                : "text-[#58665e] hover:text-[#18382b]";

          return (
            <Tabs.Tab
              key={item.id}
              value={item.id}
              ref={(el) => {
                if (el) btnRefs.current.set(item.id, el);
                else btnRefs.current.delete(item.id);
              }}
              onPointerEnter={(e) => handlePointerEnter(item, e)}
              onPointerLeave={() => handlePointerLeaveTab(item.id)}
              className={`relative z-10 inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap font-medium outline-none transition-[color,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:ring-2 focus-visible:ring-[#236c4e]/40 ${
                isUnderline ? "rounded-lg" : "rounded-full"
              } ${isPressed ? "scale-[0.97]" : "scale-100"} ${padCls} ${textCls}`}
            >
              {item.icon ? (
                <span
                  className={`shrink-0 transition-colors duration-200 ${
                    active
                      ? isSky
                        ? "text-white"
                        : "text-[#236c4e]"
                      : isAssisting
                        ? "text-[#236c4e]/85"
                        : "opacity-65"
                  }`}
                >
                  {item.icon}
                </span>
              ) : null}
              <span>{item.label}</span>
            </Tabs.Tab>
          );
        })}
      </Tabs.List>
    </Tabs.Root>
  );
}
