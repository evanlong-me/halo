import { colorScheme, effect, signal, Text, View, WebView, type WebViewRef } from "nsh";
import { Button } from "nsh/base";
import { Window } from "nsh/desktop";
import {
  boardAnnotations,
  boardItems,
  boardOpen,
  boardPinned,
  boardRequestedLayout,
  boardServerOrigin,
  boardSize,
  boardStateVersion,
  boardTitle,
  boardUserResized,
  clampBoardSize,
  controlBoard,
  ensureBoardServerOrigin,
  getBoardSnapshot,
  pendingCursorFlyRequest,
  updateBoardItemFreeformGeometry,
  type BoardLayout,
} from "../agent/board";
import { Native } from "../native";
import { invalidateCursorSyncCache, setCursorCircleHoldActive } from "../agent/cursor-status";
import { buildBoardWebViewHtml } from "./boardHtml";
import { TEXT_BASE, THEME, theme, TRANSITION_APPEARANCE } from "./theme";

const BOARD_HEADER_HEIGHT = 36;
const STATIC_BOARD_HTML = buildBoardWebViewHtml();

export function BoardWindow() {
  const webReady = signal(false);
  let webRef: WebViewRef | null = null;
  let programmaticResizeUntil = 0;

  void ensureBoardServerOrigin();

  const applyProgrammaticWindowSize = (width: number, height: number) => {
    const win = Window.get("board");
    if (!win) return;
    const clamped = clampBoardSize(width, height);
    programmaticResizeUntil = Date.now() + 360;
    win.setBounds({ size: clamped, animated: true });
  };

  effect(() => {
    boardStateVersion();
    const scheme = colorScheme();
    const ready = webReady();
    if (!ready || !webRef) return;

    const snap = getBoardSnapshot();
    webRef.postMessage(
      JSON.stringify({
        type: "state",
        payload: {
          ...snap,
          theme: scheme === "light" ? "light" : "dark",
        },
      }),
    );
  });

  effect(() => {
    const req = pendingCursorFlyRequest();
    const ready = webReady();
    if (!req || !ready || !webRef) return;
    pendingCursorFlyRequest.set(null);
    webRef.postMessage(
      JSON.stringify({
        type: "query_rect",
        requestId: req.requestId,
        itemId: req.itemId,
        region: req.region,
        label: req.label,
        kind: req.kind,
      }),
    );
  });

  effect(() => {
    if (!boardOpen() || boardUserResized()) return;
    const sz = boardSize();
    applyProgrammaticWindowSize(sz.width, sz.height);
  });

  const handleWebMessage = (rawData: string) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(rawData) as Record<string, unknown>;
    } catch {
      return;
    }

    const type = String(msg.type ?? "");
    switch (type) {
      case "ready": {
        webReady.set(true);
        const snap = getBoardSnapshot();
        webRef?.postMessage(
          JSON.stringify({
            type: "state",
            payload: {
              ...snap,
              theme: colorScheme() === "light" ? "light" : "dark",
            },
          }),
        );
        break;
      }
      case "resize": {
        if (boardUserResized()) break;
        const w = Number(msg.width ?? 0);
        const h = Number(msg.height ?? 0);
        if (w > 80 && h > 40) {
          const cur = boardSize();
          const next = clampBoardSize(Math.max(cur.width, w), h + BOARD_HEADER_HEIGHT + 4);
          if (Math.abs(next.height - cur.height) > 12 || Math.abs(next.width - cur.width) > 16) {
            boardSize.set(next);
            applyProgrammaticWindowSize(next.width, next.height);
          }
        }
        break;
      }
      case "target_rect": {
        const win = Window.get("board");
        const bounds = win?.state()?.contentBounds;
        if (!bounds) break;
        const cx = Number(msg.cx ?? 0);
        const cy = Number(msg.cy ?? 0);
        const w = Number(msg.w ?? 80);
        const h = Number(msg.h ?? 44);
        const label = String(msg.label ?? "看这里");
        const kind = String(msg.kind ?? "circle");
        const globalX = bounds.origin.x + cx;
        const globalY = bounds.origin.y + BOARD_HEADER_HEIGHT + cy;
        invalidateCursorSyncCache();
        setCursorCircleHoldActive(true);
        void Native.virtualCursor({
          cmd: kind === "circle" || kind === "box" ? "circle" : "point",
          x: globalX,
          y: globalY,
          width: w,
          height: h,
          label,
          holdSeconds: 4.5,
        });
        break;
      }
      case "copy_image": {
        const path = typeof msg.path === "string" ? msg.path : "";
        if (path) void Native.clipboardWrite({ imagePath: path });
        break;
      }
      case "copy_file": {
        const path = typeof msg.path === "string" ? msg.path : "";
        if (path) void Native.clipboardWrite({ filePaths: [path] });
        break;
      }
      case "copy_text": {
        const text = typeof msg.text === "string" ? msg.text : "";
        if (text) void Native.clipboardWrite({ text });
        break;
      }
      case "quicklook": {
        const path = typeof msg.path === "string" ? msg.path : "";
        if (path) void Native.quicklookPreview(path);
        break;
      }
      case "reveal_finder": {
        const path = typeof msg.path === "string" ? msg.path : "";
        if (path) void Native.revealPathInFinder(path);
        break;
      }
      case "remove_item": {
        const itemId = typeof msg.itemId === "string" ? msg.itemId : "";
        if (itemId) controlBoard({ action: "remove_item", itemId });
        break;
      }
      case "freeform_geom": {
        const itemId = typeof msg.itemId === "string" ? msg.itemId : "";
        if (itemId) {
          updateBoardItemFreeformGeometry(itemId, {
            x: typeof msg.x === "number" ? msg.x : undefined,
            y: typeof msg.y === "number" ? msg.y : undefined,
            w: typeof msg.w === "number" ? msg.w : undefined,
            h: typeof msg.h === "number" ? msg.h : undefined,
          });
        }
        break;
      }
      case "escape": {
        boardOpen.set(false);
        break;
      }
    }
  };

  const setLayoutMode = (layout: BoardLayout) => {
    controlBoard({ action: "set_layout", layout });
  };

  const layoutChip = (label: string, value: BoardLayout) => {
    const active = boardRequestedLayout() === value;
    return (
      <Button
        onPress={() => setLayoutMode(value)}
        style={{
          paddingHorizontal: 8,
          height: 22,
          borderRadius: 6,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: active ? theme().bgPillActive : "transparent",
          borderWidth: active ? 0.5 : 0,
          borderColor: theme().borderWindow,
        }}
      >
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 10.5,
            fontWeight: active ? "600" : "400",
            color: active ? theme().textPrimary : theme().textMuted,
          }}
        >
          {label}
        </Text>
      </Button>
    );
  };

  return (
    <Window
      id="board"
      title="Halo 小黑板"
      open={boardOpen()}
      kind="panel"
      frame="none"
      transparent
      shadow
      level={boardPinned() ? "floating" : "normal"}
      workspaces="all"
      backdrop="none"
      defaultSize={boardSize()}
      minSize={{ width: 340, height: 200 }}
      defaultPosition="center"
      resizable
      movable
      activate={false}
      closeOnBlur={false}
      closeOnEscape={false}
      onOpenChange={({ open }) => {
        if (!open) boardOpen.set(false);
      }}
      onBoundsChange={({ bounds }) => {
        if (Date.now() > programmaticResizeUntil) {
          boardUserResized.set(true);
          boardSize.set({
            width: Math.round(bounds.size.width),
            height: Math.round(bounds.size.height),
          });
        }
      }}
    >
      <View
        macos={{
          backdrop: {
            material: "hudWindow",
            blending: "behindWindow",
            state: "active",
          },
        }}
        style={{
          flex: 1,
          borderRadius: THEME.radiusWindow,
          borderCurve: "continuous",
          overflow: "hidden",
          backgroundColor: theme().bgWindow,
          borderWidth: 0.5,
          borderColor: theme().borderWindow,
          ...TRANSITION_APPEARANCE,
        }}
      >
        {/* Header Bar */}
        <View
          style={{
            height: BOARD_HEADER_HEIGHT,
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 12,
            borderBottomWidth: 0.5,
            borderColor: theme().divider,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flex: 1 }}>
            <View
              style={{
                width: 6,
                height: 6,
                borderRadius: 3,
                backgroundColor: boardItems().length > 0 ? theme().emerald : theme().textMuted,
              }}
            />
            <Text
              style={{
                ...TEXT_BASE,
                numberOfLines: 1,
                fontSize: 12,
                fontWeight: "600",
                color: theme().textPrimary,
              }}
            >
              {boardTitle()}
            </Text>
            <If when={boardItems().length > 0}>
              <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().textFaint }}>
                {`(${boardItems().length})`}
              </Text>
            </If>
          </View>

          <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
            {layoutChip("自动", "auto")}
            {layoutChip("对比", "compare")}
            {layoutChip("自由", "freeform")}

            <If when={boardAnnotations().length > 0}>
              <Button
                onPress={() => controlBoard({ action: "clear_annotations" })}
                style={{
                  paddingHorizontal: 7,
                  height: 22,
                  borderRadius: 6,
                  alignItems: "center",
                  justifyContent: "center",
                  backgroundColor: theme().bgPillSubtle,
                }}
              >
                <Text style={{ ...TEXT_BASE, fontSize: 10.5, color: theme().amber }}>清圈</Text>
              </Button>
            </If>

            <Button
              onPress={() => controlBoard({ action: "toggle_pin" })}
              style={{
                paddingHorizontal: 7,
                height: 22,
                borderRadius: 6,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: boardPinned() ? theme().bgPillActive : "transparent",
              }}
            >
              <Text
                style={{
                  ...TEXT_BASE,
                  fontSize: 10.5,
                  color: boardPinned() ? theme().textPrimary : theme().textMuted,
                }}
              >
                {boardPinned() ? "置顶" : "普通"}
              </Text>
            </Button>

            <Button
              onPress={() => boardOpen.set(false)}
              style={{
                width: 22,
                height: 22,
                borderRadius: 6,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: theme().bgPillSubtle,
              }}
            >
              <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textMuted }}>×</Text>
            </Button>
          </View>
        </View>

        {/* WebView Canvas */}
        <WebView
          ref={(node) => {
            webRef = node;
          }}
          html={STATIC_BOARD_HTML}
          baseUrl={boardServerOrigin() || undefined}
          allowOrigin={boardServerOrigin() || undefined}
          scrollable
          javaScriptEnabled
          zoomable
          onLoad={() => {
            webReady.set(true);
          }}
          onMessage={(e) => {
            handleWebMessage(e.data);
          }}
          style={{ flex: 1 }}
        />
      </View>
    </Window>
  );
}
