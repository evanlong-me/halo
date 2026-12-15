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
  "pointer-events-none z-40 flex w-2.5 select-none p-[3px] opacity-0 transition-opacity duration-200 data-[hovering]:pointer-events-auto data-[hovering]:opacity-100 data-[scrolling]:pointer-events-auto data-[scrolling]:opacity-100";
const THUMB_Y =
  "w-full rounded-full bg-white/30 shadow-[0_0_10px_rgba(255,255,255,0.35)] transition-colors duration-150 hover:bg-white/55";
const TRACK_X =
  "pointer-events-none z-40 flex h-2.5 select-none p-[3px] opacity-0 transition-opacity duration-200 data-[hovering]:pointer-events-auto data-[hovering]:opacity-100 data-[scrolling]:pointer-events-auto data-[scrolling]:opacity-100";
const THUMB_X =
  "h-full rounded-full bg-white/25 transition-colors duration-150 hover:bg-white/45";

const CHAPTERS = [
  { id: "top", zh: "首页", en: "Top", p: 0 },
  { id: "hud-stage", zh: "预览", en: "Preview", p: 0.2 },
  { id: "modes", zh: "双模式", en: "Modes", p: 0.44 },
  { id: "architecture", zh: "体验", en: "Feel", p: 0.66 },
  { id: "models", zh: "模型", en: "Models", p: 0.85 },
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
        <ScrollArea.Scrollbar orientation="vertical" className={TRACK_Y}>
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

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    vp.scrollTop = 0;
  }, [pathname]);

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onScroll = () => {
      const top = vp.scrollTop;
      const max = Math.max(1, vp.scrollHeight - vp.clientHeight);
      setScrolled(top > 18);
      setProgress(Math.max(0, Math.min(1, top / max)));

      if (top < 60) {
        setActiveIdx(0);
        return;
      }
      const probeY = window.innerHeight * 0.42;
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
    vp.addEventListener("scroll", onScroll, { passive: true });
    return () => vp.removeEventListener("scroll", onScroll);
  }, []);

  const scrollToElement = (id: string) => {
    if (id === "top") {
      viewportRef.current?.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const node = document.getElementById(id);
    if (!node) return;
    node.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const scrollToTop = () => {
    viewportRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <ScrollStateContext.Provider
      value={{ scrolled, progress, viewportRef, scrollToElement, scrollToTop }}
    >
      <ScrollArea.Root className="relative h-dvh w-full max-w-full overflow-hidden bg-canvas">
        <ScrollArea.Viewport
          ref={viewportRef}
          style={{ overflow: "hidden scroll" }}
          className="h-full w-full max-w-full outline-none"
        >
          <ScrollArea.Content
            style={{ minWidth: 0, width: "100%", maxWidth: "100%" }}
            className="w-full max-w-full min-w-0 overflow-x-clip"
          >
            {children}
          </ScrollArea.Content>
        </ScrollArea.Viewport>

        {/* Signature Halo Luminous Chapter Scroll Rail (Desktop xl+) */}
        <aside
          aria-label={isEn ? "Chapter navigation" : "章节进度导览"}
          className="fixed top-1/2 right-4 z-40 hidden -translate-y-1/2 flex-col items-end gap-3 xl:flex"
        >
          <div className="relative flex flex-col items-end gap-4 py-1">
            {/* Vertical luminous progress spine */}
            <div
              aria-hidden="true"
              className="pointer-events-none absolute top-1.5 right-[3px] bottom-1.5 w-[1.5px] overflow-hidden rounded-full bg-white/[0.1]"
            >
              <div
                className="w-full rounded-full bg-gradient-to-b from-white/70 via-white to-white shadow-[0_0_8px_rgba(255,255,255,0.6)] transition-[height] duration-150"
                style={{ height: `${Math.max(8, Math.round(progress * 100))}%` }}
              />
            </div>

            {CHAPTERS.map((ch, idx) => {
              const active = idx === activeIdx;
              return (
                <button
                  key={ch.id}
                  type="button"
                  onClick={() => scrollToElement(ch.id)}
                  className="group relative flex items-center gap-2.5 pr-0.5 text-right outline-none"
                >
                  <span
                    className={`font-mono text-[11px] transition-[opacity,transform,color] duration-200 ${
                      active
                        ? "translate-x-0 text-ink opacity-95"
                        : "translate-x-1 text-ink-muted opacity-0 group-hover:translate-x-0 group-hover:opacity-100"
                    }`}
                  >
                    {isEn ? ch.en : ch.zh}
                  </span>
                  <span
                    className={`relative z-10 h-[7px] w-[7px] rounded-full transition-[transform,background-color,box-shadow] duration-200 ${
                      active
                        ? "scale-110 bg-white shadow-[0_0_10px_rgba(255,255,255,0.8)]"
                        : "bg-white/25 group-hover:bg-white/60"
                    }`}
                  />
                </button>
              );
            })}
          </div>
          <span className="font-mono text-[10.5px] text-ink-muted tabular-nums">
            {String(Math.round(progress * 100)).padStart(2, "0")}%
          </span>
        </aside>

        <ScrollArea.Scrollbar orientation="vertical" className={TRACK_Y}>
          <ScrollArea.Thumb className={THUMB_Y} />
        </ScrollArea.Scrollbar>
      </ScrollArea.Root>
    </ScrollStateContext.Provider>
  );
}
