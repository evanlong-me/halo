import { Image, Scroll, signal, Text, View } from "nsh";
import { Button, Input } from "nsh/base";
import haloMark from "../../assets/halo-mark.png";
import arrowUpIcon from "../../assets/icons/arrow-up.svg";
import shieldIcon from "../../assets/icons/shield.svg";
import slidersIcon from "../../assets/icons/sliders.svg";
import stopIcon from "../../assets/icons/stop.svg";
import trashIcon from "../../assets/icons/trash.svg";
import {
  agentStatus,
  agentStatusText,
  clearTimeline,
  resumeTask,
  startTask,
  stopTask,
  timeline,
} from "../agent/runner";
import { getActiveProvider, setAgentMode, settings } from "../llm/providers";
import type { PermissionItem } from "../native";
import { SectionTitle, StatusDot, SvgIcon, VerticalDivider } from "./primitives";
import { TEXT_BASE, THEME, TRANSITION_FAST } from "./theme";

export interface MainViewProps {
  permissions: () => PermissionItem[];
  shortcutLabel: () => string;
  onOpenPermissions: () => void;
  onOpenSettings: () => void;
}

const QUICK_PROMPTS = [
  { label: "查看当前系统资源占用与最耗电应用", hint: "系统" },
  { label: "总结我当前屏幕上打开的内容", hint: "视觉" },
  { label: "整理桌面上的截屏与临时文件", hint: "自动化" },
];

