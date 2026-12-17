import { cleanup, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import clockIcon from "../../assets/icons/clock.svg";
import trashIcon from "../../assets/icons/trash.svg";
import { agentStatus, removeAgent, removeAllAgents } from "../agent/runner";
import {
  activeAgent,
  agents,
  formatRelativeTime,
  formatTokenCount,
  getTotalHistoryTokens,
  type AgentSession,
} from "../agent/sessions";
import { playSfx } from "../agent/sfx";
import {
  footerBarStyle,
  inputBoxStyle,
  PageHeader,
  SegmentedControl,
  settingsCardStyle,
  SvgIcon,
  UIButton,
} from "./primitives";
import { TEXT_BASE, theme } from "./theme";
import {
  sessionModeLabel,
  TrajectoryDetailView,
  TrajectorySessionCard,
} from "./TrajectoryViews";

export type TrajectoryFilter = "all" | "desktop" | "realtime" | "chat";

export interface TrajectoriesViewProps {
  detailOpen: () => boolean;
  onOpenDetail: (id: string) => void;
  onCloseDetail: () => void;
  onReplay: (id: string) => void;
  onBack: () => void;
}

export function filterTrajectorySessions(
  list: AgentSession[],
  filter: TrajectoryFilter,
  query: string,
): AgentSession[] {
  const byKind = list.filter((session) => {
    if (filter === "desktop") return session.mode !== "realtime" && session.stepCount > 0;
    if (filter === "realtime") return session.mode === "realtime";
    if (filter === "chat") return session.mode !== "realtime" && session.stepCount === 0;
    return true;
  });

  const q = query.trim().toLowerCase();
  if (!q) return byKind;

  return byKind.filter((session) => {
    if (session.title.toLowerCase().includes(q)) return true;
    if (session.prompt.toLowerCase().includes(q)) return true;
    if (session.lastOutcome.toLowerCase().includes(q)) return true;
    if (session.tokenUsage?.model?.toLowerCase().includes(q)) return true;
    return session.recordedSteps.some(
      (step) =>
        step.label.toLowerCase().includes(q) ||
        (step.app ? step.app.toLowerCase().includes(q) : false),
    );
  });
}

export function TrajectoriesView(props: TrajectoriesViewProps) {
  const query = signal("");
  const filter = signal<TrajectoryFilter>("all");
  const confirmClearAll = signal(false);
  let clearTimer: ReturnType<typeof setTimeout> | null = null;

  const cancelClearConfirm = () => {
    if (clearTimer) {
      clearTimeout(clearTimer);
      clearTimer = null;
    }
    confirmClearAll.set(false);
  };

  cleanup(() => {
    if (clearTimer) {
      clearTimeout(clearTimer);
      clearTimer = null;
    }
  });

  const armClearConfirm = () => {
    playSfx("confirm");
    confirmClearAll.set(true);
    if (clearTimer) clearTimeout(clearTimer);
    clearTimer = setTimeout(() => {
      confirmClearAll.set(false);
      clearTimer = null;
    }, 4500);
  };

  const confirmAndClearAll = () => {
    cancelClearConfirm();
    playSfx("back");
    removeAllAgents();
  };

  const resetFilters = () => {
    playSfx("confirm");
    query.set("");
    filter.set("all");
  };

  const showingDetail = () => props.detailOpen() && activeAgent() !== null;
  const currentSession = () => activeAgent();
  const totalTokens = () => getTotalHistoryTokens();
  const totalSteps = () => agents().reduce((sum, item) => sum + item.stepCount, 0);
  const filtered = () => filterTrajectorySessions(agents(), filter(), query());
  const isFiltered = () => Boolean(query().trim()) || filter() !== "all";

  const headerRightText = () => {
    const count = agents().length;
    const tok = totalTokens();
    return tok > 0 ? `${count} 条 · 累计 ${formatTokenCount(tok)} tok` : `${count} 条`;
  };

  const detailRightText = () => {
    const s = currentSession();
    if (!s) return "";
    return [sessionModeLabel(s), formatRelativeTime(s.updatedAt)].filter(Boolean).join(" · ");
  };

  const footerSummaryText = () => {
    const total = agents().length;
    if (total === 0) return "暂无历史记录";
    if (isFiltered()) {
      return `显示 ${filtered().length} / ${total} 条`;
    }
    return `共 ${total} 条 · ${totalSteps()} 步`;
  };

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      <If when={showingDetail()}>
        <PageHeader
          title="任务详情"
          onBack={props.onCloseDetail}
          rightText={detailRightText}
        />

        <Scroll style={{ flex: 1 }}>
          <TrajectoryDetailView onReplay={props.onReplay} />
        </Scroll>

        <View style={footerBarStyle()}>
          <UIButton
            label="返回轨迹列表"
            variant="ghost"
            size="md"
            onPress={() => {
              playSfx("back");
              props.onCloseDetail();
            }}
          />
          <UIButton
            label="删除轨迹"
            icon={trashIcon}
            variant="danger"
            size="md"
            disabled={() => agentStatus() === "running"}
            onPress={() => {
              const id = currentSession()?.id;
              if (!id) return;
              playSfx("back");
              removeAgent(id);
              props.onCloseDetail();
            }}
          />
        </View>
      </If>

      <If when={!showingDetail()}>
        <PageHeader
          title="任务轨迹"
          onBack={props.onBack}
          rightText={headerRightText}
        />

        <View
          style={{
            paddingHorizontal: 14,
            paddingVertical: 9,
            gap: 8,
            borderBottomWidth: 1,
            borderColor: theme().dividerSoft,
          }}
        >
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Input
              value={query()}
              onChange={({ value }) => {
                cancelClearConfirm();
                query.set(value);
              }}
              placeholder="搜索任务标题、结果或应用…"
              style={{ ...inputBoxStyle(), flex: 1 }}
            />
            <If when={Boolean(query().trim())}>
              <UIButton
                label="清除"
                variant="ghost"
                size="md"
                onPress={() => {
                  playSfx("back");
                  query.set("");
                }}
              />
            </If>
          </View>

          <SegmentedControl<TrajectoryFilter>
            value={filter}
            onChange={(next) => {
              cancelClearConfirm();
              filter.set(next);
            }}
            options={[
              { value: "all", label: "全部" },
              { value: "desktop", label: "桌面操作" },
              { value: "realtime", label: "实时对话" },
              { value: "chat", label: "对话" },
            ]}
          />
        </View>

        <Scroll style={{ flex: 1 }}>
          <View style={{ paddingHorizontal: 14, paddingVertical: 12, gap: 6 }}>
            <If when={filtered().length > 0}>
              <Each of={filtered()} key={(a) => a.id}>
                {(a) => (
                  <TrajectorySessionCard
                    session={a}
                    onOpen={(id) => {
                      cancelClearConfirm();
                      props.onOpenDetail(id);
                    }}
                    onReplay={(id) => {
                      cancelClearConfirm();
                      props.onReplay(id);
                    }}
                    onDelete={(id) => {
                      cancelClearConfirm();
                      removeAgent(id);
                    }}
                  />
                )}
              </Each>
            </If>

            <If when={agents().length === 0}>
              <View
                style={{
                  ...settingsCardStyle(),
                  paddingHorizontal: 16,
                  paddingVertical: 20,
                  alignItems: "center",
                  gap: 6,
                }}
              >
                <SvgIcon src={clockIcon} size={18} color={theme().textFaint} />
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 12.5,
                    fontWeight: "500",
                    color: theme().textSecondary,
                  }}
                >
                  暂无任务轨迹
                </Text>
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 11,
                    color: theme().textMuted,
                    textAlign: "center",
                  }}
                >
                  按住说话或在主页运行指令后，每次执行步骤与耗时都会记录在这里
                </Text>
              </View>
            </If>

            <If when={agents().length > 0 && filtered().length === 0}>
              <View
                style={{
                  ...settingsCardStyle(),
                  paddingHorizontal: 16,
                  paddingVertical: 18,
                  alignItems: "center",
                  gap: 8,
                }}
              >
                <Text
                  style={{
                    ...TEXT_BASE,
                    fontSize: 12,
                    fontWeight: "500",
                    color: theme().textSecondary,
                  }}
                >
                  没有匹配的任务轨迹
                </Text>
                <UIButton
                  label="重置筛选"
                  variant="secondary"
                  size="sm"
                  onPress={resetFilters}
                />
              </View>
            </If>
          </View>
        </Scroll>

        <View style={footerBarStyle()}>
          <Text
            style={{
              ...TEXT_BASE,
              flex: 1,
              fontSize: 11,
              fontVariant: ["tabular-nums"],
              numberOfLines: 1,
              color: theme().textMuted,
            }}
          >
            {footerSummaryText()}
          </Text>

          <If when={agents().length > 0 && !confirmClearAll()}>
            <UIButton
              label="清空全部"
              icon={trashIcon}
              variant="ghost"
              size="md"
              disabled={() => agentStatus() === "running"}
              onPress={armClearConfirm}
            />
          </If>

          <If when={agents().length > 0 && confirmClearAll()}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <UIButton
                label="取消"
                variant="ghost"
                size="sm"
                onPress={() => {
                  playSfx("back");
                  cancelClearConfirm();
                }}
              />
              <UIButton
                label="确认清空"
                variant="danger"
                size="sm"
                disabled={() => agentStatus() === "running"}
                onPress={confirmAndClearAll}
              />
            </View>
          </If>
        </View>
      </If>
    </View>
  );
}
