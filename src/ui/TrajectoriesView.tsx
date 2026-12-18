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
import clockIcon from "../../assets/icons/clock.svg";
import trashIcon from "../../assets/icons/trash.svg";
import { agentStatus, removeAgent, removeAllAgents } from "../agent/runner";
import {
  activeAgent,
  agents,
  formatRelativeTime,
  formatTokenCount,
  type AgentSession,
} from "../agent/sessions";
import { playSfx } from "../agent/sfx";
import {
  ChoiceChip,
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

export type TrajectoryFilter = "all" | "desktop" | "deep" | "realtime";

export interface TrajectoriesViewProps {
  detailOpen: () => boolean;
  onOpenDetail: (id: string) => void;
  onCloseDetail: () => void;
  onReplay: (id: string) => void;
  onBack: () => void;
}

export interface TrajectoryKeywordChip {
  key: string;
  label: string;
  count: number;
}

interface IndexedTrajectory {
  session: AgentSession;
  category: Exclude<TrajectoryFilter, "all">;
  searchBlob: string;
  keywords: string[];
  keywordSet: Set<string>;
}

const DEBOUNCE_THRESHOLD = 200;
const SEARCH_DEBOUNCE_MS = 120;
const MAX_TOP_KEYWORDS = 8;

/**
 * WeakMap cache keyed by immutable AgentSession references:
 * - Unchanged sessions are indexed once in O(1) across reloads/updates.
 * - Precomputed lowercase searchBlob + keywordSet makes 10,000+ filtering take ~1-2ms.
 */
const sessionIndexCache = new WeakMap<AgentSession, IndexedTrajectory>();

function extractUrlHost(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const host = new URL(trimmed).hostname.replace(/^www\./i, "");
    return host.length >= 3 && host.length <= 24 ? host : "";
  } catch {
    return "";
  }
}

function getIndexedTrajectory(session: AgentSession): IndexedTrajectory {
  const cached = sessionIndexCache.get(session);
  if (cached) return cached;

  const category: Exclude<TrajectoryFilter, "all"> =
    session.mode === "realtime" ? "realtime" : session.stepCount > 0 ? "desktop" : "deep";

  const parts: string[] = [session.title, session.prompt, session.lastOutcome];
  if (session.tokenUsage?.model) {
    parts.push(session.tokenUsage.model);
  }
  if (session.autoSkillSlug) {
    parts.push(session.autoSkillSlug);
  }

  const keywordSet = new Set<string>();
  const keywords: string[] = [];
  const addKeyword = (raw: string) => {
    const label = raw.trim();
    if (label.length < 2 || label.length > 24) return;
    const key = label.toLowerCase();
    if (keywordSet.has(key)) return;
    keywordSet.add(key);
    keywords.push(label);
  };

  const steps = session.recordedSteps;
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]!;
    if (step.label) parts.push(step.label);
    if (step.app) {
      parts.push(step.app);
      addKeyword(step.app);
    }
    if (step.tool === "open_url") {
      const host = extractUrlHost(step.args?.url);
      if (host) {
        parts.push(host);
        addKeyword(host);
      }
    }
  }

  if (session.autoSkillSlug) {
    addKeyword(session.autoSkillSlug);
  }

  const indexed: IndexedTrajectory = {
    session,
    category,
    searchBlob: parts.join("\n").toLowerCase(),
    keywords,
    keywordSet,
  };
  sessionIndexCache.set(session, indexed);
  return indexed;
}

export function extractTopTrajectoryKeywords(
  list: readonly AgentSession[],
  limit = MAX_TOP_KEYWORDS,
): TrajectoryKeywordChip[] {
  const counts = new Map<string, TrajectoryKeywordChip>();
  for (let i = 0; i < list.length; i += 1) {
    const indexed = getIndexedTrajectory(list[i]!);
    const kws = indexed.keywords;
    for (let j = 0; j < kws.length; j += 1) {
      const label = kws[j]!;
      const key = label.toLowerCase();
      const existing = counts.get(key);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(key, { key, label, count: 1 });
      }
    }
  }
  if (counts.size === 0) return [];
  return Array.from(counts.values())
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    .slice(0, limit);
}

