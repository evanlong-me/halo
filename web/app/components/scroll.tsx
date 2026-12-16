"use client";

import { ScrollArea } from "@base-ui/react/scroll-area";
import { usePathname } from "next/navigation";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { useI18n } from "./i18n-context";

interface ScrollStateContextValue {
  scrolled: boolean;
  progress: number;
  viewportRef: RefObject<HTMLDivElement | null>;
  scrollToElement: (id: string) => void;
  scrollToTop: () => void;
}

const fallbackRef: RefObject<HTMLDivElement | null> = { current: null };

const ScrollStateContext = createContext<ScrollStateContextValue>({
  scrolled: false,
  progress: 0,
  viewportRef: fallbackRef,
  scrollToElement: () => {},
  scrollToTop: () => {},
});

export function usePageScroll() {
  return useContext(ScrollStateContext);
}

const TRACK_Y =
  "pointer-events-none z-40 flex w-2 select-none p-[2px] opacity-0 transition-opacity duration-200 data-[hovering]:pointer-events-auto data-[hovering]:opacity-100 data-[scrolling]:pointer-events-auto data-[scrolling]:opacity-100";
const THUMB_Y =
  "w-full rounded-full bg-ink/20 transition-colors duration-150 hover:bg-ink/40";
const TRACK_X =
  "pointer-events-none z-40 flex h-2 select-none p-[2px] opacity-0 transition-opacity duration-200 data-[hovering]:pointer-events-auto data-[hovering]:opacity-100 data-[scrolling]:pointer-events-auto data-[scrolling]:opacity-100";
const THUMB_X =
  "h-full rounded-full bg-ink/18 transition-colors duration-150 hover:bg-ink/35";

const CHAPTERS = [
  { id: "top", zh: "首页", en: "Top" },
  { id: "scenarios", zh: "场景", en: "Scenarios" },
  { id: "modes", zh: "双模式", en: "Modes" },
  { id: "architecture", zh: "体验", en: "Core" },
  { id: "models", zh: "模型", en: "Models" },
  { id: "closing", zh: "加入", en: "Join" },
] as const;

export function HaloScrollArea({
  children,
  axis = "y",
  className = "",
  viewportClassName = "",
}: {
  children: ReactNode;
  axis?: "x" | "y" | "both";
  className?: string;
  viewportClassName?: string;
}) {
  return (
    <ScrollArea.Root
      className={`relative flex max-w-full min-w-0 flex-col overflow-hidden ${className}`}
    >
      <ScrollArea.Viewport
        style={
          axis === "y"
            ? { overflow: "hidden scroll" }
            : axis === "x"
              ? { overflow: "scroll hidden" }
              : { overflow: "scroll" }
        }
        className={`min-h-0 w-full flex-auto outline-none ${viewportClassName}`}
      >
        <ScrollArea.Content
          style={axis === "y" ? { minWidth: 0, width: "100%" } : undefined}
          className={axis === "y" ? "w-full min-w-0" : "min-w-full"}
        >
          {children}
        </ScrollArea.Content>
      </ScrollArea.Viewport>
      {axis !== "x" ? (
        <ScrollArea.Scrollbar orientation="vertical" className={`${TRACK_Y} max-md:hidden`}>
          <ScrollArea.Thumb className={THUMB_Y} />
        </ScrollArea.Scrollbar>
      ) : null}
      {axis !== "y" ? (
        <ScrollArea.Scrollbar orientation="horizontal" className={TRACK_X}>
          <ScrollArea.Thumb className={THUMB_X} />
        </ScrollArea.Scrollbar>
      ) : null}
    </ScrollArea.Root>
  );
}

