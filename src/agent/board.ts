import { signal } from "nsh";
import { Native } from "../native";

export type BoardLayout =
  | "auto"
  | "compact"
  | "stage"
  | "bento"
  | "split"
  | "compare"
  | "freeform";

export type EffectiveBoardLayout = Exclude<BoardLayout, "auto">;

export type BoardItemKind =
  | "message"
  | "image"
  | "video"
  | "audio"
  | "file"
  | "markdown"
  | "code"
  | "html";

export type BoardAnnotationKind =
  | "circle"
  | "arrow"
  | "underline"
  | "highlight"
  | "box"
  | "note"
  | "spotlight";

export interface BoardRegion {
  /** Normalized 0..1 coordinates inside the target item's media/content box. */
  x: number;
  y: number;
  w?: number;
  h?: number;
}

export interface BoardItem {
  id: string;
  kind: BoardItemKind;
  title?: string;
  subtitle?: string;
  text?: string;
  html?: string;
  language?: string;
  path?: string;
  fileName?: string;
  ext?: string;
  mimeType?: string;
  previewKind?: "image" | "video" | "audio" | "pdf" | "markdown" | "code" | "csv" | "html" | "quicklook";
  sizeBytes?: number;
  assetUrl?: string;
  thumbUrl?: string;
  span?: 1 | 2;
  /** Freeform canvas coordinates (logical px in canvas space). */
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

export interface BoardAnnotation {
  id: string;
  kind: BoardAnnotationKind;
  targetItemId: string;
  region?: BoardRegion;
  toItemId?: string;
  toRegion?: BoardRegion;
  label?: string;
  step?: number;
  color?: string;
  createdAt: number;
}

export interface BoardCursorFlyRequest {
  requestId: string;
  itemId: string;
  region?: BoardRegion;
  label: string;
  kind: BoardAnnotationKind;
}

export interface BoardStateSnapshot {
  title: string;
  subtitle: string;
  layout: EffectiveBoardLayout;
  requestedLayout: BoardLayout;
  items: BoardItem[];
  annotations: BoardAnnotation[];
  spotlightItemId: string | null;
  version: number;
}

export const BOARD_MIN_WIDTH = 340;
export const BOARD_MAX_WIDTH = 1120;
export const BOARD_MIN_HEIGHT = 200;
export const BOARD_MAX_HEIGHT = 820;

export const boardOpen = signal(false);
export const boardPinned = signal(true);
export const boardTitle = signal("Halo 小黑板");
export const boardSubtitle = signal("");
export const boardRequestedLayout = signal<BoardLayout>("auto");
export const boardItems = signal<BoardItem[]>([]);
export const boardAnnotations = signal<BoardAnnotation[]>([]);
export const boardSpotlightId = signal<string | null>(null);
export const boardSize = signal<{ width: number; height: number }>({ width: 520, height: 380 });
export const boardUserResized = signal(false);
export const boardServerOrigin = signal<string>("");
export const boardStateVersion = signal(0);
export const pendingCursorFlyRequest = signal<BoardCursorFlyRequest | null>(null);

let nativeIoEnabled = true;
let itemSeq = 1;
let annSeq = 1;
let lastRenderedVersion = 0;
let lastAnnotationDrawnVersion = 0;
let renderWaiters: Array<{ targetVersion: number; resolve: () => void }> = [];
let annotationDrawWaiters: Array<{ targetVersion: number; resolve: () => void }> = [];

export function setBoardNativeIoEnabledForTests(enabled: boolean): void {
  nativeIoEnabled = enabled;
}

export function resetBoardStateForTests(): void {
  boardOpen.set(false);
  boardPinned.set(true);
  boardTitle.set("Halo 小黑板");
  boardSubtitle.set("");
  boardRequestedLayout.set("auto");
  boardItems.set([]);
  boardAnnotations.set([]);
  boardSpotlightId.set(null);
  boardSize.set({ width: 520, height: 380 });
  boardUserResized.set(false);
  boardServerOrigin.set("");
  boardStateVersion.set(0);
  pendingCursorFlyRequest.set(null);
  itemSeq = 1;
  annSeq = 1;
  lastRenderedVersion = 0;
  lastAnnotationDrawnVersion = 0;
  for (const w of renderWaiters.splice(0, renderWaiters.length)) w.resolve();
  for (const w of annotationDrawWaiters.splice(0, annotationDrawWaiters.length)) w.resolve();
}

export function notifyBoardRendered(version: number): void {
  if (!Number.isFinite(version) || version <= 0) return;
  if (version > lastRenderedVersion) {
    lastRenderedVersion = version;
  }
  const remaining: typeof renderWaiters = [];
  for (const w of renderWaiters) {
    if (lastRenderedVersion >= w.targetVersion) {
      w.resolve();
    } else {
      remaining.push(w);
    }
  }
  renderWaiters = remaining;
}

export function notifyBoardAnnotationDrawn(version: number): void {
  if (!Number.isFinite(version) || version <= 0) return;
  if (version > lastAnnotationDrawnVersion) {
    lastAnnotationDrawnVersion = version;
  }
  const remaining: typeof annotationDrawWaiters = [];
  for (const w of annotationDrawWaiters) {
    if (lastAnnotationDrawnVersion >= w.targetVersion) {
      w.resolve();
    } else {
      remaining.push(w);
    }
  }
  annotationDrawWaiters = remaining;
}

/**
 * Waits until Halo Board finishes painting newly presented cards or drawing a hand-drawn SVG
 * annotation stroke, so spoken narration naturally follows the finished visual instead of racing
 * ahead of an unrendered card or mid-draw stroke. Immediately aborts on `signal`.
 */
export async function waitForBoardVisualSettle(
  kind: "present" | "annotate",
  targetVersion: number,
  opts?: { firstOpen?: boolean; signal?: AbortSignal; maxWaitMs?: number },
): Promise<{ settled: boolean; waitedMs: number }> {
  if (!nativeIoEnabled || opts?.signal?.aborted) {
    return { settled: !opts?.signal?.aborted, waitedMs: 0 };
  }
  const t0 = Date.now();
  const alreadySettled =
    kind === "present"
      ? lastRenderedVersion >= targetVersion
      : lastAnnotationDrawnVersion >= targetVersion;
  if (alreadySettled) {
    return { settled: true, waitedMs: 0 };
  }
  const fallbackCap =
    opts?.maxWaitMs ??
    (kind === "annotate" ? 680 : opts?.firstOpen ? 620 : 420);

  return new Promise((resolve) => {
    let done = false;
    const finish = (settled: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      opts?.signal?.removeEventListener("abort", onAbort);
      if (kind === "present") {
        renderWaiters = renderWaiters.filter((w) => w !== waiter);
      } else {
        annotationDrawWaiters = annotationDrawWaiters.filter((w) => w !== waiter);
      }
      resolve({ settled, waitedMs: Date.now() - t0 });
    };
    const onAbort = () => finish(false);
    const waiter = { targetVersion, resolve: () => finish(true) };
    if (kind === "present") {
      renderWaiters.push(waiter);
    } else {
      annotationDrawWaiters.push(waiter);
    }
    opts?.signal?.addEventListener("abort", onAbort, { once: true });
    const timer = setTimeout(() => finish(true), Math.max(80, fallbackCap));
  });
}

export function bumpBoardVersion(): void {
  boardStateVersion.update((v) => v + 1);
}

export function clampBoardSize(width: number, height: number): { width: number; height: number } {
  return {
    width: Math.round(Math.max(BOARD_MIN_WIDTH, Math.min(BOARD_MAX_WIDTH, width))),
    height: Math.round(Math.max(BOARD_MIN_HEIGHT, Math.min(BOARD_MAX_HEIGHT, height))),
  };
}

export function inferBoardItemKindFromPath(path: string): BoardItemKind {
  const clean = path.trim().split("?")[0].toLowerCase();
  const dot = clean.lastIndexOf(".");
  const ext = dot >= 0 ? clean.slice(dot + 1) : "";
  if (["png", "jpg", "jpeg", "webp", "gif", "svg", "avif", "bmp", "ico"].includes(ext)) {
    return "image";
  }
  if (["mp4", "m4v", "mov", "webm"].includes(ext)) {
    return "video";
  }
  if (["mp3", "wav", "m4a", "aac", "ogg", "oga", "flac"].includes(ext)) {
    return "audio";
  }
  if (["md", "markdown", "mdx"].includes(ext)) {
    return "markdown";
  }
  if (["html", "htm"].includes(ext)) {
    return "html";
  }
  if (
    [
      "ts",
      "tsx",
      "js",
      "jsx",
      "py",
      "rs",
      "go",
      "swift",
      "json",
      "yaml",
      "yml",
      "toml",
      "sh",
      "css",
      "sql",
      "txt",
      "log",
    ].includes(ext)
  ) {
    return "code";
  }
  return "file";
}

export function resolveEffectiveBoardLayout(
  items: BoardItem[],
  requested: BoardLayout,
): EffectiveBoardLayout {
  if (requested !== "auto") return requested;
  if (items.length === 0) return "compact";
  if (items.length === 1) {
    const only = items[0];
    if (only.kind === "message" || only.kind === "markdown" || only.kind === "audio") {
      const textLen = (only.text ?? "").length;
      return textLen > 900 ? "stage" : "compact";
    }
    return "stage";
  }
  if (items.length === 2) {
    const bothVisual = items.every((i) => i.kind === "image" || i.kind === "video");
    return bothVisual ? "compare" : "split";
  }
  return "bento";
}

export function computeIdealBoardSize(
  items: BoardItem[],
  layout: EffectiveBoardLayout,
): { width: number; height: number } {
  if (items.length === 0) {
    return clampBoardSize(440, 260);
  }
  if (layout === "compact") {
    const len = items.reduce((acc, i) => acc + (i.text?.length ?? 80), 0);
    const w = len > 320 ? 520 : 420;
    const h = Math.min(540, Math.max(220, 140 + Math.ceil(len / 34) * 20));
    return clampBoardSize(w, h);
  }
  if (layout === "stage") {
    const first = items[0];
    if (first?.kind === "file" && first.previewKind === "pdf") {
      return clampBoardSize(740, 620);
    }
    if (first?.kind === "html") {
      return clampBoardSize(680, 520);
    }
    return clampBoardSize(620, 480);
  }
  if (layout === "compare" || layout === "split") {
    return clampBoardSize(780, 460);
  }
  if (layout === "freeform") {
    return clampBoardSize(860, 580);
  }
  // bento
  const rows = Math.ceil(items.length / 2);
  return clampBoardSize(780, Math.min(700, 220 + rows * 190));
}

export function getBoardSnapshot(): BoardStateSnapshot {
  const items = boardItems();
  const requested = boardRequestedLayout();
  return {
    title: boardTitle(),
    subtitle: boardSubtitle(),
    layout: resolveEffectiveBoardLayout(items, requested),
    requestedLayout: requested,
    items,
    annotations: boardAnnotations(),
    spotlightItemId: boardSpotlightId(),
    version: boardStateVersion(),
  };
}

export function buildBoardContextSummary(): string {
  const items = boardItems();
  if (!boardOpen() && items.length === 0) return "";
  const snap = getBoardSnapshot();
  const itemLines = snap.items.slice(0, 16).map((item) => {
    const label = item.title || item.fileName || item.text?.slice(0, 36) || item.kind;
    return `- ${item.id} (${item.kind}${item.previewKind ? `/${item.previewKind}` : ""}): ${label}`;
  });
  const annNote =
    snap.annotations.length > 0 ? ` | active_annotations=${snap.annotations.length}` : "";
  return [
    `## Halo Board (小黑板)`,
    `status=${boardOpen() ? "open" : "hidden"} | layout=${snap.layout} | title=${snap.title}${annNote}`,
    itemLines.length > 0 ? itemLines.join("\n") : "(empty)",
  ].join("\n");
}

export async function ensureBoardServerOrigin(): Promise<string> {
  const existing = boardServerOrigin();
  if (existing) return existing;
  if (!nativeIoEnabled) return "http://127.0.0.1:0";
  try {
    const info = await Native.boardServerInfo();
    if (info.ok && info.origin) {
      boardServerOrigin.set(info.origin);
      return info.origin;
    }
  } catch {
    // Non-fatal in headless tests
  }
  return "";
}

export interface PresentBoardItemInput {
  id?: string;
  kind?: BoardItemKind;
  title?: string;
  subtitle?: string;
  text?: string;
  html?: string;
  language?: string;
  path?: string;
  span?: 1 | 2;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
}

function assignDefaultFreeformCoords(item: BoardItem, index: number): BoardItem {
  if (typeof item.x === "number" && typeof item.y === "number") return item;
  const col = index % 2;
  const row = Math.floor(index / 2);
  const w = item.w ?? (item.kind === "message" ? 300 : 340);
  const h = item.h ?? (item.kind === "message" ? 190 : 250);
  return {
    ...item,
    x: 36 + col * 370,
    y: 36 + row * 280,
    w,
    h,
  };
}

async function hydrateBoardItem(
  raw: PresentBoardItemInput,
  index: number,
): Promise<{ item?: BoardItem; error?: string }> {
  const id = raw.id?.trim() || `item-${itemSeq++}`;
  const path = raw.path?.trim();
  let kind: BoardItemKind =
    raw.kind ?? (path ? inferBoardItemKindFromPath(path) : raw.html ? "html" : "message");

  if (path) {
    if (nativeIoEnabled) {
      try {
        const reg = await Native.boardRegisterFile(path);
        if (!boardServerOrigin() && reg.origin) {
          boardServerOrigin.set(reg.origin);
        }
        if (!raw.kind) {
          if (reg.mediaKind === "image") kind = "image";
          else if (reg.mediaKind === "video") kind = "video";
          else if (reg.mediaKind === "audio") kind = "audio";
          else if (reg.mediaKind === "markdown") kind = "markdown";
          else if (reg.mediaKind === "code" || reg.mediaKind === "csv") kind = "code";
          else if (reg.mediaKind === "html") kind = "html";
          else kind = "file";
        }
        const item: BoardItem = {
          id,
          kind,
          title: raw.title?.trim() || reg.fileName,
          subtitle: raw.subtitle?.trim(),
          text: raw.text ?? reg.textPreview ?? undefined,
          html: raw.html,
          language: raw.language?.trim() || reg.ext || undefined,
          path: reg.path,
          fileName: reg.fileName,
          ext: reg.ext,
          mimeType: reg.mimeType,
          previewKind: reg.mediaKind,
          sizeBytes: reg.sizeBytes,
          assetUrl: reg.assetUrl,
          thumbUrl: reg.thumbUrl,
          span: raw.span,
          x: raw.x,
          y: raw.y,
          w: raw.w,
          h: raw.h,
        };
        return { item: assignDefaultFreeformCoords(item, index) };
      } catch (err) {
        return {
          error: `无法加载文件 ${path}: ${err instanceof Error ? err.message : String(err)}`,
        };
      }
    } else {
      const fileName = path.split("/").pop() || path;
      const item: BoardItem = {
        id,
        kind,
        title: raw.title?.trim() || fileName,
        subtitle: raw.subtitle?.trim(),
        text: raw.text,
        path,
        fileName,
        previewKind: kind === "image" ? "image" : kind === "video" ? "video" : "quicklook",
        assetUrl: `http://127.0.0.1:0/asset/test/${id}`,
        thumbUrl: `http://127.0.0.1:0/thumb/test/${id}`,
        span: raw.span,
        x: raw.x,
        y: raw.y,
        w: raw.w,
        h: raw.h,
      };
      return { item: assignDefaultFreeformCoords(item, index) };
    }
  }

  const item: BoardItem = {
    id,
    kind,
    title: raw.title?.trim(),
    subtitle: raw.subtitle?.trim(),
    text: raw.text,
    html: raw.html,
    language: raw.language?.trim(),
    span: raw.span,
    x: raw.x,
    y: raw.y,
    w: raw.w,
    h: raw.h,
  };
  return { item: assignDefaultFreeformCoords(item, index) };
}

export async function presentOnBoard(params: {
  title?: string;
  subtitle?: string;
  layout?: BoardLayout;
  mode?: "replace" | "append" | "update";
  items: PresentBoardItemInput[];
}): Promise<{
  ok: boolean;
  itemIds: string[];
  layout: EffectiveBoardLayout;
  count: number;
  warnings: string[];
  version: number;
  wasAlreadyOpen: boolean;
}> {
  await ensureBoardServerOrigin();
  const wasAlreadyOpen = boardOpen();

  const mode = params.mode ?? "replace";
  const prevItems = mode === "replace" ? [] : [...boardItems()];
  const warnings: string[] = [];
  const addedIds: string[] = [];

  for (let i = 0; i < params.items.length; i++) {
    const res = await hydrateBoardItem(params.items[i], prevItems.length + i);
    if (res.error) {
      warnings.push(res.error);
      continue;
    }
    if (!res.item) continue;
    const item = res.item;
    addedIds.push(item.id);
    const existingIdx = prevItems.findIndex((x) => x.id === item.id);
    if (existingIdx >= 0) {
      prevItems[existingIdx] = { ...prevItems[existingIdx], ...item };
    } else {
      prevItems.push(item);
    }
  }

  if (params.title !== undefined) {
    boardTitle.set(params.title.trim() || "Halo 小黑板");
  } else if (mode === "replace" && prevItems.length === 1 && prevItems[0].title) {
    boardTitle.set(prevItems[0].title);
  }
  if (params.subtitle !== undefined) {
    boardSubtitle.set(params.subtitle.trim());
  } else if (mode === "replace") {
    boardSubtitle.set("");
  }

  if (params.layout) {
    boardRequestedLayout.set(params.layout);
  } else if (mode === "replace") {
    boardRequestedLayout.set("auto");
  }

  if (mode === "replace") {
    boardAnnotations.set([]);
    boardSpotlightId.set(null);
    boardUserResized.set(false);
  }

  boardItems.set(prevItems);
  const effLayout = resolveEffectiveBoardLayout(prevItems, boardRequestedLayout());
  if (!boardUserResized()) {
    boardSize.set(computeIdealBoardSize(prevItems, effLayout));
  }
  boardOpen.set(true);
  bumpBoardVersion();

  return {
    ok: addedIds.length > 0 || warnings.length === 0,
    itemIds: addedIds,
    layout: effLayout,
    count: prevItems.length,
    warnings,
    version: boardStateVersion(),
    wasAlreadyOpen,
  };
}

export function annotateOnBoard(params: {
  targetItemId?: string;
  kind?: BoardAnnotationKind;
  region?: BoardRegion;
  toItemId?: string;
  toRegion?: BoardRegion;
  label?: string;
  step?: number;
  color?: string;
  replace?: boolean;
  spotlight?: boolean;
  flyCursor?: boolean;
}): {
  ok: boolean;
  annotationId: string;
  count: number;
  version: number;
  wasAlreadyOpen: boolean;
} {
  const wasAlreadyOpen = boardOpen();
  const items = boardItems();
  const targetId =
    params.targetItemId?.trim() ||
    items[0]?.id ||
    "board";
  const kind: BoardAnnotationKind = params.kind ?? "circle";
  const id = `ann-${annSeq++}`;

  const nextAnn: BoardAnnotation = {
    id,
    kind,
    targetItemId: targetId,
    region: params.region,
    toItemId: params.toItemId?.trim() || undefined,
    toRegion: params.toRegion,
    label: params.label?.trim() || undefined,
    step: typeof params.step === "number" ? params.step : undefined,
    color: params.color?.trim() || undefined,
    createdAt: Date.now(),
  };

  if (params.replace) {
    boardAnnotations.set([nextAnn]);
  } else {
    boardAnnotations.update((list) => [...list, nextAnn]);
  }

  if (kind === "spotlight" || params.spotlight) {
    boardSpotlightId.set(targetId === "board" ? null : targetId);
  } else if (params.replace) {
    boardSpotlightId.set(null);
  }

  if (!boardOpen()) {
    boardOpen.set(true);
  }
  bumpBoardVersion();

  if (params.flyCursor === true && targetId !== "board") {
    pendingCursorFlyRequest.set({
      requestId: `fly-${Date.now()}-${annSeq}`,
      itemId: targetId,
      region: params.region,
      label: params.label?.trim() || "看这里",
      kind,
    });
  }

  return {
    ok: true,
    annotationId: id,
    count: boardAnnotations().length,
    version: boardStateVersion(),
    wasAlreadyOpen,
  };
}

export function controlBoard(params: {
  action:
    | "show"
    | "hide"
    | "clear"
    | "set_layout"
    | "resize"
    | "toggle_pin"
    | "remove_item"
    | "clear_annotations";
  layout?: BoardLayout;
  width?: number;
  height?: number;
  itemId?: string;
  pinned?: boolean;
}): { ok: boolean; open: boolean; layout: EffectiveBoardLayout; count: number } {
  switch (params.action) {
    case "show":
      boardOpen.set(true);
      break;
    case "hide":
      boardOpen.set(false);
      break;
    case "clear":
      boardItems.set([]);
      boardAnnotations.set([]);
      boardSpotlightId.set(null);
      boardTitle.set("Halo 小黑板");
      boardSubtitle.set("");
      boardUserResized.set(false);
      bumpBoardVersion();
      break;
    case "set_layout":
      if (params.layout) {
        boardRequestedLayout.set(params.layout);
        if (!boardUserResized()) {
          const eff = resolveEffectiveBoardLayout(boardItems(), params.layout);
          boardSize.set(computeIdealBoardSize(boardItems(), eff));
        }
        bumpBoardVersion();
      }
      break;
    case "resize":
      if (typeof params.width === "number" || typeof params.height === "number") {
        const cur = boardSize();
        boardUserResized.set(true);
        boardSize.set(
          clampBoardSize(params.width ?? cur.width, params.height ?? cur.height),
        );
      }
      break;
    case "toggle_pin":
      boardPinned.set(params.pinned ?? !boardPinned());
      break;
    case "remove_item":
      if (params.itemId) {
        const id = params.itemId.trim();
        boardItems.update((list) => list.filter((i) => i.id !== id));
        boardAnnotations.update((list) =>
          list.filter((a) => a.targetItemId !== id && a.toItemId !== id),
        );
        if (boardSpotlightId() === id) boardSpotlightId.set(null);
        bumpBoardVersion();
      }
      break;
    case "clear_annotations":
      boardAnnotations.set([]);
      boardSpotlightId.set(null);
      bumpBoardVersion();
      break;
  }
  const effLayout = resolveEffectiveBoardLayout(boardItems(), boardRequestedLayout());
  return {
    ok: true,
    open: boardOpen(),
    layout: effLayout,
    count: boardItems().length,
  };
}

export function updateBoardItemFreeformGeometry(
  itemId: string,
  geom: { x?: number; y?: number; w?: number; h?: number },
): void {
  boardItems.update((list) =>
    list.map((item) => (item.id === itemId ? { ...item, ...geom } : item)),
  );
}
