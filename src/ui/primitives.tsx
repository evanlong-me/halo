import { Image, Text, View, type ImageAsset } from "nsh";
import { TEXT_BASE, theme } from "./theme";

export function SectionTitle(props: { text: string; right?: string }) {
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 18,
        paddingTop: 15,
        paddingBottom: 7,
      }}
    >
      <Text
        style={{
          ...TEXT_BASE,
          fontSize: 11,
          fontWeight: "500",
          color: theme().textMuted,
        }}
      >
        {props.text}
      </Text>
      <If when={Boolean(props.right)}>
        <Text
          style={{
            ...TEXT_BASE,
            fontSize: 10.5,
            color: theme().textFaint,
          }}
        >
          {props.right ?? ""}
        </Text>
      </If>
    </View>
  );
}

export function StatusDot(props: { color: string; size?: number; pulse?: boolean }) {
  const s = props.size ?? 5;
  return (
    <View
      style={{
        width: s,
        height: s,
        borderRadius: s / 2,
        backgroundColor: props.color,
        animationName: props.pulse ? "pulse" : "none",
        animationDuration: "1800ms",
        animationIterationCount: "infinite",
      }}
    />
  );
}

export function VerticalDivider(props: { height?: number }) {
  return (
    <View
      style={{
        width: 1,
        height: props.height ?? 12,
        backgroundColor: theme().divider,
      }}
    />
  );
}

export function SvgIcon(props: { src: ImageAsset; size?: number; color?: string }) {
  const sz = props.size ?? 13;
  return (
    <Image
      src={props.src}
      style={{
        width: sz,
        height: sz,
        tintColor: props.color ?? theme().textSecondary,
        objectFit: "contain",
      }}
    />
  );
}

export function HairlineProgress(props: { total: number; filled: number; color: string }) {
  const indices = () => Array.from({ length: Math.max(1, props.total) }, (_, i) => i);

  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Each of={indices()} key={(i) => String(i)}>
        {(idx) => (
          <View
            style={{
              flex: 1,
              height: 2,
              borderRadius: 1,
              backgroundColor:
                idx() < props.filled ? props.color : theme().progressTrack,
            }}
          />
        )}
      </Each>
    </View>
  );
}
