export interface SandboxTarget {
  id: string;
  xPct: number;
  yPct: number;
  labelZh: string;
  labelEn: string;
  whisperZh: string;
  whisperEn: string;
  circleHintZh: string;
  circleHintEn: string;
}

export const SANDBOX_TARGETS: readonly SandboxTarget[] = [
  {
    id: "tax",
    xPct: 26,
    yPct: 36,
    labelZh: "网页申报纳税",
    labelEn: "Tax portal form",
    whisperZh: "填入申报项...",
    whisperEn: "Filling form...",
    circleHintZh: "点这里核对本月税额",
    circleHintEn: "Click here to verify amount",
  },
  {
    id: "phones",
    xPct: 74,
    yPct: 34,
    labelZh: "桌面云手机窗",
    labelEn: "Desktop phone win",
    whisperZh: "点击手机窗...",
    whisperEn: "Clicking window...",
    circleHintZh: "这里切到下一个手机窗口",
    circleHintEn: "Switch desktop phone window",
  },
  {
    id: "replay",
    xPct: 50,
    yPct: 72,
    labelZh: "表格批量填报",
    labelEn: "Batch sheet fill",
    whisperZh: "重跑轨迹中...",
    whisperEn: "Replaying...",
    circleHintZh: "点这里一键复用步骤",
    circleHintEn: "Click to replay saved flow",
  },
];

export interface CircleGuideState {
  targetId: string | null;
  phase: "swoop" | "draw" | "hold";
  phaseStart: number;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  hintLabel: string;
  swoopStart: { x: number; y: number };
  swoopCtrl: { x: number; y: number };
  swoopEnd: { x: number; y: number };
  swoopDur: number;
  drawProgress: number;
  hintAlpha: number;
  hintOffsetY: number;
}

export interface CircleGuideRequest {
  seq: number;
  targetId: string | null;
  cx: number;
  cy: number;
  rx: number;
  ry: number;
  hintLabel: string;
}

export interface CursorGoal {
  x: number;
  y: number;
  label: string;
  clickAt: number;
}

export interface StageEngineState {
  curX: number;
  curY: number;
  velX: number;
  velY: number;
  tiltDeg: number;
  flightScale: number;
  lastClickSeen: number;
  lastCircleSeq: number;
  circleState: CircleGuideState | null;
  ripples: Array<{ startTime: number; x: number; y: number }>;
}
