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
  viewportRef: RefObject<HTMLDivElement | null>;
  scrollToElement: (id: string) => void;
  scrollToTop: () => void;
}

const fallbackRef: RefObject<HTMLDivElement | null> = { current: null };

const ScrollStateContext = createContext<ScrollStateContextValue>({
  scrolled: false,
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
  "w-full rounded-full bg-white/20 transition-colors duration-150 hover:bg-white/35";
const TRACK_X =
  "pointer-events-none z-40 flex h-2.5 select-none p-[3px] opacity-0 transition-opacity duration-200 data-[hovering]:pointer-events-auto data-[hovering]:opacity-100 data-[scrolling]:pointer-events-auto data-[scrolling]:opacity-100";
const THUMB_X =
  "h-full rounded-full bg-white/20 transition-colors duration-150 hover:bg-white/35";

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
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [scrolled, setScrolled] = useState(false);
  const pathname = usePathname();

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    vp.scrollTop = 0;
  }, [pathname]);

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onScroll = () => {
      setScrolled(vp.scrollTop > 18);
    };
    onScroll();
    vp.addEventListener("scroll", onScroll, { passive: true });
    return () => vp.removeEventListener("scroll", onScroll);
  }, []);

  const scrollToElement = (id: string) => {
    const node = document.getElementById(id);
    if (!node) return;
    node.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const scrollToTop = () => {
    viewportRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  };

  return (
    <ScrollStateContext.Provider
      value={{ scrolled, viewportRef, scrollToElement, scrollToTop }}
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
        <ScrollArea.Scrollbar orientation="vertical" className={TRACK_Y}>
          <ScrollArea.Thumb className={THUMB_Y} />
        </ScrollArea.Scrollbar>
      </ScrollArea.Root>
    </ScrollStateContext.Provider>
  );
}
