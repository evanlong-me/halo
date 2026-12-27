export interface Ripple {
  startTime: number;
  x: number;
  y: number;
  subtle?: boolean;
}

export interface HaloCursorCueDetail {
  x?: number;
  y?: number;
  label?: string;
  click?: boolean;
}

export interface HaloCursorClickAssistDetail {
  el: HTMLElement;
  label?: string;
  token: string;
  onClick?: () => void;
}

export interface HaloCursorFrameDetail {
  el: HTMLElement;
  id?: string;
  label?: string;
  pad?: number;
  radius?: number;
  holdSec?: number;
  spotlight?: boolean;
}

export interface ActiveAssist {
  el: HTMLElement;
  token: string;
  label: string;
  startTime: number;
  clicked: boolean;
  clickedAt: number;
  onClick?: () => void;
}

export interface ActiveFrame {
  el: HTMLElement;
  id: string;
  label: string;
  pad: number;
  radius: number;
  holdSec: number;
  spotlight: boolean;
  phase: "approach" | "drawing" | "holding" | "fading";
  phaseStart: number;
  alpha: number;
  lockPulseAt: number;
  fromHover: boolean;
}

export interface DomAnchorSample {
  id: string;
  el: HTMLElement;
  scrollP: number;
  x: number;
  y: number;
  label: string;
}

export interface FrameBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  drawProgress: number;
}

export interface ScrollCursorState {
  curX: number;
  curY: number;
  velX: number;
  velY: number;
  targetX: number;
  targetY: number;
  curScale: number;
  scaleVel: number;
  tiltDeg: number;
  detached: boolean;
  airborne: boolean;
  labelAlpha: number;
  statusLabel: string;
  clickStartTime: number;
  lastStopId: string;
  overrideUntil: number;
  escPausedUntil: number;
  realMouseX: number;
  realMouseY: number;
  prevScrollTop: number;
  scrollIdleFor: number;
  lastAutoFramedId: string;
  lastAutoFramedScroll: number;
  activeAssist: ActiveAssist | null;
  activeFrame: ActiveFrame | null;
  hoveredFrameEl: HTMLElement | null;
  hoverFrameTimer: number | null;
  ripples: Ripple[];
}