function parseQueryTokens(query: string): string[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [];
  return trimmed.split(/\s+/).filter(Boolean);
}

function filterIndexedTrajectories(
  indexedList: readonly IndexedTrajectory[],
  filter: TrajectoryFilter,
  query: string,
  activeKeyword = "",
): AgentSession[] {
  const tokens = parseQueryTokens(query);
  const kw = activeKeyword.trim().toLowerCase();

  if (filter === "all" && tokens.length === 0 && !kw) {
    const all = new Array<AgentSession>(indexedList.length);
    for (let i = 0; i < indexedList.length; i += 1) {
      all[i] = indexedList[i]!.session;
    }
    return all;
  }

  const out: AgentSession[] = [];
  for (let i = 0; i < indexedList.length; i += 1) {
    const item = indexedList[i]!;
    if (filter !== "all" && item.category !== filter) continue;
    if (kw && !item.keywordSet.has(kw) && !item.searchBlob.includes(kw)) continue;
    let matched = true;
    for (let t = 0; t < tokens.length; t += 1) {
      if (!item.searchBlob.includes(tokens[t]!)) {
        matched = false;
        break;
      }
    }
    if (matched) {
      out.push(item.session);
    }
  }
  return out;
}

export function filterTrajectorySessions(
  list: readonly AgentSession[],
  filter: TrajectoryFilter,
  query: string,
  activeKeyword = "",
): AgentSession[] {
  const indexed = new Array<IndexedTrajectory>(list.length);
  for (let i = 0; i < list.length; i += 1) {
    indexed[i] = getIndexedTrajectory(list[i]!);
  }
  return filterIndexedTrajectories(indexed, filter, query, activeKeyword);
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
  const filter = signal<TrajectoryFilter>("all");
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
    filter.set("all");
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
      totalTokens += s.tokenUsage?.totalTokens ?? 0;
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
      filter(),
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
    Boolean(debouncedQuery().trim()) || Boolean(activeKeyword()) || filter() !== "all";

  const headerRightText = () => {
    const { totalCount, totalTokens } = dataset();
    return totalTokens > 0
      ? `${totalCount} 条 · 累计 ${formatTokenCount(totalTokens)} tok`
      : `${totalCount} 条`;
  };

  const detailRightText = () => {
    const s = currentSession();
    if (!s) return "";
    return [sessionModeLabel(s), formatRelativeTime(s.updatedAt)].filter(Boolean).join(" · ");
  };

  const footerSummaryText = () => {
    const { totalCount, totalSteps } = dataset();
    if (totalCount === 0) return "暂无历史记录";
    if (isFiltered()) {
      return `显示 ${filteredSessions().length} / ${totalCount} 条`;
    }
    return `共 ${totalCount} 条 · ${totalSteps} 步`;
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
              value={queryInput()}
              onChange={({ value }) => handleQueryChange(value)}
              placeholder="输入关键词筛选（支持空格分隔多个词）…"
              style={{ ...inputBoxStyle(), flex: 1 }}
            />
            <If when={Boolean(queryInput().trim())}>
              <UIButton
                label="清除"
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

          <SegmentedControl<TrajectoryFilter>
            value={filter}
            onChange={(next) => {
              cancelClearConfirm();
              filter.set(next);
              scrollToTop();
            }}
            options={[
              { value: "all", label: "全部" },
              { value: "desktop", label: "桌面流程" },
              { value: "deep", label: "深度执行" },
              { value: "realtime", label: "实时协作" },
            ]}
          />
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
                    执行桌面操作或深度任务后，可复用的流程与行动记录会保存在这里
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
              label="清空全部"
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
