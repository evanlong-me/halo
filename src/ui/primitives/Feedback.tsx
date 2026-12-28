import { cleanup, effect, Image, signal, Text, View, type ImageAsset } from "nsh";
import { Button } from "nsh/base";
import { chevronLeftIcon } from "../icons";
import { playSfx } from "../../agent/voice/sfx";
import { splitHotkeyTokens } from "../../llm/providers";
import { TEXT_BASE, TEXT_KBD, THEME, theme, TRANSITION_FAST, TRANSITION_SMOOTH } from "../theme";
import { UIButton } from "./Buttons";

export function StatusDot(props: { color: string; size?: number; pulse?: boolean }) {
  const s = props.size ?? 3.5;
  return (
    <View
      style={{
        width: s,
        height: s,
        borderRadius: s / 2,
        backgroundColor: props.color,
        flexShrink: 0,
        transitionProperty: "background-color, opacity",
        transitionDuration: "180ms",
        transitionTimingFunction: "ease-out",
        animationName: props.pulse ? "pulse" : "none",
        animationDuration: "1800ms",
        animationIterationCount: "infinite",
      }}
    />
  );
}


export function DownloadProgressBar(props: {
  progress: number;
  compact?: boolean;
  showPercent?: boolean;
  indeterminate?: boolean;
}) {
  const clamped = () => Math.max(0, Math.min(1, Number.isFinite(props.progress) ? props.progress : 0));
  const pct = () => Math.round(clamped() * 100);
  const trackH = () => (props.compact ? 1.5 : 2);
  const isWaiting = () => Boolean(props.indeterminate && clamped() <= 0);

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: props.compact ? 8 : 10 }}>
      <View
        style={{
          flex: 1,
          height: trackH(),
          borderRadius: 999,
          overflow: "hidden",
          position: "relative",
          backgroundColor: theme().progressTrack,
        }}
      >
        <If when={!isWaiting()}>
          <View
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: 0,
              right: 0,
              borderRadius: 999,
              backgroundColor: theme().progressFill,
              transformOrigin: "left center",
              transform: [{ scaleX: clamped() }],
              opacity: clamped() > 0 ? 0.94 : 0,
              ...TRANSITION_SMOOTH,
            }}
          />
        </If>
        <If when={isWaiting()}>
          <View
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: 0,
              width: "32%",
              borderRadius: 999,
              backgroundColor: theme().progressFill,
              opacity: 0.65,
              animationName: "pulse",
              animationDuration: "1300ms",
              animationIterationCount: "infinite",
            }}
          />
        </If>
      </View>
      <If when={props.showPercent !== false}>
        <Text
          style={{
            ...TEXT_BASE,
            width: props.compact ? 26 : 30,
            textAlign: "right",
            fontSize: props.compact ? 10 : 10.5,
            fontWeight: "400",
            fontVariant: ["tabular-nums"],
            color: theme().textMuted,
            flexShrink: 0,
          }}
        >
          {isWaiting() ? "…" : `${pct()}%`}
        </Text>
      </If>
    </View>
  );
}

export function HairlineProgress(props: { total: number; filled: number; color?: string }) {
  const isContinuous = () => props.total > 16;
  const fillColor = () => props.color ?? theme().textPrimary;
  const ratio = () => {
    const safeTotal = Math.max(1, props.total);
    return Math.max(0, Math.min(1, props.filled / safeTotal));
  };
  const indices = () => Array.from({ length: Math.max(1, Math.min(16, props.total)) }, (_, i) => i);

  return (
    <View>
      <If when={isContinuous()}>
        <View
          style={{
            height: 2.5,
            borderRadius: 1.5,
            overflow: "hidden",
            position: "relative",
            backgroundColor: theme().progressTrack,
          }}
        >
          <View
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: 0,
              right: 0,
              borderRadius: 1.5,
              backgroundColor: fillColor(),
              transformOrigin: "left center",
              transform: [{ scaleX: ratio() }],
              opacity: ratio() > 0 ? 1 : 0,
              ...TRANSITION_SMOOTH,
            }}
          />
        </View>
      </If>
      <If when={!isContinuous()}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Each of={indices()} key={(i) => String(i)}>
            {(idx) => {
              const lit = () => idx() < props.filled;
              return (
                <View
                  style={{
                    flex: 1,
                    height: 2.5,
                    borderRadius: 1.5,
                    overflow: "hidden",
                    position: "relative",
                    backgroundColor: theme().progressTrack,
                  }}
                >
                  <View
                    style={{
                      position: "absolute",
                      top: 0,
                      bottom: 0,
                      left: 0,
                      right: 0,
                      borderRadius: 1.5,
                      backgroundColor: fillColor(),
                      transformOrigin: "left center",
                      transform: [{ scaleX: lit() ? 1 : 0 }],
                      opacity: lit() ? 1 : 0,
                      ...TRANSITION_SMOOTH,
                    }}
                  />
                </View>
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}
