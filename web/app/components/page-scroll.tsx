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

export function PageScroll({ children }: { children: ReactNode }) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const [progress, setProgress] = useState(0);
  const pathname = usePathname();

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
      const useInner = Boolean(
        vp && vp.scrollHeight > vp.clientHeight + 2 && window.innerWidth >= 768,
      );
      const top = useInner && vp ? vp.scrollTop : window.scrollY;
      const max =
        useInner && vp
          ? Math.max(1, vp.scrollHeight - vp.clientHeight)
          : Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      setScrolled(top > 18);
      setProgress(Math.max(0, Math.min(1, top / max)));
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

        <ScrollArea.Scrollbar orientation="vertical" className={`${TRACK_Y} max-md:hidden`}>
          <ScrollArea.Thumb className={THUMB_Y} />
        </ScrollArea.Scrollbar>
      </ScrollArea.Root>
    </ScrollStateContext.Provider>
  );
}