export function MainView(props: MainViewProps) {
  const promptText = signal("");

  const active = () => getActiveProvider();
  const hasKey = () =>
    Boolean(active().creds.apiKey.trim()) || active().preset.id === "custom";

  const isGuide = () => settings().mode === "guide";

  const corePerms = () => props.permissions().filter((p) => p.category === "core");
  const coreTotal = () => corePerms().length || 5;
  const coreGranted = () => corePerms().filter((p) => p.status === "granted").length;
  const allCoreOk = () => corePerms().length > 0 && coreGranted() === corePerms().length;

  const submitPrompt = (text?: string) => {
    const val = (text ?? promptText()).trim();
    if (!val) return;
    if (!text) promptText.set("");
    void startTask(val);
  };

  const statusColor = () => {
    const st = agentStatus();
    if (st === "running") return THEME.textPrimary;
    if (st === "paused") return THEME.amber;
    if (st === "error") return THEME.rose;
    return THEME.emerald;
  };

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      {/* Raycast-style flush top command input bar */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          paddingHorizontal: 16,
          paddingVertical: 13,
          gap: 11,
          borderBottomWidth: 1,
          borderColor: THEME.divider,
        }}
      >
        <View
          style={{
            width: 22,
            height: 22,
            borderRadius: 6,
            borderCurve: "continuous",
            overflow: "hidden",
          }}
        >
          <Image src={haloMark} style={{ width: 22, height: 22, objectFit: "cover" }} />
        </View>

        <Input
          autoFocus
          value={promptText()}
          onChange={({ value }) => promptText.set(value)}
          onSubmit={() => submitPrompt()}
          submitBehavior="submit"
          placeholder="输入指令，按回车执行…"
          style={{
            ...TEXT_BASE,
            flex: 1,
            fontSize: 14,
            fontWeight: "400",
            color: THEME.textPrimary,
            placeholderColor: THEME.textMuted,
            caretColor: THEME.textPrimary,
            paddingVertical: 2,
            backgroundColor: "transparent",
          }}
        />

        <If when={timeline().length > 0 && agentStatus() !== "running"}>
          <Button
            onPress={clearTimeline}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: 7,
              paddingVertical: 5,
              borderRadius: 6,
              backgroundColor: "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: THEME.bgRowHover }}
          >
            <SvgIcon src={trashIcon} size={12} color={THEME.textMuted} />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: THEME.textSecondary }}>清空</Text>
          </Button>
        </If>

        <Button
          onPress={() => {
            if (agentStatus() === "running") {
              stopTask();
            } else {
              submitPrompt();
            }
          }}
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: 5,
            paddingHorizontal: 10,
            paddingVertical: 5,
            borderRadius: 6,
            borderCurve: "continuous",
            backgroundColor:
              agentStatus() === "running"
                ? THEME.roseBg
                : promptText().trim()
                  ? THEME.ctaBg
                  : THEME.bgPillSubtle,
            ...TRANSITION_FAST,
          }}
          hoverStyle={{
            backgroundColor:
              agentStatus() === "running"
                ? "rgba(248, 113, 113, 0.22)"
                : promptText().trim()
                  ? THEME.ctaBgHover
                  : THEME.bgPillActive,
          }}
        >
          <SvgIcon
            src={agentStatus() === "running" ? stopIcon : arrowUpIcon}
            size={11}
            color={
              agentStatus() === "running"
                ? THEME.rose
                : promptText().trim()
                  ? THEME.ctaText
                  : THEME.textSecondary
            }
          />
          <Text
            style={{
              ...TEXT_BASE,
              fontSize: 11.5,
              fontWeight: "500",
              color:
                agentStatus() === "running"
                  ? THEME.rose
                  : promptText().trim()
                    ? THEME.ctaText
                    : THEME.textSecondary,
            }}
          >
            {agentStatus() === "running" ? "停止" : "发送"}
          </Text>
        </Button>
      </View>

      {/* Main full-bleed content area */}
      <Scroll style={{ flex: 1 }}>
        <If when={timeline().length === 0}>
          <View style={{ paddingBottom: 10 }}>
            <SectionTitle
              text="极简 Mac 桌面操控助手"
              right={`${props.shortcutLabel()} · Esc 中断`}
            />

            <View style={{ paddingHorizontal: 8, gap: 1 }}>
              <Each of={QUICK_PROMPTS} key={(p) => p.label}>
                {(p) => (
                  <Button
                    onPress={() => submitPrompt(p().label)}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      paddingHorizontal: 10,
                      paddingVertical: 10,
                      borderRadius: 8,
                      borderCurve: "continuous",
                      backgroundColor: "transparent",
                      ...TRANSITION_FAST,
                    }}
                    hoverStyle={{ backgroundColor: THEME.bgRowHover }}
                  >
                    <Text
                      style={{
                        ...TEXT_BASE,
                        flex: 1,
                        fontSize: 12.5,
                        color: THEME.textPrimary,
                      }}
                    >
                      {p().label}
                    </Text>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 11,
                        color: THEME.textMuted,
                      }}
                    >
                      {p().hint}
                    </Text>
                  </Button>
                )}
              </Each>
            </View>

            {/* Full-bleed hairline divider + quiet configuration overview rows */}
            <View
              style={{
                marginTop: 10,
                borderTopWidth: 1,
                borderColor: THEME.dividerSoft,
              }}
            >
              <SectionTitle text="当前配置" />
              <View style={{ paddingHorizontal: 8, gap: 1 }}>
                <Button
                  onPress={props.onOpenSettings}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 10,
                    paddingVertical: 9,
                    borderRadius: 8,
                    backgroundColor: "transparent",
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{ backgroundColor: THEME.bgRowHover }}
                >
                  <Text style={{ ...TEXT_BASE, fontSize: 12, color: THEME.textSecondary }}>
                    当前模型引擎
                  </Text>
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11.5,
                      color: hasKey() ? THEME.textPrimary : THEME.amber,
                    }}
                  >
                    {hasKey()
                      ? `${active().preset.shortName} · ${active().creds.model}`
                      : "未配置 API Key"}
                  </Text>
                </Button>

                <Button
                  onPress={() => setAgentMode(isGuide() ? "control" : "guide")}
                  style={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    paddingHorizontal: 10,
                    paddingVertical: 9,
                    borderRadius: 8,
                    backgroundColor: "transparent",
                    ...TRANSITION_FAST,
                  }}
                  hoverStyle={{ backgroundColor: THEME.bgRowHover }}
                >
                  <Text style={{ ...TEXT_BASE, fontSize: 12, color: THEME.textSecondary }}>
                    执行方式
                  </Text>
                  <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: THEME.textPrimary }}>
                    {isGuide() ? "仅观察并标注（不接管键鼠）" : "直接操控键鼠与系统命令"}
                  </Text>
                </Button>
              </View>
            </View>
          </View>
        </If>

        {/* Full-bleed hairline-divided conversation timeline */}
        <Each of={timeline()} key={(item) => item.id}>
          {(item) => {
            const kind = () => item().kind;
            return (
              <View
                style={{
                  paddingHorizontal: 16,
                  paddingVertical: kind() === "tool" ? 6 : 11,
                  borderBottomWidth: kind() === "tool" ? 0 : 1,
                  borderColor: THEME.dividerSoft,
                  backgroundColor:
                    kind() === "system" && item().ok === false
                      ? "rgba(248, 113, 113, 0.06)"
                      : "transparent",
                }}
              >
                <If when={kind() === "user"}>
                  <View style={{ flexDirection: "row", alignItems: "flex-start", gap: 8 }}>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 12,
                        color: THEME.textMuted,
                        paddingTop: 1,
                      }}
                    >
                      ›
                    </Text>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        flex: 1,
                        fontSize: 13,
                        lineHeight: 20,
                        fontWeight: "500",
                        color: THEME.textPrimary,
                      }}
                    >
                      {item().title}
                    </Text>
                  </View>
                </If>

                <If when={kind() === "assistant"}>
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 12.5,
                      lineHeight: 20,
                      color: "#D4D4D8",
                    }}
                  >
                    {item().title}
                  </Text>
                </If>

                <If when={kind() === "tool"}>
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                    <StatusDot
                      color={item().ok === false ? THEME.rose : THEME.emerald}
                      size={5}
                    />
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 11.5,
                        color: item().ok === false ? THEME.rose : THEME.textMuted,
                      }}
                    >
                      {item().title}
                    </Text>
                  </View>
                </If>

                <If when={kind() === "system"}>
                  <View style={{ gap: 2 }}>
                    <Text
                      style={{
                        ...TEXT_BASE,
                        fontSize: 12,
                        fontWeight: "500",
                        color: item().ok === false ? THEME.rose : THEME.amber,
                      }}
                    >
                      {item().title}
                    </Text>
                    <If when={Boolean(item().detail)}>
                      <Text
                        style={{
                          ...TEXT_BASE,
                          fontSize: 11,
                          lineHeight: 16,
                          color: THEME.textSecondary,
                        }}
                      >
                        {item().detail ?? ""}
                      </Text>
                    </If>
                  </View>
                </If>
              </View>
            );
          }}
        </Each>
      </Scroll>

      {/* Active run / pause inline strip */}
      <If when={agentStatus() === "running" || agentStatus() === "paused"}>
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingHorizontal: 16,
            paddingVertical: 8,
            borderTopWidth: 1,
            borderColor: THEME.divider,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 8, flex: 1 }}>
            <StatusDot
              color={agentStatus() === "paused" ? THEME.amber : THEME.textPrimary}
              size={5}
              pulse
            />
            <Text
              style={{
                ...TEXT_BASE,
                flex: 1,
                fontSize: 11.5,
                numberOfLines: 1,
                color: THEME.textSecondary,
              }}
            >
              {agentStatusText()}
            </Text>
          </View>

          <View style={{ flexDirection: "row", gap: 6 }}>
            <If when={agentStatus() === "paused"}>
              <Button
                onPress={() => void resumeTask()}
                style={{
                  paddingHorizontal: 9,
                  paddingVertical: 4,
                  borderRadius: 5,
                  backgroundColor: THEME.ctaBg,
                }}
              >
                <Text
                  style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "600", color: THEME.ctaText }}
                >
                  继续
                </Text>
              </Button>
            </If>
            <Button
              onPress={stopTask}
              style={{
                paddingHorizontal: 9,
                paddingVertical: 4,
                borderRadius: 5,
                backgroundColor: THEME.roseBg,
              }}
            >
              <Text style={{ ...TEXT_BASE, fontSize: 11, fontWeight: "500", color: THEME.rose }}>
                停止
              </Text>
            </Button>
          </View>
        </View>
      </If>

      {/* Raycast signature flush bottom Action Footer Bar */}
      <View
        desktop={{ windowDrag: true }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          paddingHorizontal: 14,
          paddingVertical: 8,
          backgroundColor: THEME.bgFooter,
          borderTopWidth: 1,
          borderColor: THEME.divider,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <StatusDot
              color={statusColor()}
              size={5}
              pulse={agentStatus() === "running" || agentStatus() === "paused"}
            />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 12,
                fontWeight: "600",
                color: THEME.textPrimary,
              }}
            >
              Halo
            </Text>
          </View>

          <VerticalDivider />

          <Button
            onPress={() => setAgentMode(isGuide() ? "control" : "guide")}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 7,
              paddingVertical: 3,
              borderRadius: 5,
              backgroundColor: "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: THEME.bgRowHover }}
          >
            <StatusDot color={isGuide() ? THEME.dotGuide : THEME.dotActive} size={5} />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11.5,
                fontWeight: "500",
                color: THEME.textPrimary,
              }}
            >
              {isGuide() ? "引导" : "接管"}
            </Text>
          </Button>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
          <Button
            onPress={props.onOpenPermissions}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 7,
              paddingVertical: 4,
              borderRadius: 5,
              backgroundColor: "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: THEME.bgRowHover }}
          >
            <SvgIcon
              src={shieldIcon}
              size={11.5}
              color={allCoreOk() ? THEME.emerald : THEME.amber}
            />
            <Text
              style={{
                ...TEXT_BASE,
                fontSize: 11.5,
                fontVariant: ["tabular-nums"],
                color: allCoreOk() ? THEME.textSecondary : THEME.amber,
              }}
            >
              {`权限 ${coreGranted()}/${coreTotal()}`}
            </Text>
          </Button>

          <VerticalDivider />

          <Button
            onPress={props.onOpenSettings}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: 5,
              paddingHorizontal: 7,
              paddingVertical: 4,
              borderRadius: 5,
              backgroundColor: "transparent",
              ...TRANSITION_FAST,
            }}
            hoverStyle={{ backgroundColor: THEME.bgRowHover }}
          >
            <SvgIcon src={slidersIcon} size={11.5} color={THEME.textSecondary} />
            <Text style={{ ...TEXT_BASE, fontSize: 11.5, color: THEME.textSecondary }}>设置</Text>
          </Button>
        </View>
      </View>
    </View>
  );
}
