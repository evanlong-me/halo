import { Text, View } from "nsh";
import { Button } from "nsh/base";
import { L } from "../../i18n";
import { playSfx } from "../../agent/voice/sfx";
import { DownloadProgressBar, StatusDot } from "../primitives";
import { TEXT_BASE, theme, TRANSITION_FAST } from "../theme";

export function HomeStatusNotices(props: {
  showDownloading: () => boolean;
  showHotkeysDisabled: () => boolean;
  progress: () => number;
  indeterminate: () => boolean;
  onOpenAppSettings: (tab: "controls" | "audio" | "system") => void;
}) {
  return (
    <If when={props.showHotkeysDisabled() || props.showDownloading()}>
      <View
        style={{
          marginTop: 10,
          paddingTop: 8,
          paddingHorizontal: 10,
          gap: 2,
          borderTopWidth: 1,
          borderColor: theme().dividerSoft,
        }}
      >
        <If when={props.showDownloading()}>
          <Button
            onPress={() => {
              playSfx("confirm");
              props.onOpenAppSettings("audio");
            }}
            style={{
              minHeight: 34,
              paddingHorizontal: 10,
              paddingVertical: 7,
              borderRadius: 9,
              borderCurve: "continuous",
              justifyContent: "center",
              gap: 6,
              backgroundColor: "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: theme().bgRowHover }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <View
                style={{ flexDirection: "row", alignItems: "center", gap: 7, flex: 1, minWidth: 0 }}
              >
                <StatusDot color={theme().amber} size={3.5} pulse />
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 12,
                    color: theme().textSecondary,
                    numberOfLines: 1,
                  }}
                >
                  {L("正在下载可选离线包", "Downloading optional voice pack")}
                </Text>
              </View>
              <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textFaint, flexShrink: 0 }}>
                {L("查看", "View")}
              </Text>
            </View>
            <DownloadProgressBar
              progress={props.progress()}
              indeterminate={props.indeterminate()}
              compact
            />
          </Button>
        </If>
        <If when={props.showHotkeysDisabled()}>
          <Button
            onPress={() => {
              playSfx("confirm");
              props.onOpenAppSettings("controls");
            }}
            style={{
              height: 34,
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 10,
              borderRadius: 9,
              borderCurve: "continuous",
              backgroundColor: "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: theme().bgRowHover }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", gap: 7 }}>
              <StatusDot color={theme().amber} size={3.5} />
              <Text style={{ ...TEXT_BASE, fontSize: 12, color: theme().textSecondary }}>
                {L("语音唤醒快捷键均已关闭", "Voice hotkeys are disabled")}
              </Text>
            </View>
            <Text style={{ ...TEXT_BASE, fontSize: 11, color: theme().textFaint }}>
              {L("去开启", "Enable")}
            </Text>
          </Button>
        </If>
      </View>
    </If>
  );
}
