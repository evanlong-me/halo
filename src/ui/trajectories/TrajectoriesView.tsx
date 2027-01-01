import { clockIcon, trashIcon } from "../icons";
import {
  cleanup,
  computed,
  List,
  Scroll,
  signal,
  Text,
  View,
  type ListRef,
  type ReadonlyListSource,
} from "nsh";
import { Input } from "nsh/base";
import { L } from "../../i18n";
import { agentStatus, removeAgent, removeAllAgents } from "../../agent/runtime";
import {
  activeAgent,
  agents,
  formatTokenCount,
  getCloudSessionTokenUsage,
  type AgentSession,
} from "../../agent/memory/sessions";
import { playSfx } from "../../agent/voice/sfx";
import {
  ChoiceChip,
  footerBarStyle,
  inputBoxStyle,
  PageHeader,
  settingsCardStyle,
  SvgIcon,
  UIButton,
} from "../primitives";
import { TEXT_BASE, theme } from "../theme";
import {
  TrajectoryDetailView,
  type TrajectorySessionCardProps,
} from "./index";

import { DEBOUNCE_THRESHOLD, extractTopTrajectoryKeywords, filterIndexedTrajectories, filterTrajectorySessions, getIndexedTrajectory, MAX_TOP_KEYWORDS, SEARCH_DEBOUNCE_MS, type IndexedTrajectory, type TrajectoryKeywordChip } from "./search";
import { TrajectorySessionCard } from "./SessionCard";

export { extractTopTrajectoryKeywords, filterTrajectorySessions, type TrajectoryKeywordChip };

export interface TrajectoriesViewProps {
  detailOpen: () => boolean;
  onOpenDetail: (id: string) => void;
  onCloseDetail: () => void;
  onBackToList?: () => void;
  onReplay: (id: string) => void;
  onBack: () => void;
}


function toListSource<T>(items: readonly T[]): ReadonlyListSource<T> {
  return {
    length: items.length,
    at: (index: number) => items[index]!,
  };
}