export function PageScroll({ children }: { children: ReactNode }) {
  const { locale } = useI18n();
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const [progress, setProgress] = useState(0);
  const [activeIdx, setActiveIdx] = useState(0);
  const pathname = usePathname();
  const isEn = locale === "en";
  const showChapterRail =
    pathname === "/zh" || pathname === "/en" || pathname === "/zh/" || pathname === "/en/";

  useEffect(() => {
    const vp = viewportRef.current;
    const hash = window.location.hash.replace(/^#/, "");
    if (hash) {
      const target = document.getElementById(hash);
      if (target) {
        target.scrollIntoView({ behavior: "auto", block: "start" });
        return;
      }
    }
    if (vp) vp.scrollTop = 0;
    window.scrollTo(0, 0);
  }, [pathname]);

  useEffect(() => {
    const vp = viewportRef.current;
    const onScroll = () => {
      const useInner = Boolean(vp && vp.scrollHeight > vp.clientHeight + 2 && window.innerWidth >= 768);
      const top = useInner && vp ? vp.scrollTop : window.scrollY;
      const max = useInner && vp
        ? Math.max(1, vp.scrollHeight - vp.clientHeight)
        : Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      setScrolled(top > 18);
      setProgress(Math.max(0, Math.min(1, top / max)));

      if (top < 60) {
        setActiveIdx(0);
        return;
      }
      if (top >= max - 60) {
        setActiveIdx(CHAPTERS.length - 1);
        return;
      }
      const probeY = window.innerHeight * 0.45;
      let current = 0;
      for (let i = 1; i < CHAPTERS.length; i += 1) {
        const el = document.getElementById(CHAPTERS[i]!.id);
        if (!el) continue;
        if (el.getBoundingClientRect().top <= probeY) {
          current = i;
        }
      }
      setActiveIdx(current);
    };
    onScroll();
    vp?.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      vp?.removeEventListener("scroll", onScroll);
      window.removeEventListener("scroll", onScroll);
    };
  }, []);

  const scrollToElement = (id: string) => {
    if (id === "top") {
      scrollToTop();
      return;
    }
    const node = document.getElementById(id);
    if (!node) return;
    node.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const scrollToTop = () => {
    viewportRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <ScrollStateContext.Provider
      value={{ scrolled, progress, viewportRef, scrollToElement, scrollToTop }}
    >
      <ScrollArea.Root className="relative min-h-dvh w-full max-w-full bg-canvas md:h-dvh md:overflow-hidden">
        <ScrollArea.Viewport
          ref={viewportRef}
          className="w-full max-w-full outline-none md:h-full md:overflow-x-hidden md:overflow-y-scroll"
        >
          <ScrollArea.Content
            style={{ minWidth: 0, width: "100%", maxWidth: "100%" }}
            className="w-full max-w-full min-w-0 overflow-x-clip"
          >
            {children}
          </ScrollArea.Content>
        </ScrollArea.Viewport>

        {/* Precision Minimalist Horizontal Tick Index (home page only; adapts cleanly between Hero & Light/Dark sections) */}
        {showChapterRail ? (
        <nav
          aria-label={isEn ? "Section index" : "页面章节导航"}
          className="group/rail fixed top-1/2 right-7 z-40 hidden -translate-y-1/2 flex-col items-end gap-1 xl:flex"
        >
          {CHAPTERS.map((ch, idx) => {
            const active = idx === activeIdx;
            const onSky = activeIdx === 0 && !scrolled;
            return (
              <button
                key={ch.id}
                type="button"
                aria-current={active ? "location" : undefined}
                onClick={() => scrollToElement(ch.id)}
                className="group flex h-6 items-center justify-end gap-3 text-right outline-none"
              >
                <span
                  className={`text-[11.5px] leading-none font-medium tracking-[-0.01em] transition-[opacity,transform,color] duration-200 ${
                    active
                      ? onSky
                        ? "translate-x-0 text-white opacity-100 drop-shadow-[0_1px_6px_rgba(14,42,82,0.35)]"
                        : "translate-x-0 text-ink opacity-100"
                      : onSky
                        ? "translate-x-1 text-white/75 opacity-0 group-hover/rail:translate-x-0 group-hover/rail:opacity-75 group-hover:!text-white group-hover:!opacity-100"
                        : "translate-x-1 text-ink-muted opacity-0 group-hover/rail:translate-x-0 group-hover/rail:opacity-65 group-hover:!text-ink group-hover:!opacity-100"
                  }`}
                >
                  {isEn ? ch.en : ch.zh}
                </span>
                <span
                  aria-hidden="true"
                  className={`block h-[1.5px] rounded-full transition-[width,background-color,box-shadow] duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] ${
                    active
                      ? onSky
                        ? "w-5 bg-white shadow-[0_1px_8px_rgba(14,42,82,0.35)]"
                        : "w-5 bg-[#1f7a5c]"
                      : onSky
                        ? "w-2 bg-white/45 group-hover:w-3.5 group-hover:bg-white/85"
                        : "w-2 bg-ink/24 group-hover:w-3.5 group-hover:bg-ink/60"
                  }`}
                />
              </button>
            );
          })}
        </nav>
        ) : null}

        <ScrollArea.Scrollbar orientation="vertical" className={`${TRACK_Y} max-md:hidden`}>
          <ScrollArea.Thumb className={THUMB_Y} />
        </ScrollArea.Scrollbar>
      </ScrollArea.Root>
    </ScrollStateContext.Provider>
  );
}