export function TrajectoriesView(props: TrajectoriesViewProps) {
  const queryInput = signal("");
  const debouncedQuery = signal("");
  const activeKeyword = signal("");
  const confirmClearAll = signal(false);

  let listRef: ListRef | null = null;
  let clearTimer: ReturnType<typeof setTimeout> | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;

  const scrollToTop = () => {
    listRef?.scrollToOffset({ offset: 0, animated: false });
  };

  const cancelClearConfirm = () => {
    if (clearTimer) {
      clearTimeout(clearTimer);
      clearTimer = null;
    }
    confirmClearAll.set(false);
  };

  const cancelDebounce = () => {
    if (debounceTimer) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  cleanup(() => {
    cancelClearConfirm();
    cancelDebounce();
  });

  const handleQueryChange = (value: string) => {
    cancelClearConfirm();
    queryInput.set(value);
    cancelDebounce();
    if (!value.trim() || agents().length <= DEBOUNCE_THRESHOLD) {
      debouncedQuery.set(value);
      scrollToTop();
      return;
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      debouncedQuery.set(value);
      scrollToTop();
    }, SEARCH_DEBOUNCE_MS);
  };

  const clearQueryInput = () => {
    cancelDebounce();
    queryInput.set("");
    debouncedQuery.set("");
    scrollToTop();
  };

  const toggleKeyword = (key: string) => {
    cancelClearConfirm();
    playSfx("confirm");
    activeKeyword.set(activeKeyword() === key ? "" : key);
    scrollToTop();
  };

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
    cancelDebounce();
    queryInput.set("");
    debouncedQuery.set("");
    activeKeyword.set("");
    scrollToTop();
  };

  /**
   * Single-pass memoized dataset over `agents()`:
   * Re-runs ONLY when `agents()` changes (never on typing, filter switches, or scrolling).
   */
  const dataset = computed(() => {
    const raw = agents();
    const indexed = new Array<IndexedTrajectory>(raw.length);
    const keywordCounts = new Map<string, TrajectoryKeywordChip>();
    let totalTokens = 0;
    let totalSteps = 0;

    for (let i = 0; i < raw.length; i += 1) {
      const s = raw[i]!;
      const idx = getIndexedTrajectory(s);
      indexed[i] = idx;
      totalTokens += getCloudSessionTokenUsage(s.tokenUsage)?.totalTokens ?? 0;
      totalSteps += s.stepCount;
      const kws = idx.keywords;
      for (let j = 0; j < kws.length; j += 1) {
        const label = kws[j]!;
        const key = label.toLowerCase();
        const existing = keywordCounts.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          keywordCounts.set(key, { key, label, count: 1 });
        }
      }
    }

    const topKeywords =
      keywordCounts.size === 0
        ? []
        : Array.from(keywordCounts.values())
            .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
            .slice(0, MAX_TOP_KEYWORDS);

    return {
      indexed,
      totalCount: raw.length,
      totalTokens,
      totalSteps,
      topKeywords,
    };
  });

  const filteredSessions = computed(() =>
    filterIndexedTrajectories(
      dataset().indexed,
      debouncedQuery(),
      activeKeyword(),
    ),
  );

  const listSource = computed<ReadonlyListSource<AgentSession>>(() =>
    toListSource(filteredSessions()),
  );

  const showingDetail = () => props.detailOpen() && activeAgent() !== null;
  const currentSession = () => activeAgent();
  const isFiltered = () =>
    Boolean(debouncedQuery().trim()) || Boolean(activeKeyword());

  const headerRightText = () => {
    const { totalCount, totalTokens } = dataset();
    return totalTokens > 0
      ? L(
          `${totalCount} 条 · 累计 ${formatTokenCount(totalTokens)} tok`,
          `${totalCount} items · ${formatTokenCount(totalTokens)} tok`,
        )
      : L(`${totalCount} 条`, `${totalCount} items`);
  };

  const footerSummaryText = () => {
    const { totalCount, totalSteps } = dataset();
    if (totalCount === 0) return L("暂无历史记录", "No history yet");
    if (isFiltered()) {
      return L(
        `显示 ${filteredSessions().length} / ${totalCount} 条`,
        `Showing ${filteredSessions().length} of ${totalCount}`,
      );
    }
    return L(`共 ${totalCount} 条 · ${totalSteps} 步`, `${totalCount} items · ${totalSteps} steps`);
  };

  return (
    <View style={{ flex: 1, backgroundColor: "transparent" }}>
      <If when={showingDetail()}>
        <PageHeader
          title={L("任务详情", "Task Details")}
          onBack={props.onCloseDetail}
        />

        <Scroll style={{ flex: 1 }}>
          <TrajectoryDetailView onReplay={props.onReplay} />
        </Scroll>

        <View style={footerBarStyle()}>
          <UIButton
            label={L("返回轨迹列表", "All Trajectories")}
            variant="ghost"
            size="md"
            onPress={() => {
              playSfx("back");
              (props.onBackToList ?? props.onCloseDetail)();
            }}
          />
          <UIButton
            label={L("删除轨迹", "Delete")}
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
          title={L("任务轨迹", "Trajectories")}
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
              value={queryInput()}
              onChange={({ value }) => handleQueryChange(value)}
              placeholder={L(
                "输入关键词筛选（支持空格分隔多个词）…",
                "Filter by keywords (space-separated)…",
              )}
              style={{ ...inputBoxStyle(), flex: 1 }}
            />
            <If when={Boolean(queryInput().trim())}>
              <UIButton
                label={L("清除", "Clear")}
                variant="ghost"
                size="md"
                onPress={() => {
                  playSfx("back");
                  clearQueryInput();
                }}
              />
            </If>
          </View>

          <If when={dataset().topKeywords.length > 0}>
            <Scroll
              horizontal
              scrollbar={false}
              style={{ height: 26 }}
              contentStyle={{
                flexDirection: "row",
                alignItems: "center",
                gap: 6,
              }}
            >
              <Each of={dataset().topKeywords} key={(kw) => kw.key}>
                {(kw) => (
                  <ChoiceChip
                    label={kw().label}
                    selected={() => activeKeyword() === kw().key}
                    onPress={() => toggleKeyword(kw().key)}
                  />
                )}
              </Each>
            </Scroll>
          </If>
        </View>

        <List
          ref={(node) => {
            listRef = node;
          }}
          each={listSource()}
          keyExtractor={(item) => item.id}
          estimatedItemSize={76}
          style={{ flex: 1 }}
          contentStyle={{
            paddingHorizontal: 14,
            paddingVertical: 12,
            gap: 6,
          }}
          empty={() => (
            <View>
              <If when={dataset().totalCount === 0}>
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
                    {L("暂无任务轨迹", "No trajectories yet")}
                  </Text>
                  <Text
                    style={{
                      ...TEXT_BASE,
                      fontSize: 11,
                      color: theme().textMuted,
                      textAlign: "center",
                    }}
                  >
                    {L(
                      "执行桌面操作或深度任务后，可复用的流程与行动记录会保存在这里",
                      "Replayable workflows and action records will appear here after tasks run.",
                    )}
                  </Text>
                </View>
              </If>

              <If when={dataset().totalCount > 0}>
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
                    {L("没有匹配的任务轨迹", "No matching trajectories")}
                  </Text>
                  <UIButton
                    label={L("重置筛选", "Reset Filters")}
                    variant="secondary"
                    size="sm"
                    onPress={resetFilters}
                  />
                </View>
              </If>
            </View>
          )}
        >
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
        </List>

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

          <If when={dataset().totalCount > 0 && !confirmClearAll()}>
            <UIButton
              label={L("清空全部", "Clear All")}
              icon={trashIcon}
              variant="ghost"
              size="md"
              disabled={() => agentStatus() === "running"}
              onPress={armClearConfirm}
            />
          </If>

          <If when={dataset().totalCount > 0 && confirmClearAll()}>
            <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <UIButton
                label={L("取消", "Cancel")}
                variant="ghost"
                size="sm"
                onPress={() => {
                  playSfx("back");
                  cancelClearConfirm();
                }}
              />
              <UIButton
                label={L("确认清空", "Confirm Clear")}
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
