import { setColorScheme } from "nsh";
import { expect, open, test } from "nsh/test";
import {
  buildEffectiveSystemPrompt,
  buildLocalFallbackSummary,
  findSafeSplitIndex,
  formatTaskPlanMarkdown,
  isContextOverflowError,
  pruneEphemeralPayloads,
  sanitizeMessageHistory,
} from "./src/agent/context";
import {
  assessToolRisk,
  buildLiveRealtimeSystemPrompt,
  buildWorkingMemoryEchoSection,
  decideTaskRouting,
  extractSpokenSummary,
  getReplayableCachedSteps,
  isForbiddenGuiShellCommand,
  isSubstantiveActionTool,
  openAgent,
  parseSoftResetIntent,
  resetFlowStateForTests,
  resolveReplaySpokenOutcome,
  resolveTargetCoords,
  selectHomeReusableWorkflows,
  shouldPersistTaskAsAction,
  shouldReturnHomeOnWake,
  startTask,
  upsertWorkingMemoryEcho,
  type WorkingMemoryEcho,
} from "./src/agent/runner";
import {
  activeAgent,
  agents,
  appendSessionPrompt,
  buildReplayPrompt,
  closeActiveAgent,
  createAgent,
  createEphemeralAgent,
  deleteAgent,
  ephemeralSession,
  formatDurationMs,
  formatTokenCount,
  getTotalHistoryTokens,
  isSessionPersisted,
  promoteEphemeralAgent,
  recordSessionTokenUsage,
  resetSessionTokenUsage,
  setSessionDuration,
  TRAJECTORY_TOOLS,
  type AgentSession,
} from "./src/agent/sessions";
import {
  isLiveActionCancelIntent,
  RealtimeActionCoordinator,
} from "./src/agent/realtime-coordinator";
import { getToolsForMode } from "./src/agent/tools";
import {
  annotateOnBoard,
  boardAnnotations,
  boardItems,
  boardOpen,
  boardSpotlightId,
  buildBoardContextSummary,
  clampBoardSize,
  computeIdealBoardSize,
  controlBoard,
  inferBoardItemKindFromPath,
  presentOnBoard,
  resetBoardStateForTests,
  resolveEffectiveBoardLayout,
  setBoardNativeIoEnabledForTests,
} from "./src/agent/board";
import { buildBoardWebViewHtml } from "./src/ui/boardHtml";
import { buildMcpExposedToolName, MCP_SERVER_PRESETS } from "./src/agent/mcp";
import {
  buildCompanionGreeting,
  buildMemoryPromptSection,
  clearAllMemories,
  forgetMemory,
  isProtectedMemory,
  memories,
  saveMemory,
  saveSoulContent,
  searchMemories,
  setMemoryDiskIoEnabledForTests,
  toggleMemoryPin,
  tokenizeForMemory,
  updateMemoryProfile,
} from "./src/agent/memory";
import {
  archiveExpiredRawClips,
  buildKnowledgePromptSection,
  clearKnowledgeCacheForTests,
  isProtectedKnowledgeNote,
  readKnowledgeNote,
  saveKnowledgeNote,
  saveRawKnowledgeClip,
  searchKnowledge,
  setKnowledgeDiskIoEnabledForTests,
} from "./src/agent/knowledge";
import {
  ambientCard,
  buildContextualSuggestions,
  canEmitAmbientKind,
  dismissAmbientCard,
  resetProactiveStateForTests,
} from "./src/agent/proactive";
import {
  distillMemoryClusterAtomically,
  resetEvolutionStateForTests,
  rollbackEvolutionEntry,
  selectDistillationCandidateCluster,
  setEvolutionDiskIoEnabledForTests,
} from "./src/agent/evolution";
import {
  buildSkillsPromptSection,
  discoveredSkills,
  isProtectedSkill,
  recordSkillUsage,
} from "./src/agent/skills";
import {
  decodeEntities,
  parseBingRssXml,
  parseDuckDuckGoLiteHtml,
  parseExaMcpSearchText,
  stripHtmlToText,
  WEB_SEARCH_PRESETS,
} from "./src/agent/web";
import { parseVoiceToneTag } from "./src/agent/voice";
import {
  buildThinkingPatch,
  detectImageMimeType,
  extractAnthropicTokenUsage,
  extractGeminiTokenUsage,
  extractOpenAITokenUsage,
  formatAnthropicMessages,
  formatFriendlyError,
  formatGeminiContents,
  formatGeminiFunctionDeclarations,
  formatOpenAIMessages,
  sanitizeGeminiSchema,
  type ChatMessage,
} from "./src/llm/client";
import {
  DEFAULT_BACKGROUND_MODEL_ID,
  DEFAULT_CONTROL_MODEL_ID,
  DEFAULT_LIVE_TOGGLE_HOTKEY,
  DEFAULT_PTT_HOTKEY,
  DEFAULT_REALTIME_MODEL_ID,
  DEFAULT_SLOT_THINKING_LEVELS,
  PROVIDERS,
  evaluateModelForRole,
  evaluateProviderForRole,
  formatHotkeySymbol,
  getBackgroundProvider,
  getControlProvider,
  getEffectiveControlProviderForRealtime,
  getRealtimeProvider,
  loadSettings,
  saveSettings,
  setModelSlot,
  setModelSlotThinkingLevel,
  settings,
  updateActiveCredentials,
} from "./src/llm/providers";
import {
  buildGeminiInteractionFunctionResultPayload,
  buildOpenAiDelegationInstruction,
  buildRealtimeSessionSetupPayload,
  extractInteractionFunctionCall,
  isFullDuplexRealtimeModel,
  isGeminiInteractionsLiveModel,
  isOpenAiLiveModel,
  isQwenFullDuplexModel,
  mapGeminiDuplexThinkingLevel,
  parsePointTag,
  resolveQwenRealtimeVoice,
  resolveRealtimeFrameIntervalMs,
  resolveRealtimeUrl,
  shouldRefreshStaticVideoFrame,
} from "./src/llm/realtime";
import { resolveMainHeaderStatus, type HeaderStatusInput } from "./src/ui/MainView";
import {
  extractTopTrajectoryKeywords,
  filterTrajectorySessions,
} from "./src/ui/TrajectoriesView";
import { DARK_THEME, LIGHT_THEME, theme } from "./src/ui/theme";

test("renders unified voice-first Halo HUD with minimalist dual shortcut hints", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("Halo");
  expect(
    app.texts().some(
      (t) =>
        t.startsWith("早安") ||
        t.startsWith("午安") ||
        t.startsWith("下午好") ||
        t.startsWith("晚上好") ||
        t.startsWith("夜深了"),
    ),
  ).toBe(false);
  expect(app.texts()).toContain("按住说话");
  expect(app.texts()).toContain("右 ⌥");
  expect(app.texts()).toContain("实时对话");
  expect(app.texts()).toContain("⌥ Space");
  expect(app.texts()).toContain("快捷指令");
  expect(app.texts()).not.toContain("右侧 Option");
  expect(app.texts()).not.toContain("Option + Space");
  expect(app.texts()).not.toContain("说话");
  expect(app.texts()).not.toContain("发送");
  expect(app.texts()).not.toContain("操控");
  expect(app.texts()).not.toContain("实时");
  expect(app.texts()).not.toContain("智能防误打断");
  expect(app.texts()).not.toContain("播报免打断");
  expect(app.texts()).not.toContain("引导");
  expect(app.texts()).not.toContain("系统权限");
  expect(app.texts()).not.toContain("macOS 权限中心");
});

test("opens Agent settings and App settings as separate views and switches providers", async () => {
  const app = await open("./App.tsx");
  expect(app.texts()).toContain("Agent");
  expect(app.texts()).toContain("软件设置");

  // 1. Agent Settings (model / memory / capabilities)
  await app.press("Agent");
  expect(app.texts()).toContain("Agent 设置");
  expect(app.texts()).toContain("模式模型");
  expect(app.texts()).toContain("实时对话");
  expect(app.texts()).toContain("桌面操控");
  expect(app.texts()).toContain("后台记忆");
  expect(app.texts()).toContain("思考等级");
  expect(app.texts()).not.toContain("操控思考");
  expect(app.texts()).toContain("最低");
  expect(app.texts()).toContain("厂家凭证");
  expect(app.texts()).toContain("OpenAI · gpt-live-1.1");
  expect(app.texts()).toContain("OpenAI · gpt-6.1-terra");
  expect(app.texts()).toContain("OpenAI · gpt-6-luna");
  expect(app.texts()).not.toContain("支持实时对话");
  expect(app.texts()).not.toContain("屏幕识图");
  expect(app.texts()).not.toContain("通话时协同操作");
  expect(app.texts()).not.toContain("语音快捷键");
  expect(app.texts()).not.toContain("操作速度");
  expect(app.texts()).not.toContain("操作音效");
  expect(app.texts()).not.toContain("最大步数");
  expect(app.texts()).not.toContain("快捷指令");
  expect(app.texts()).toContain("海外");
  expect(app.texts()).toContain("国内与自定义");
  expect(app.texts()).toContain("OpenAI");
  expect(app.texts()).toContain("Claude");
  expect(app.texts()).toContain("Gemini");
  expect(app.texts()).toContain("千问");
  expect(app.texts()).toContain("DeepSeek");
  expect(app.texts()).toContain("智谱 GLM");
  expect(app.texts()).toContain("Kimi");
  expect(app.texts()).toContain("豆包");
  expect(app.texts()).toContain("MiniMax");

  // Expand Realtime slot two-pane picker: unsupported providers & non-full-duplex models are disabled
  await app.press("实时对话");
  expect(app.texts()).toContain("刷新模型");
  expect(app.texts()).toContain("不支持");
  expect(app.texts()).toContain("非全双工");
  await app.press("Claude");
  expect(settings().modelSlots.realtime.providerId).toBe("openai");
  let terraThrew = false;
  try {
    await app.press("gpt-6.1-terra");
  } catch {
    terraThrew = true;
  }
  expect(terraThrew).toBe(true);
  expect(settings().modelSlots.realtime.model).toBe("gpt-live-1.1");
  await app.press("实时对话");

  await app.press("Claude");
  expect(app.texts()).toContain("Anthropic (Claude)");

  await app.press("Gemini");
  expect(app.texts()).toContain("Google Gemini");
  expect(settings().providers.gemini?.realtimeModel).toBe("gemini-live-duplex-1");
  expect(isGeminiInteractionsLiveModel("gemini-live-duplex-1")).toBe(true);
  expect(isGeminiInteractionsLiveModel("gemini-2.5-flash-native-audio-preview")).toBe(false);

  await app.press("千问");
  expect(app.texts()).toContain("通义千问 (Qwen)");

  await app.press("DeepSeek");
  expect(app.texts()).not.toContain("deepseek-flash");

  await app.press("OpenAI");

  await app.press("记忆");
  expect(app.texts()).toContain("记忆与偏好");
  expect(app.texts()).toContain("记住我的偏好");
  expect(app.texts()).not.toContain("交流风格");
  expect(app.texts()).not.toContain("对话后自动整理记忆");
  expect(app.texts()).not.toContain("海外");

  await app.press("能力");
  expect(app.texts()).toContain("联网搜索");
  expect(app.texts()).toContain("技能");
  expect(app.texts()).toContain("扩展工具");
  expect(app.texts()).not.toContain("SKILL.md");

  // 2. Quick-switch to separate App Settings (controls / audio / system)
  await app.press("软件设置");
  expect(app.texts()).toContain("软件设置");
  expect(app.texts()).toContain("行为");
  expect(app.texts()).toContain("移动鼠标自动暂停");
  expect(app.texts()).not.toContain("操作速度");
  expect(app.texts()).not.toContain("极速");
  expect(app.texts()).not.toContain("流畅");
  expect(app.texts()).not.toContain("演示");
  expect(app.texts()).not.toContain("跟随当前输入法打字");
  expect(app.texts()).not.toContain("独立模拟光标");
  expect(app.texts()).not.toContain("更新后会自动保留全部系统权限");
  expect(app.texts()).toContain("语音快捷键");
  expect(app.texts()).toContain("实时对话");
  expect(app.texts()).toContain("⌥ Space");
  expect(app.texts()).toContain("按住说话");
  expect(app.texts()).toContain("右 ⌥");
  expect(app.texts()).toContain("自定义按键");
  expect(app.texts()).not.toContain("已就绪");
  expect(app.texts()).not.toContain("模型与服务");
  expect(app.texts()).not.toContain("海外");
  expect(app.texts()).not.toContain("无感画面流 (1 FPS)");
  expect(app.texts()).not.toContain("严格零像素 UI 树");
  expect(app.texts()).not.toContain("最大步数");
  expect(app.texts()).not.toContain("快捷指令");

  await app.press("语音");
  expect(app.texts()).toContain("声音与音色");
  expect(app.texts()).toContain("实时音色");
  expect(app.texts()).toContain("Coral");
  expect(app.texts()).toContain("操作音效");
  expect(app.texts()).not.toContain("声纹锁定");
  expect(app.texts()).not.toContain("录入声纹");
  expect(app.texts()).not.toContain("自动朗读结果");
  expect(app.texts()).not.toContain("离线语音包");
  expect(app.texts()).not.toContain("语音听写");
  expect(app.texts()).not.toContain("语音朗读");
  expect(app.texts()).not.toContain("Qwen3-ASR 0.6B");
  expect(app.texts()).not.toContain("Qwen3-TTS 1.7B CustomVoice 8-bit");

  await app.press("系统");
  expect(app.texts()).toContain("版本更新");
  expect(app.texts()).toContain("系统权限");
  expect(app.texts()).toContain("管理权限");
  expect(app.texts()).toContain("快捷键");
});

test("opens permissions view exclusively and shows core permissions", async () => {
  const app = await open("./App.tsx");
  const permLabel = app.texts().find((t) => /^权限 \d+\/\d+$/.test(t));
  expect(permLabel).toBeDefined();
  await app.press(permLabel!);
  await app.waitFor("辅助功能", { timeout: 5000 });
  expect(app.texts()).toContain("系统权限");
  expect(app.texts()).not.toContain("快捷指令");
  expect(app.texts()).toContain("一键授权");
  expect(app.texts()).toContain("在访达中显示");
  expect(app.texts()).toContain("复制路径");
  expect(app.texts()).toContain("辅助功能");
  expect(app.texts()).toContain("屏幕录制");
  expect(app.texts()).toContain("麦克风");
  expect(app.texts()).toContain("自动化");
  expect(app.texts()).not.toContain("完全磁盘访问");
  expect(app.texts()).not.toContain("输入监控");
  expect(app.texts()).not.toContain("扩展权限");
});

test("opens an ephemeral execution card on quick prompt and returns cleanly to Home without polluting history", async () => {
  const app = await open("./App.tsx");
  await app.press("查看当前系统资源占用与最耗电应用");
  await app.waitFor("返回", { timeout: 3000 });
  expect(app.texts()).toContain("返回");
  expect(app.texts()).toContain("查看当前系统资源占用与最耗电应用");
  expect(app.texts()).toContain("执行结果");
  expect(app.texts()).toContain("重新执行");

  await app.press("返回");
  await app.waitFor("快捷指令", { timeout: 3000 });
  expect(app.texts()).toContain("快捷指令");
  // Unpromoted 0-step quick run must NOT pollute the Home "常用流程" section
  expect(app.texts()).not.toContain("常用流程");
});

test("rolling context compaction keeps tool pairs intact and detects overflow", () => {
  const msgs: ChatMessage[] = [
    { role: "user", text: "整理桌面文件", images: [{ base64: "AAA", mimeType: "image/jpeg" }] },
    {
      role: "assistant",
      text: "先看一下桌面",
      toolCalls: [{ id: "tc1", name: "run_shell", arguments: { command: "ls ~/Desktop" } }],
    },
    { role: "tool", toolCallId: "tc1", toolName: "run_shell", content: "a".repeat(3000) },
    { role: "user", text: "继续", images: [{ base64: "BBB", mimeType: "image/jpeg" }] },
    {
      role: "assistant",
      text: "截屏确认",
      toolCalls: [{ id: "tc2", name: "capture_screen", arguments: {} }],
    },
    {
      role: "tool",
      toolCallId: "tc2",
      toolName: "capture_screen",
      content: "{}",
      images: [{ base64: "CCC", mimeType: "image/jpeg" }],
    },
    { role: "user", text: "最新一步", images: [{ base64: "DDD", mimeType: "image/jpeg" }] },
  ];

  // Prune keeps latest 2 screenshots raw and drops older ones
  const pruned = pruneEphemeralPayloads(msgs);
  const imgCount = pruned.filter(
    (m) => (m.role === "user" || m.role === "tool") && m.images && m.images.length > 0,
  ).length;
  expect(imgCount).toBe(2);

  // Split never starts on a tool message
  const split = findSafeSplitIndex(msgs, 3);
  expect(split).toBeGreaterThan(0);
  expect(msgs[split].role).not.toBe("tool");

  // Fallback summary + system prompt preserves earlier user intent
  const summary = buildLocalFallbackSummary("", msgs.slice(0, split));
  expect(summary).toContain("整理桌面文件");
  const sys = buildEffectiveSystemPrompt("Base", summary);
  expect(sys).toContain("Rolling Conversation Memory");

  // Overflow error matcher covers major providers
  expect(isContextOverflowError(new Error("This model's maximum context length is 128000 tokens"))).toBe(true);
  expect(isContextOverflowError(new Error("prompt is too long: 205000 tokens > 200000"))).toBe(true);
  expect(isContextOverflowError(new Error("Network timeout"))).toBe(false);
});

test("control mode includes pure mouse/keyboard + circle tools, excludes GUI scripting", () => {
  const controlTools = getToolsForMode("control", true);
  expect(controlTools.some((t) => t.name === "web_search")).toBe(true);
  expect(controlTools.some((t) => t.name === "web_fetch")).toBe(true);
  const annotateTool = controlTools.find((t) => t.name === "annotate_screen");
  expect(Boolean(annotateTool)).toBe(true);
  expect(Object.keys((annotateTool?.parameters.properties ?? {}) as Record<string, unknown>)).toContain(
    "spoken_text",
  );
  expect(controlTools.some((t) => t.name === "mouse_move")).toBe(true);
  expect(controlTools.some((t) => t.name === "mouse_click")).toBe(true);
  expect(controlTools.some((t) => t.name === "mouse_drag")).toBe(true);
  expect(controlTools.some((t) => t.name === "run_applescript")).toBe(false);

  const rtTools = getToolsForMode("realtime", true);
  expect(rtTools.some((t) => t.name === "web_search")).toBe(true);
  expect(rtTools.some((t) => t.name === "web_fetch")).toBe(true);
  expect(rtTools.some((t) => t.name === "capture_screen")).toBe(true);
  expect(rtTools.some((t) => t.name === "annotate_screen")).toBe(true);
  expect(rtTools.some((t) => t.name === "mouse_move")).toBe(true);
  expect(rtTools.some((t) => t.name === "mouse_click")).toBe(true);
  expect(rtTools.some((t) => t.name === "get_ui_tree")).toBe(true);
  expect(rtTools.some((t) => t.name === "run_applescript")).toBe(false);

  // Research & observation tools are never recorded as replayable desktop trajectory steps
  expect(TRAJECTORY_TOOLS.has("web_search")).toBe(false);
  expect(TRAJECTORY_TOOLS.has("web_fetch")).toBe(false);
  expect(TRAJECTORY_TOOLS.has("capture_screen")).toBe(false);
  expect(TRAJECTORY_TOOLS.has("get_ui_tree")).toBe(false);
  expect(TRAJECTORY_TOOLS.has("run_shell")).toBe(false);

  const parsedRss = parseBingRssXml(
    `<rss><channel><item><title>Halo &amp; Docs</title><link>https://example.com</link><description>Fast &lt;b&gt;macOS&lt;/b&gt; assistant</description></item></channel></rss>`,
    5,
  );
  expect(parsedRss.length).toBe(1);
  expect(parsedRss[0].title).toBe("Halo & Docs");
  expect(parsedRss[0].snippet).toBe("Fast macOS assistant");

  const parsedHtml = stripHtmlToText(
    `<html><head><title>Test Page</title><style>body{}</style></head><body><h1>Hello</h1><script>alert(1)</script><p>World &amp; Halo</p></body></html>`,
  );
  expect(parsedHtml.title).toBe("Test Page");
  expect(parsedHtml.text).toContain("Hello");
  expect(parsedHtml.text).toContain("World & Halo");
  expect(parsedHtml.text).not.toContain("alert");

  expect(isForbiddenGuiShellCommand('osascript -e \'tell application "System Events" to click\'')).toBe(true);
  expect(isForbiddenGuiShellCommand("cliclick m:100,200 c:100,200")).toBe(true);
  expect(isForbiddenGuiShellCommand("ps aux | head -n 5")).toBe(false);

  const mockSession: AgentSession = {
    id: "agent_tax_1",
    title: "电子税务局季度申报",
    prompt: "帮我完成电子税务局季度申报",
    mode: "control",
    createdAt: Date.now(),
    updatedAt: Date.now(),
    stepCount: 2,
    recordedSteps: [
      {
        id: "s1",
        kind: "open",
        label: "打开链接 https://etax.example.gov.cn",
        tool: "open_url",
        args: { url: "https://etax.example.gov.cn" },
        timestamp: Date.now(),
      },
      {
        id: "s2",
        kind: "click",
        label: "点击 提交申报",
        tool: "mouse_click",
        args: { label: "点击 提交申报" },
        logicalX: 920,
        logicalY: 640,
        timestamp: Date.now(),
      },
    ],
    lastOutcome: "已提交申报",
  };

  const playbook = buildReplayPrompt(mockSession);
  expect(playbook).toContain("电子税务局季度申报");
  expect(playbook).toContain("点击 提交申报");
  // Pure semantic SOP replay never hardcodes brittle pixel coordinates
  expect(playbook).not.toContain("920, 640");
  expect(playbook).toContain("不要依赖历史鼠标坐标");
});

test("adapts frosted window theme reactively between Light and Dark appearance", () => {
  setColorScheme("light");
  expect(theme().bgWindow).toBe(LIGHT_THEME.bgWindow);
  expect(theme().textPrimary).toBe(LIGHT_THEME.textPrimary);
  expect(theme().borderWindow).toBe(LIGHT_THEME.borderWindow);

  setColorScheme("dark");
  expect(theme().bgWindow).toBe(DARK_THEME.bgWindow);
  expect(theme().textPrimary).toBe(DARK_THEME.textPrimary);
  expect(theme().borderWindow).toBe(DARK_THEME.borderWindow);

  setColorScheme("system");
});

test("parses inline [POINT:x,y:label:screenN] tags, detects image MIME, and defaults PTT to Right Option", () => {
  const p1 = parsePointTag("点击右上角的发送按钮即可。 [POINT:1120,48:发送按钮]");
  expect(p1.spokenText).toBe("点击右上角的发送按钮即可。");
  expect(p1.x).toBe(1120);
  expect(p1.y).toBe(48);
  expect(p1.label).toBe("发送按钮");
  expect(p1.screenNumber).toBeNull();

  const p2 = parsePointTag("在副屏终端里执行命令 [POINT:420,310:终端窗口:screen2]");
  expect(p2.spokenText).toBe("在副屏终端里执行命令");
  expect(p2.x).toBe(420);
  expect(p2.y).toBe(310);
  expect(p2.label).toBe("终端窗口");
  expect(p2.screenNumber).toBe(2);

  const pNone = parsePointTag("这是一个概念性问题。 [POINT:none]");
  expect(pNone.spokenText).toBe("这是一个概念性问题。");
  expect(pNone.x).toBeNull();
  expect(pNone.y).toBeNull();

  // Handles trailing punctuation after [POINT:...] and strips incomplete streaming tag cleanly
  const pPunct = parsePointTag("微信就在底部程序坞 [POINT:748,982:微信]。");
  expect(pPunct.x).toBe(748);
  expect(pPunct.y).toBe(982);
  expect(pPunct.label).toBe("微信");
  expect(pPunct.spokenText).toBe("微信就在底部程序坞 。");

  const pPartial = parsePointTag("微信就在底部程序坞 [POINT:748,");
  expect(pPartial.x).toBeNull();
  expect(pPartial.spokenText).toBe("微信就在底部程序坞");

  expect(detectImageMimeType("iVBORw0KGgoAAAANSUhEUg==")).toBe("image/png");
  expect(detectImageMimeType("/9j/4AAQSkZJRgABAQ==")).toBe("image/jpeg");

  expect(DEFAULT_PTT_HOTKEY.mode).toBe("single_modifier");
  expect(DEFAULT_PTT_HOTKEY.keyCode).toBe(61);
  expect(DEFAULT_PTT_HOTKEY.label).toBe("右 ⌥");
  expect(settings().pttHotkey.keyCode).toBe(61);
  expect(formatHotkeySymbol("右侧 Option")).toBe("右 ⌥");
  expect(formatHotkeySymbol("Option + Space")).toBe("⌥ Space");
  expect(formatHotkeySymbol("Ctrl + Shift + Space")).toBe("⌃ ⇧ Space");
  expect(formatHotkeySymbol("右侧 Command")).toBe("右 ⌘");
  expect(formatHotkeySymbol("Ctrl+Space")).toBe("⌃ Space");
  expect(formatHotkeySymbol("Esc")).toBe("⎋");
  expect(formatHotkeySymbol("CMD + SHIFT + 3")).toBe("⌘ ⇧ 3");
});

test("parses voice tone tags and supports cache-first trajectory replay", () => {
  const parsed = parseVoiceToneTag("搞定，已经帮你打开了。[TONE:轻松带点笑意]");
  expect(parsed.cleanText).toBe("搞定，已经帮你打开了。");
  expect(parsed.toneInstruct).toBe("轻松带点笑意");

  const cached = getReplayableCachedSteps([
    {
      id: "o1",
      kind: "open",
      label: "打开应用 Safari",
      tool: "open_app",
      args: { name: "Safari" },
      timestamp: 2,
    },
    {
      id: "c1",
      kind: "click",
      label: "点击提交",
      tool: "mouse_click",
      args: { button: "left", clicks: 1 },
      logicalX: 600,
      logicalY: 400,
      timestamp: 3,
    },
    {
      id: "a1",
      kind: "annotate",
      label: '画圈引导 "微信"',
      tool: "annotate_screen",
      args: { label: "微信" },
      logicalX: 716,
      logicalY: 390,
      timestamp: 4,
    },
  ]);
  expect(cached.length).toBe(3);
  expect(cached.map((s) => s.tool)).toEqual(["open_app", "mouse_click", "annotate_screen"]);

  expect(
    resolveReplaySpokenOutcome(
      {
        title: "帮我看一下我微信在哪。",
        prompt: "帮我看一下我微信在哪。",
        lastOutcome: "微信就在屏幕底部的程序坞里，已经给你圈出来了。",
      },
      2,
    ),
  ).toBe("微信就在屏幕底部的程序坞里，已经给你圈出来了。");

  expect(
    resolveReplaySpokenOutcome(
      {
        title: "你打开我的微信吧。",
        prompt: "你打开我的微信吧。",
        lastOutcome: "",
      },
      1,
    ),
  ).toContain("你打开我的微信吧");

  // Single-session long trajectory prompt chaining (deduplicates & replaces placeholder)
  expect(appendSessionPrompt("实时语音任务", "打开微信")).toBe("打开微信");
  expect(appendSessionPrompt("打开微信", "搜索 OpenAI")).toBe("打开微信 → 搜索 OpenAI");
  expect(appendSessionPrompt("打开微信 → 搜索 OpenAI", "搜索 OpenAI")).toBe("打开微信 → 搜索 OpenAI");
});

test("serializes multi-tool batches safely across OpenAI, Anthropic, and Gemini protocols", () => {
  const multiToolMsgs: ChatMessage[] = [
    { role: "user", text: "帮我检查屏幕并读取 UI 树" },
    {
      role: "assistant",
      text: "先同步截屏和读界面",
      toolCalls: [
        { id: "tc_1", name: "capture_screen", arguments: {} },
        { id: "tc_2", name: "get_ui_tree", arguments: { max_nodes: 80 } },
      ],
    },
    {
      role: "tool",
      toolCallId: "tc_1",
      toolName: "capture_screen",
      content: '{"ok":true}',
      images: [
        {
          base64: "iVBORw0KGgoAAAANSUhEUg==",
          mimeType: "image/jpeg",
          label: "screen 2 of 2 — secondary screen",
        },
      ],
    },
    {
      role: "tool",
      toolCallId: "tc_2",
      toolName: "get_ui_tree",
      content: '{"nodes":[]}',
    },
  ];

  // OpenAI: both `tool` messages MUST stay contiguous before any screenshot `user` message
  const oai = formatOpenAIMessages("SYS", multiToolMsgs);
  expect(oai.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool", "tool", "user"]);
  const trailingUserParts = oai[5].content as Array<Record<string, unknown>>;
  expect(String(trailingUserParts[0].text)).toContain("screen 2 of 2");
  expect(String((trailingUserParts[1].image_url as Record<string, unknown>).url)).toContain(
    "data:image/png;base64,",
  );

  // Anthropic: both `tool_result` blocks MUST be merged into ONE `user` turn
  const anth = formatAnthropicMessages(multiToolMsgs);
  expect(anth.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
  const anthBlocks = anth[2].content as Array<Record<string, unknown>>;
  expect(anthBlocks.length).toBe(2);
  expect(anthBlocks[0].type).toBe("tool_result");
  expect(anthBlocks[1].type).toBe("tool_result");

  // Gemini: both `functionResponse` parts MUST live in ONE `user` turn followed by `inlineData`
  const gem = formatGeminiContents(multiToolMsgs);
  expect(gem.map((m) => m.role)).toEqual(["user", "model", "user"]);
  const gemParts = gem[2].parts as Array<Record<string, unknown>>;
  expect(Boolean(gemParts[0].functionResponse)).toBe(true);
  expect(Boolean(gemParts[1].functionResponse)).toBe(true);
  expect(Boolean(gemParts[2].inlineData)).toBe(true);
});

test("heals interrupted tool_calls, supports dual/multi-screen coords, long-task planning, and safe HTML parsing", () => {
  // 1. Protocol healing after mid-batch pause / abort
  const broken: ChatMessage[] = [
    { role: "tool", toolCallId: "orphan", toolName: "wait", content: "{}" },
    { role: "user", text: "执行复杂长任务" },
    {
      role: "assistant",
      text: "准备点击两处",
      toolCalls: [
        { id: "c1", name: "mouse_click", arguments: { x: 100, y: 100 } },
        { id: "c2", name: "keyboard_type", arguments: { text: "hi" } },
      ],
    },
    { role: "tool", toolCallId: "c1", toolName: "mouse_click", content: '{"ok":true}' },
    // c2 missing (simulating human-takeover pause right after c1)
  ];
  const healed = sanitizeMessageHistory(broken);
  expect(healed.map((m) => m.role)).toEqual(["user", "assistant", "tool", "tool"]);
  expect((healed[3] as Extract<ChatMessage, { role: "tool" }>).toolCallId).toBe("c2");
  expect((healed[3] as Extract<ChatMessage, { role: "tool" }>).content).toContain("interrupted");

  // 2. Single-user long-task split never breaks tool pairs
  const longChain: ChatMessage[] = [{ role: "user", text: "一句话长任务：先查资料再写文档最后整理桌面" }];
  for (let i = 0; i < 14; i++) {
    longChain.push({
      role: "assistant",
      text: `步骤 ${i + 1}`,
      toolCalls: [{ id: `t_${i}`, name: "run_shell", arguments: { command: `echo ${i}` } }],
    });
    longChain.push({ role: "tool", toolCallId: `t_${i}`, toolName: "run_shell", content: `out_${i}` });
  }
  const splitIdx = findSafeSplitIndex(longChain, 8);
  expect(splitIdx).toBeGreaterThan(0);
  expect(longChain[splitIdx].role).toBe("assistant");
  expect(longChain[splitIdx - 1].role).toBe("tool");

  // 3. Plan & original goal are anchored into effective system prompt; update_plan is non-trajectory
  const planPrompt = buildEffectiveSystemPrompt("Base", "已有记忆", {
    originalGoal: "整理桌面并总结发票写进备忘录",
    plan: [
      { title: "整理桌面截图", status: "done" },
      { title: "识别发票金额", status: "in_progress" },
      { title: "写入备忘录", status: "pending" },
    ],
  });
  expect(planPrompt).toContain("Original User Request");
  expect(planPrompt).toContain("整理桌面并总结发票写进备忘录");
  expect(planPrompt).toContain("1. [x] 整理桌面截图");
  expect(planPrompt).toContain("2. [>] 识别发票金额");
  expect(formatTaskPlanMarkdown([{ title: "跳过项", status: "skipped" }])).toBe("1. [-] 跳过项");
  expect(getToolsForMode("control", true).some((t) => t.name === "update_plan")).toBe(true);
  expect(TRAJECTORY_TOOLS.has("update_plan")).toBe(false);

  // 4. Dual-coordinate + multi-monitor resolution
  const screens = [
    {
      screenIndex: 1,
      label: "screen 1",
      isCursorScreen: true,
      base64: "",
      mimeType: "image/jpeg",
      imageWidth: 1280,
      imageHeight: 800,
      logicalOriginX: 0,
      logicalOriginY: 0,
      logicalWidth: 1512,
      logicalHeight: 982,
    },
    {
      screenIndex: 2,
      label: "screen 2",
      isCursorScreen: false,
      base64: "",
      mimeType: "image/jpeg",
      imageWidth: 1280,
      imageHeight: 720,
      logicalOriginX: -1920,
      logicalOriginY: 0,
      logicalWidth: 1920,
      logicalHeight: 1080,
    },
  ];
  // Image pixels on screen 1 -> scaled to 1512x982
  const imgMain = resolveTargetCoords({ x: 640, y: 400, coordinateSpace: "image", screen: 1 }, screens, screens[0]);
  expect(imgMain.logicalX).toBe(756);
  expect(imgMain.logicalY).toBe(491);
  // Image pixels on secondary monitor (negative origin X) -> mapped to screen 2
  const imgSec = resolveTargetCoords({ x: 640, y: 360, coordinateSpace: "image", screen: 2 }, screens, screens[0]);
  expect(imgSec.logicalX).toBe(-960);
  expect(imgSec.logicalY).toBe(540);
  // Logical coordinates from get_ui_tree -> NEVER double-scaled and NEVER clamped on secondary monitor
  const logicalPt = resolveTargetCoords({ x: 1400, y: 900, coordinateSpace: "logical" }, screens, screens[0]);
  expect(logicalPt.logicalX).toBe(1400);
  expect(logicalPt.logicalY).toBe(900);
  const logicalNeg = resolveTargetCoords({ x: -500, y: 300, coordinateSpace: "logical" }, screens, screens[0]);
  expect(logicalNeg.logicalX).toBe(-500);
  expect(logicalNeg.logicalY).toBe(300);

  // Normalized 0..1000 coordinates (immune to Retina & Gemini Live video compression)
  const normMain = resolveTargetCoords(
    { x: 500, y: 500, w: 100, h: 100, coordinateSpace: "normalized", screen: 1 },
    screens,
    screens[0],
  );
  expect(normMain.logicalX).toBe(756);
  expect(normMain.logicalY).toBe(491);
  expect(normMain.logicalW).toBe(151);
  expect(normMain.logicalH).toBe(98);
  const normSec = resolveTargetCoords(
    { x: 500, y: 500, coordinateSpace: "normalized", screen: 2 },
    screens,
    screens[0],
  );
  expect(normSec.logicalX).toBe(-960);
  expect(normSec.logicalY).toBe(540);

  // Gemini functionDeclarations MUST omit `parameters` for empty-property tools (like clipboard_read)
  const geminiDecls = formatGeminiFunctionDeclarations(getToolsForMode("control", true));
  const clipDecl = geminiDecls.find((d) => d.name === "clipboard_read");
  expect(clipDecl).toBeDefined();
  expect("parameters" in clipDecl!).toBe(false);
  const clickDecl = geminiDecls.find((d) => d.name === "mouse_click");
  expect(Boolean(clickDecl?.parameters)).toBe(true);

  // 5. Spoken summary extraction keeps long markdown deliverables crisp for TTS
  const longReport =
    "## 整理完成\n桌面上 12 张截图已经归档到「最近截图」文件夹，共识别出 3 张发票合计 1280 元并写入备忘录。\n- 发票 1：480 元\n- 发票 2：500 元\n- 发票 3：300 元\n" +
    "补充细节说明。".repeat(25);
  const spoken = extractSpokenSummary(longReport);
  expect(spoken.length).toBeLessThanOrEqual(140);
  expect(spoken).not.toContain("##");
  expect(spoken).toContain("12 张截图");

  // 6. Malformed HTML entity never crashes & DuckDuckGo Lite parser unwraps uddg redirects
  expect(decodeEntities("safe &#99999999; &#xFFFFFFFF; &amp; ok")).toContain("& ok");
  const ddg = parseDuckDuckGoLiteHtml(
    `<a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fhalo.app%2Fdocs">Halo Docs</a><td class="result-snippet">Fast macOS assistant</td>`,
    5,
  );
  expect(ddg.length).toBe(1);
  expect(ddg[0].url).toBe("https://halo.app/docs");
  expect(ddg[0].snippet).toBe("Fast macOS assistant");

  // 7. Mouse movement does not auto-pause by default; hybrid realtime mode exposes delegate_desktop_task; dual voice hotkeys configured
  expect(settings().mouseTakeoverGuard).toBe(false);
  expect(settings().hybridRealtimeControl).toBe(true);
  expect(settings().pttEnabled).toBe(true);
  expect(settings().pttHotkey.label).toBe(DEFAULT_PTT_HOTKEY.label);
  expect(settings().liveToggleEnabled).toBe(true);
  expect(settings().liveToggleHotkey.label).toBe(DEFAULT_LIVE_TOGGLE_HOTKEY.label);
  const hybridTools = getToolsForMode("realtime", false, true);
  expect(hybridTools.some((t) => t.name === "delegate_desktop_task")).toBe(true);
  // Hybrid Realtime voice toolset stays lean & focused (no raw mouse/keyboard/update_plan bloat)
  expect(hybridTools.length).toBeLessThanOrEqual(12);
  expect(hybridTools.some((t) => t.name === "mouse_click")).toBe(false);
  expect(hybridTools.some((t) => t.name === "update_plan")).toBe(false);
  expect(hybridTools.some((t) => t.name === "web_search")).toBe(true);
  expect(hybridTools.some((t) => t.name === "annotate_screen")).toBe(true);
  const plainRtTools = getToolsForMode("realtime", false, false);
  expect(plainRtTools.some((t) => t.name === "delegate_desktop_task")).toBe(false);
});

test("Agent web search presets default to zero-key auto and parse Exa MCP results", () => {
  expect(settings().webSearchPreset).toBe("auto");
  expect(WEB_SEARCH_PRESETS.some((p) => p.id === "auto" && !p.needsKey)).toBe(true);
  expect(WEB_SEARCH_PRESETS.some((p) => p.id === "tavily")).toBe(true);

  const sampleExa = [
    "Title: Halo Personal Assistant",
    "URL: https://halo.evanlong.me/",
    "Published Date: 2026-12-01",
    "Text: Halo is a voice-first macOS personal assistant with long-term memory and Skills.",
    "",
    "Title: Agent Skills Spec",
    "URL: https://agentskills.io/",
    "Text: Open SKILL.md standard for progressive disclosure agent capabilities.",
  ].join("\n");

  const parsed = parseExaMcpSearchText(sampleExa, 5);
  expect(parsed.length).toBe(2);
  expect(parsed[0].title).toBe("Halo Personal Assistant");
  expect(parsed[0].url).toBe("https://halo.evanlong.me/");
  expect(parsed[0].snippet).toContain("long-term memory");
  expect(parsed[1].url).toBe("https://agentskills.io/");
});

test("Bionic long-term memory supports bilingual recall, deduplication, profile, and warm greeting", async () => {
  await clearAllMemories();
  expect(tokenizeForMemory("我喜欢深色极简风 TypeScript")).toContain("typescript");
  expect(tokenizeForMemory("我喜欢深色极简风 TypeScript")).toContain("深色");

  await updateMemoryProfile({
    preferredName: "Evan",
    currentFocus: "上线 Halo 自动更新",
    preferences: "简洁直接，喜欢极简美学",
  });

  const first = await saveMemory({
    content: "用户最常使用 TypeScript 和 Rust 开发 macOS 桌面应用",
    category: "profile",
    tags: ["tech", "macos"],
    importance: 5,
    source: "explicit",
  });
  expect(first.action).toBe("added");

  // Near-duplicate memory merges cleanly instead of duplicating
  const dup = await saveMemory({
    content: "用户最常使用 TypeScript 和 Rust 开发 macOS 桌面应用",
    category: "profile",
    tags: ["halo"],
    importance: 5,
    source: "auto",
  });
  expect(dup.action).toBe("updated");

  const hits = searchMemories("TypeScript macOS 开发");
  expect(hits.length).toBe(1);
  expect(hits[0].content).toContain("Rust");

  const promptSection = buildMemoryPromptSection("帮我写个 TypeScript 脚本");
  expect(promptSection).toContain("Evan");
  expect(promptSection).toContain("上线 Halo 自动更新");
  expect(promptSection).toContain("TypeScript");

  const greeting = buildCompanionGreeting(new Date("2026-12-17T09:00:00"));
  expect(greeting.headline).toContain("Evan");
  expect(greeting.headline).toContain("早安");

  const removed = await forgetMemory("TypeScript");
  expect(removed.removedCount).toBe(1);
  await clearAllMemories();
  await updateMemoryProfile({
    preferredName: "",
    currentFocus: "",
    preferences: "",
  });
});

test("Skills progressive-disclosure catalog and MCP/Memory tools expose cleanly", () => {
  discoveredSkills.set([
    {
      id: "officecli",
      name: "officecli",
      description: "Create and edit Word, Excel, and PowerPoint documents",
      source: ".agents",
      rootDir: "/Users/test/.agents/skills",
      skillDir: "/Users/test/.agents/skills/officecli",
      skillMdPath: "/Users/test/.agents/skills/officecli/SKILL.md",
      hasScripts: false,
      hasReferences: true,
    },
  ]);

  const catalog = buildSkillsPromptSection();
  expect(catalog).toContain("officecli");
  expect(catalog).toContain("load_skill");

  expect(buildMcpExposedToolName("exa-search", "web_search_exa")).toBe("mcp__exa_search__web_search_exa");
  expect(MCP_SERVER_PRESETS.some((p) => p.id === "exa")).toBe(true);
  expect(MCP_SERVER_PRESETS.some((p) => p.id === "context7")).toBe(true);

  const tools = getToolsForMode("control", true);
  expect(tools.some((t) => t.name === "load_skill")).toBe(true);
  expect(tools.some((t) => t.name === "memory_save")).toBe(true);
  expect(tools.some((t) => t.name === "memory_search")).toBe(true);
  expect(tools.some((t) => t.name === "memory_forget")).toBe(true);
  expect(tools.some((t) => t.name === "memory_update_profile")).toBe(true);
  discoveredSkills.set([]);
});

test("extracts, formats, and tracks per-session token usage, Gemini call IDs, and new mouse/IME defaults", () => {
  // OpenAI usage (Chat Completions + Responses API shapes)
  expect(
    extractOpenAITokenUsage({
      usage: {
        prompt_tokens: 1200,
        completion_tokens: 340,
        total_tokens: 1540,
        prompt_tokens_details: { cached_tokens: 400 },
      },
    }),
  ).toEqual({ inputTokens: 1200, outputTokens: 340, totalTokens: 1540, cachedTokens: 400 });

  expect(
    extractOpenAITokenUsage({
      usage: { input_tokens: 500, output_tokens: 100 },
    }),
  ).toEqual({ inputTokens: 500, outputTokens: 100, totalTokens: 600, cachedTokens: 0 });

  // Anthropic usage
  expect(
    extractAnthropicTokenUsage({
      usage: {
        input_tokens: 200,
        cache_creation_input_tokens: 100,
        cache_read_input_tokens: 800,
        output_tokens: 150,
      },
    }),
  ).toEqual({ inputTokens: 1100, outputTokens: 150, totalTokens: 1250, cachedTokens: 800 });

  // Gemini usage
  expect(
    extractGeminiTokenUsage({
      usageMetadata: {
        promptTokenCount: 900,
        candidatesTokenCount: 120,
        thoughtsTokenCount: 80,
        totalTokenCount: 1100,
        cachedContentTokenCount: 300,
      },
    }),
  ).toEqual({ inputTokens: 900, outputTokens: 200, totalTokens: 1100, cachedTokens: 300 });

  expect(extractOpenAITokenUsage({})).toBeUndefined();

  // Formatters
  expect(formatTokenCount(0)).toBe("0");
  expect(formatTokenCount(420)).toBe("420");
  expect(formatTokenCount(1250)).toBe("1.3k");
  expect(formatTokenCount(12000)).toBe("12k");
  expect(formatTokenCount(150000)).toBe("150k");
  expect(formatTokenCount(1250000)).toBe("1.25M");

  expect(formatDurationMs(450)).toBe("450ms");
  expect(formatDurationMs(2400)).toBe("2.4s");
  expect(formatDurationMs(15000)).toBe("15s");
  expect(formatDurationMs(75000)).toBe("1m15s");

  // Gemini functionResponse preserves matching geminiCallId
  const gemWithId = formatGeminiContents([
    { role: "user", text: "截图" },
    {
      role: "assistant",
      text: "",
      toolCalls: [{ id: "local_1", geminiCallId: "gem_call_42", name: "capture_screen", arguments: {} }],
    },
    { role: "tool", toolCallId: "local_1", toolName: "capture_screen", content: '{"ok":true}' },
  ]);
  const modelPart = (gemWithId[1].parts as Array<Record<string, unknown>>)[0];
  const respPart = (gemWithId[2].parts as Array<Record<string, unknown>>)[0];
  expect((modelPart.functionCall as Record<string, unknown>).id).toBe("gem_call_42");
  expect((respPart.functionResponse as Record<string, unknown>).id).toBe("gem_call_42");

  // New defaults & expanded mouse tool schema
  expect(settings().mouseSpeed).toBe("fast");
  expect(settings().keyboardUseActiveIme).toBe(true);
  const tools = getToolsForMode("control", true);
  const clickProps = (tools.find((t) => t.name === "mouse_click")?.parameters.properties ??
    {}) as Record<string, Record<string, unknown>>;
  expect(clickProps.button?.enum).toContain("middle");
  expect(Boolean(clickProps.modifiers)).toBe(true);
  const dragProps = (tools.find((t) => t.name === "mouse_drag")?.parameters.properties ??
    {}) as Record<string, Record<string, unknown>>;
  expect(dragProps.button?.enum).toContain("right");
  expect(Boolean(dragProps.modifiers)).toBe(true);

  // Per-session aggregation & reset
  const baseline = getTotalHistoryTokens();
  const s = createAgent("测试 Token 统计会话", "control");
  try {
    recordSessionTokenUsage(
      s.id,
      { inputTokens: 1000, outputTokens: 250, totalTokens: 1250, cachedTokens: 200 },
      "gpt-6.2-sol",
    );
    recordSessionTokenUsage(
      s.id,
      { inputTokens: 500, outputTokens: 150, totalTokens: 650, cachedTokens: 0, estimated: true },
      "gpt-6.2-sol",
    );
    setSessionDuration(s.id, 3200);
    const updated = agents().find((a) => a.id === s.id);
    expect(updated?.tokenUsage).toEqual({
      inputTokens: 1500,
      outputTokens: 400,
      totalTokens: 1900,
      cachedTokens: 200,
      calls: 2,
      estimated: true,
      model: "gpt-6.2-sol",
    });
    expect(updated?.lastDurationMs).toBe(3200);
    expect(getTotalHistoryTokens()).toBe(baseline + 1900);

    resetSessionTokenUsage(s.id);
    const reset = agents().find((a) => a.id === s.id);
    expect(reset?.tokenUsage).toBeUndefined();
    expect(reset?.lastDurationMs).toBeUndefined();
  } finally {
    deleteAgent(s.id);
    closeActiveAgent();
  }
});

test("displays per-session token badges and timeline telemetry in redesigned trajectory UI", async () => {
  const now = Date.now();
  const seeded: AgentSession[] = [
    {
      id: "agent_seeded_tok",
      title: "打开 Safari 搜索 Halo",
      prompt: "打开 Safari 搜索 Halo",
      mode: "control",
      createdAt: now - 3000,
      updatedAt: now,
      stepCount: 2,
      lastOutcome: "已在 Safari 中完成搜索。",
      lastDurationMs: 2400,
      tokenUsage: {
        inputTokens: 1200,
        outputTokens: 350,
        totalTokens: 1550,
        cachedTokens: 200,
        calls: 1,
        estimated: false,
        model: "gpt-6.2-sol",
      },
      recordedSteps: [
        {
          id: "st_click",
          kind: "click",
          label: "点击地址栏",
          tool: "mouse_click",
          args: { button: "left" },
          logicalX: 480,
          logicalY: 64,
          app: "Safari",
          timestamp: now - 2000,
        },
        {
          id: "st_type",
          kind: "type",
          label: "输入 Halo",
          tool: "keyboard_type",
          args: { text: "Halo", press_enter: true },
          app: "Safari",
          timestamp: now - 1000,
        },
      ],
    },
  ];

  const app = await open("./App.tsx", {
    storage: { "halo.agents.v1": JSON.stringify(seeded) },
  });
  await app.waitFor("打开 Safari 搜索 Halo", { timeout: 3000 });
  expect(app.texts()).toContain("常用流程");
  expect(app.texts()).toContain("1 个流程");
  expect(app.texts()).toContain("1.6k tok");
  expect(app.texts()).toContain("2 步");
  expect(app.texts()).toContain("2.4s");

  await app.press("打开 Safari 搜索 Halo");
  await app.waitFor("Token 消耗", { timeout: 3000 });
  expect(app.texts()).toContain("Token 消耗");
  expect(app.texts()).toContain("1.6k tok");
  expect(app.texts()).toContain("操作步数");
  expect(app.texts()).toContain("耗时");
  expect(app.texts()).toContain("1 次调用");
  expect(app.texts()).toContain("操作轨迹");
  expect(app.texts()).toContain("点击地址栏");
  expect(app.texts()).toContain("输入 Halo");
  expect(app.texts()).toContain("点击 · Safari");
  expect(app.texts()).toContain("输入 · Safari");
  expect(app.texts().some((t) => t.includes("480") && t.includes("64"))).toBe(false);
});

test("sanitizes MCP JSON Schemas for Gemini and formats raw API errors into friendly Chinese", () => {
  const sanitized = sanitizeGeminiSchema({
    $schema: "http://json-schema.org/draft-07/schema#",
    title: "ReadFileArgs",
    type: "object",
    additionalProperties: false,
    $defs: {
      Range: {
        type: "integer",
        exclusiveMinimum: 0,
        exclusiveMaximum: 1000,
        default: 10,
      },
    },
    properties: {
      limit: { $ref: "#/$defs/Range", description: "Max lines" },
      url: { type: "string", format: "uri" },
      since: { type: "string", format: "date-time" },
      tag: { type: ["string", "null"] },
      mode: { const: "fast" },
      items: { type: "array", uniqueItems: true },
    },
    required: ["limit", "nonexistent"],
  });

  expect("$schema" in sanitized).toBe(false);
  expect("additionalProperties" in sanitized).toBe(false);
  expect("title" in sanitized).toBe(false);
  expect("$defs" in sanitized).toBe(false);
  expect(sanitized.required).toEqual(["limit"]);

  const props = sanitized.properties as Record<string, Record<string, unknown>>;
  expect(props.limit.minimum).toBe(0);
  expect(props.limit.maximum).toBe(1000);
  expect("exclusiveMinimum" in props.limit).toBe(false);
  expect("default" in props.limit).toBe(false);
  expect("format" in props.url).toBe(false);
  expect(props.since.format).toBe("date-time");
  expect(props.tag).toEqual({ type: "string", nullable: true });
  expect(props.mode).toEqual({ type: "string", enum: ["fast"] });
  expect(props.items.items).toEqual({ type: "string" });
  expect("uniqueItems" in props.items).toBe(false);

  const decls = formatGeminiFunctionDeclarations([
    { name: "empty_tool", description: "No args", parameters: { type: "object", properties: {} } },
  ]);
  expect("parameters" in decls[0]).toBe(false);

  expect(formatFriendlyError(new Error("HTTP 401: invalid api key"))).toContain("API 密钥");
  expect(formatFriendlyError(new Error("HTTP 403 Forbidden"))).toContain("无权访问");
  expect(formatFriendlyError(new Error("HTTP 404 model_not_found"))).toContain("未找到所选模型");
  expect(formatFriendlyError(new Error("HTTP 429 RESOURCE_EXHAUSTED"))).toContain("频繁或额度不足");
  expect(formatFriendlyError(new Error("HTTP 503 overloaded"))).toContain("繁忙");
  expect(formatFriendlyError(new Error("Request timed out"))).toContain("超时");
  expect(formatFriendlyError(new Error("TypeError: Failed to fetch"))).toContain("网络连接失败");
  expect(formatFriendlyError(new Error("Missing Accessibility permission"))).toContain("辅助功能");
});

test("defaults all providers to minimal thinking level and maps thinking patches per provider", () => {
  const s = settings();
  for (const creds of Object.values(s.providers)) {
    expect(creds.thinkingLevel).toBe("minimal");
  }

  expect(
    buildThinkingPatch({
      protocol: "openai",
      providerId: "openai",
      model: "gpt-6.2-sol",
      level: "minimal",
    }),
  ).toEqual({ reasoning_effort: "minimal" });

  expect(
    buildThinkingPatch({
      protocol: "anthropic",
      providerId: "anthropic",
      model: "claude-sonnet-5-5",
      level: "minimal",
    }),
  ).toEqual({ max_tokens: 4096 });

  expect(
    buildThinkingPatch({
      protocol: "anthropic",
      providerId: "anthropic",
      model: "claude-sonnet-5-5",
      level: "medium",
    }),
  ).toEqual({
    max_tokens: 8192,
    thinking: { type: "enabled", budget_tokens: 4096 },
  });

  expect(
    buildThinkingPatch({
      protocol: "gemini",
      providerId: "gemini",
      model: "gemini-4-hydrogen",
      level: "minimal",
    }),
  ).toEqual({
    generationConfig: {
      thinkingConfig: { thinkingLevel: "MINIMAL" },
    },
  });

  expect(
    buildThinkingPatch({
      protocol: "openai",
      providerId: "qwen",
      model: "qwen3.6-plus",
      level: "minimal",
    }),
  ).toEqual({ enable_thinking: false });

  expect(
    buildThinkingPatch({
      protocol: "openai",
      providerId: "deepseek",
      model: "deepseek-flash",
      level: "minimal",
    }),
  ).toEqual({ thinking: { type: "disabled" } });

  expect(
    buildThinkingPatch({
      protocol: "openai",
      providerId: "deepseek",
      model: "deepseek-flash",
      level: "high",
    }),
  ).toEqual({ thinking: { type: "enabled" }, reasoning_effort: "high" });
});

test("resolves all horizontal header statuses inline beside logo with accurate live state", () => {
  const base: HeaderStatusInput = {
    realtimeLiveConnecting: false,
    realtimeLiveActive: false,
    realtimeLiveStatus: "未连接",
    realtimeLiveMuted: false,
    realtimeSessionMode: "idle",
    realtimePttHolding: false,
    realtimePttStandby: false,
    pttPressed: false,
    pttHotkeyLabel: "右 ⌥",
    agentStatus: "idle",
    agentStatusText: "就绪",
    voiceNotice: null,
    recentMemoryHint: null,
    lastSkillLoadedHint: null,
    hasCurrentSession: false,
  };

  expect(resolveMainHeaderStatus(base)).toEqual({
    primary: "Halo",
    detail: "",
    dotTone: "none",
    pulse: false,
    detailTone: "default",
    showShortcuts: true,
  });

  expect(resolveMainHeaderStatus({ ...base, realtimeLiveConnecting: true, realtimeSessionMode: "live" })).toEqual({
    primary: "实时对话",
    detail: "连接中…",
    dotTone: "amber",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "live",
      realtimeLiveStatus: "对话中",
    }),
  ).toEqual({
    primary: "实时对话",
    detail: "对话中",
    dotTone: "emerald",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "live",
      realtimeLiveStatus: "说话中…",
    }),
  ).toEqual({
    primary: "实时对话",
    detail: "说话中…",
    dotTone: "emerald",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "live",
      realtimeLiveStatus: "思考中…",
    }),
  ).toEqual({
    primary: "实时对话",
    detail: "思考中…",
    dotTone: "amber",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "live",
      realtimeLiveMuted: true,
      realtimeLiveStatus: "已静音",
    }),
  ).toEqual({
    primary: "实时对话",
    detail: "已静音",
    dotTone: "amber",
    pulse: false,
    detailTone: "amber",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "ptt",
      realtimePttHolding: true,
      pttPressed: true,
    }),
  ).toEqual({
    primary: "聆听中…",
    detail: "松开 右 ⌥ 发送",
    dotTone: "emerald",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "ptt",
      realtimePttStandby: false,
      realtimeLiveStatus: "说话中…",
    }),
  ).toEqual({
    primary: "按住对话",
    detail: "说话中…",
    dotTone: "emerald",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "ptt",
      realtimePttStandby: true,
      realtimeLiveStatus: "待命中",
    }),
  ).toEqual({
    primary: "Halo",
    detail: "",
    dotTone: "none",
    pulse: false,
    detailTone: "default",
    showShortcuts: true,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      agentStatus: "running",
      agentStatusText: "观察屏幕…",
    }),
  ).toEqual({
    primary: "执行中",
    detail: "观察屏幕…",
    dotTone: "primary",
    pulse: true,
    detailTone: "default",
    showShortcuts: false,
  });

  expect(
    resolveMainHeaderStatus({
      ...base,
      voiceNotice: { ok: true, text: "已重新开始" },
    }),
  ).toEqual({
    primary: "Halo",
    detail: "已重新开始",
    dotTone: "none",
    pulse: false,
    detailTone: "default",
    showShortcuts: false,
  });
});

test("injects custom SOUL.md into prompt and enforces memory protection locks", async () => {
  setMemoryDiskIoEnabledForTests(false);
  await clearAllMemories();
  await saveSoulContent("# Custom Halo Soul\n- 排查报错时直接给结论，不要多余寒暄。", {
    archivePrevious: false,
  });

  const prompt = buildMemoryPromptSection("帮我看下报错");
  expect(prompt).toContain("Halo Companion Soul (SOUL.md)");
  expect(prompt).toContain("排查报错时直接给结论");
  expect(prompt).not.toContain("Communication & Emotional Companion Style");

  const regular = await saveMemory({
    content: "今天试了一下新款机械键盘",
    category: "fact",
    importance: 2,
    source: "auto",
  });
  expect(isProtectedMemory(regular.item)).toBe(false);

  const pinned = await toggleMemoryPin(regular.item.id);
  expect(pinned?.pinned).toBe(true);
  expect(isProtectedMemory(pinned!)).toBe(true);

  const lesson = await saveMemory({
    content: "整理下载目录时不要删除 .dmg 安装包",
    category: "lesson",
    importance: 3,
    source: "auto",
  });
  expect(isProtectedMemory(lesson.item)).toBe(true);

  const manual = await saveMemory({
    content: "周末早上九点前不要打扰",
    category: "preference",
    importance: 3,
    source: "manual",
  });
  expect(isProtectedMemory(manual.item)).toBe(true);

  await clearAllMemories();
});

test("manages local LLM Wiki knowledge base with incremental merge, BM25 search, and raw TTL archival", async () => {
  setKnowledgeDiskIoEnabledForTests(false);
  clearKnowledgeCacheForTests();

  const first = await saveKnowledgeNote({
    title: "Cloudflare Workers 部署手册",
    content: "使用 pnpm run deploy 发布到 Workers，注意不要误用 pnpm deploy。",
    tags: ["cloudflare", "deploy"],
    source: "https://developers.cloudflare.com",
  });
  expect(first.action).toBe("created");
  expect(isProtectedKnowledgeNote(first.meta)).toBe(false);

  const merged = await saveKnowledgeNote({
    title: "Cloudflare Workers 部署手册",
    content: "生产环境绑定 R2 存储桶用于静态更新分发。",
    tags: ["r2"],
    mode: "merge",
  });
  expect(merged.action).toBe("merged");
  expect(merged.meta.tags).toContain("cloudflare");
  expect(merged.meta.tags).toContain("r2");

  const hits = searchKnowledge("Workers R2 部署");
  expect(hits.length).toBe(1);
  expect(hits[0].slug).toBe(first.meta.slug);

  const readRes = await readKnowledgeNote(first.meta.slug);
  expect(readRes.ok).toBe(true);
  expect(readRes.content).toContain("pnpm run deploy");
  expect(readRes.content).toContain("R2 存储桶");

  const hint = buildKnowledgePromptSection("Workers 部署");
  expect(hint).toContain("kb_search");
  expect(hint).toContain("Cloudflare Workers 部署手册");

  // Raw clip TTL archival: only archives clips >30d whose compiled note still exists
  const clip = await saveRawKnowledgeClip({
    title: "Cloudflare Raw Doc",
    content: "Raw captured webpage content for Cloudflare Workers deployment.",
    compiledIntoSlug: first.meta.slug,
  });
  expect(clip).not.toBeNull();
  const futureMs = Date.now() + 35 * 24 * 60 * 60 * 1000;
  const archived = await archiveExpiredRawClips(30, futureMs);
  expect(archived.archivedCount).toBe(1);

  clearKnowledgeCacheForTests();
});

test("generates zero-LLM L1 contextual suggestions and enforces L2 silence budget backoff", () => {
  resetProactiveStateForTests();

  const errSuggestions = buildContextualSuggestions({
    frontmostApp: "Cursor",
    clipboardText: "TypeError: Cannot read properties of undefined (reading 'slug')\n  at runner.ts:42:10",
    currentFocus: "优化 Halo Agent",
    hour: 14,
  });
  expect(errSuggestions.length).toBe(3);
  expect(errSuggestions[0].hint).toBe("排错");
  expect(errSuggestions[1].hint).toBe("开发");
  expect(errSuggestions[2].hint).toBe("近况");

  const urlSuggestions = buildContextualSuggestions({
    frontmostApp: "Safari",
    clipboardText: "https://example.com/articles/llm-wiki-architecture",
    hour: 10,
  });
  expect(urlSuggestions[0].hint).toBe("阅读");
  expect(urlSuggestions[1].hint).toBe("网页");

  // Silence budget: 2h cooldown initially, backs off to 12h after 2 consecutive ignores
  const t0 = 1_700_000_000_000;
  expect(canEmitAmbientKind("clipboard_error", t0)).toBe(true);

  ambientCard.set({
    id: "c1",
    kind: "clipboard_error",
    title: "报错",
    draft: "空指针",
    actionPrompt: "排查",
    createdAt: t0,
    expiresAt: t0 + 60_000,
  });
  dismissAmbientCard(true, t0);
  expect(canEmitAmbientKind("clipboard_error", t0 + 60 * 60 * 1000)).toBe(false);
  expect(canEmitAmbientKind("clipboard_error", t0 + 3 * 60 * 60 * 1000)).toBe(true);

  // Second ignore triggers 12h backoff
  ambientCard.set({
    id: "c2",
    kind: "clipboard_error",
    title: "报错",
    draft: "空指针",
    actionPrompt: "排查",
    createdAt: t0 + 3 * 60 * 60 * 1000,
    expiresAt: t0 + 3 * 60 * 60 * 1000 + 60_000,
  });
  dismissAmbientCard(true, t0 + 3 * 60 * 60 * 1000);
  expect(canEmitAmbientKind("clipboard_error", t0 + 8 * 60 * 60 * 1000)).toBe(false);
  expect(canEmitAmbientKind("clipboard_error", t0 + 16 * 60 * 60 * 1000)).toBe(true);

  resetProactiveStateForTests();
});

test("enforces atomic Merge-before-Delete distillation, protection locks, failure safety, and rollback", async () => {
  setMemoryDiskIoEnabledForTests(false);
  setEvolutionDiskIoEnabledForTests(false);
  await clearAllMemories();
  resetEvolutionStateForTests();

  const m1 = await saveMemory({
    content: "写技术文档时喜欢简洁直接的列表结构",
    category: "preference",
    tags: ["写作", "文档"],
    importance: 3,
    source: "auto",
  });
  const m2 = await saveMemory({
    content: "写技术文档偏好用中文加少量准确英文术语",
    category: "preference",
    tags: ["写作", "文档"],
    importance: 3,
    source: "auto",
  });
  const m3 = await saveMemory({
    content: "写技术文档不需要多余的客套开头语",
    category: "preference",
    tags: ["写作", "文档"],
    importance: 3,
    source: "auto",
  });
  const protectedLesson = await saveMemory({
    content: "绝不要自动覆盖用户的手写文档配置",
    category: "lesson",
    tags: ["写作", "文档"],
    importance: 4,
    source: "auto",
  });

  // Protected lesson MUST be excluded from candidate cluster
  const cluster = selectDistillationCandidateCluster(memories());
  expect(cluster.length).toBe(3);
  expect(cluster.some((m) => m.id === protectedLesson.item.id)).toBe(false);

  // 1. Simulate LLM failure -> ZERO deletions
  const failed = await distillMemoryClusterAtomically(cluster, async () => {
    throw new Error("network timeout");
  });
  expect(failed.ok).toBe(false);
  expect(memories().length).toBe(4);

  // 2. Valid distillation -> merges 3 fragments into 1 high-density rule while keeping protected lesson intact
  const okRes = await distillMemoryClusterAtomically(cluster, async (items) => ({
    mergedContent: "写技术文档偏好中文配准确英文术语，采用简洁直接的列表结构且省略客套开头。",
    tags: ["写作", "文档"],
    importance: 4,
    absorbedIds: items.map((i) => i.id),
  }));
  expect(okRes.ok).toBe(true);
  expect(okRes.absorbedCount).toBe(3);
  expect(okRes.target?.mergedFromCount).toBe(3);
  expect(memories().length).toBe(2); // 1 distilled + 1 protected lesson
  expect(memories().some((m) => m.id === protectedLesson.item.id)).toBe(true);

  // 3. One-click rollback restores all 3 original fragments and removes the merged target
  const rb = await rollbackEvolutionEntry(okRes.logEntry!.id);
  expect(rb.ok).toBe(true);
  expect(memories().length).toBe(4);
  expect(memories().some((m) => m.id === m1.item.id)).toBe(true);
  expect(memories().some((m) => m.id === m2.item.id)).toBe(true);
  expect(memories().some((m) => m.id === m3.item.id)).toBe(true);

  await clearAllMemories();
  resetEvolutionStateForTests();
});

test("classifies high-risk Action Guard tools, protects skills, and routes background fast model", () => {
  expect(assessToolRisk("run_shell", { command: "ls -la ~/Desktop" }).requiresConfirmation).toBe(false);
  expect(assessToolRisk("run_shell", { command: "rm -rf ~/Downloads/old" }).requiresConfirmation).toBe(true);
  expect(assessToolRisk("run_shell", { command: "git push origin main --force" }).requiresConfirmation).toBe(true);
  expect(assessToolRisk("mcp__gmail__search_messages", { q: "invoice" }).requiresConfirmation).toBe(false);
  expect(assessToolRisk("mcp__gmail__send_email", { to: "a@b.com" }).requiresConfirmation).toBe(true);

  // Skill protection locks: external/manual skills always protected; auto skills protected after 3 uses
  expect(isProtectedSkill({ id: "my-manual-skill", source: "halo" })).toBe(true);
  expect(isProtectedSkill({ id: "auto-weekly-report", source: "halo" })).toBe(false);
  recordSkillUsage("auto-weekly-report");
  recordSkillUsage("auto-weekly-report");
  recordSkillUsage("auto-weekly-report");
  expect(isProtectedSkill({ id: "auto-weekly-report", source: "halo" })).toBe(true);

  // Background model slot routes independently via modelSlots.background
  expect(getBackgroundProvider().creds.model).toBe("gpt-6-luna");
  setModelSlot("background", { providerId: "openai", model: "gpt-4.1-mini" });
  expect(getBackgroundProvider().creds.model).toBe("gpt-4.1-mini");
  setModelSlot("background", { providerId: "openai", model: "gpt-6-luna" });

  // Built-in knowledge tools are exposed in both control and realtime modes
  const controlNames = getToolsForMode("control", true).map((t) => t.name);
  expect(controlNames).toContain("kb_search");
  expect(controlNames).toContain("kb_read");
  expect(controlNames).toContain("kb_save");
});

test("shows only latest 3 trajectories on Home and opens dedicated Trajectories page with filters & detail", async () => {
  const now = Date.now();
  const seeded: AgentSession[] = [
    {
      id: "traj_1",
      title: "最新任务一：打开 Safari",
      prompt: "打开 Safari 查天气",
      mode: "control",
      createdAt: now - 5000,
      updatedAt: now - 1000,
      stepCount: 1,
      lastOutcome: "已打开 Safari",
      recordedSteps: [
        {
          id: "s1",
          kind: "open",
          label: "打开 Safari",
          tool: "open_app",
          args: { app: "Safari" },
          app: "Safari",
          timestamp: now - 1000,
        },
      ],
    },
    {
      id: "traj_2",
      title: "最新任务二：实时语音聊天",
      prompt: "聊聊今天的安排",
      mode: "realtime",
      createdAt: now - 10000,
      updatedAt: now - 2000,
      stepCount: 0,
      lastOutcome: "已整理今日安排",
      recordedSteps: [],
    },
    {
      id: "traj_3",
      title: "最新任务三：查询汇率",
      prompt: "查一下美元汇率",
      mode: "control",
      createdAt: now - 15000,
      updatedAt: now - 3000,
      stepCount: 0,
      lastOutcome: "当前汇率约 7.2",
      recordedSteps: [],
    },
    {
      id: "traj_4",
      title: "较早任务四：整理微信文件",
      prompt: "打开微信下载目录并整理",
      mode: "control",
      createdAt: now - 20000,
      updatedAt: now - 4000,
      stepCount: 1,
      lastOutcome: "已整理 5 个文件",
      recordedSteps: [
        {
          id: "s4",
          kind: "click",
          label: "点击文件列表",
          tool: "mouse_click",
          args: { button: "left" },
          app: "WeChat",
          timestamp: now - 4000,
        },
      ],
    },
    {
      id: "traj_5",
      title: "较早任务五：备份笔记",
      prompt: "备份 Obsidian 笔记",
      mode: "control",
      createdAt: now - 25000,
      updatedAt: now - 5000,
      stepCount: 0,
      lastOutcome: "备份完成",
      recordedSteps: [],
    },
  ];

  // Unit-check filter helper across action categories (no "chat" filter), multi-keyword search, and keyword chips
  expect(filterTrajectorySessions(seeded, "all", "").length).toBe(5);
  expect(filterTrajectorySessions(seeded, "desktop", "").map((s) => s.id)).toEqual([
    "traj_1",
    "traj_4",
  ]);
  expect(filterTrajectorySessions(seeded, "realtime", "").map((s) => s.id)).toEqual(["traj_2"]);
  expect(filterTrajectorySessions(seeded, "deep", "").map((s) => s.id)).toEqual([
    "traj_3",
    "traj_5",
  ]);
  expect(filterTrajectorySessions(seeded, "all", "WeChat").map((s) => s.id)).toEqual(["traj_4"]);
  expect(filterTrajectorySessions(seeded, "all", "Safari 天气").map((s) => s.id)).toEqual([
    "traj_1",
  ]);
  expect(filterTrajectorySessions(seeded, "all", "", "wechat").map((s) => s.id)).toEqual([
    "traj_4",
  ]);
  expect(extractTopTrajectoryKeywords(seeded).map((k) => k.label)).toEqual(["Safari", "WeChat"]);

  const app = await open("./App.tsx", {
    storage: { "halo.agents.v1": JSON.stringify(seeded) },
  });
  await app.waitFor("最新任务一：打开 Safari", { timeout: 3000 });

  // Home prioritizes 快捷指令 first, then shows ONLY reusable desktop workflows (stepCount > 0) under "常用流程"
  expect(app.texts()).toContain("快捷指令");
  expect(app.texts()).toContain("常用流程");
  expect(app.texts()).toContain("最新任务一：打开 Safari");
  expect(app.texts()).toContain("较早任务四：整理微信文件");
  expect(app.texts()).not.toContain("最新任务二：实时语音聊天");
  expect(app.texts()).not.toContain("最新任务三：查询汇率");
  expect(app.texts()).not.toContain("较早任务五：备份笔记");
  expect(app.texts()).toContain("查看更多");
  expect(app.texts()).not.toContain("查看全部 5 条任务轨迹");
  expect(app.texts()).toContain("轨迹");

  // Open dedicated Trajectories page via top-right "查看更多"
  await app.press("查看更多");
  await app.waitFor("清空全部", { timeout: 3000 });
  expect(app.texts()).toContain("任务轨迹");
  expect(app.texts()).toContain("桌面流程");
  expect(app.texts()).toContain("深度执行");
  expect(app.texts()).toContain("实时协作");
  expect(app.texts()).not.toContain("对话");
  expect(app.texts()).toContain("Safari");
  expect(app.texts()).toContain("WeChat");
  expect(app.texts()).not.toContain("快捷指令");

  // Filter via top keyword chip ("WeChat")
  await app.press("WeChat");
  await app.waitFor("较早任务四：整理微信文件", { timeout: 3000 });
  expect(app.texts()).toContain("较早任务四：整理微信文件");
  expect(app.texts()).not.toContain("最新任务一：打开 Safari");
  expect(app.texts()).not.toContain("最新任务二：实时语音聊天");

  // Toggle chip off to restore all items
  await app.press("WeChat");
  await app.waitFor("最新任务一：打开 Safari", { timeout: 3000 });

  // Filter by 桌面流程
  await app.press("桌面流程");
  expect(app.texts()).toContain("最新任务一：打开 Safari");
  expect(app.texts()).toContain("较早任务四：整理微信文件");
  expect(app.texts()).not.toContain("最新任务二：实时语音聊天");
  expect(app.texts()).not.toContain("较早任务五：备份笔记");

  // Open detail directly inside dedicated page and return back to trajectory list
  await app.press("较早任务四：整理微信文件");
  await app.waitFor("返回轨迹列表", { timeout: 3000 });
  expect(app.texts()).toContain("任务详情");
  expect(app.texts()).toContain("打开微信下载目录并整理");
  expect(app.texts()).toContain("点击文件列表");
  expect(app.texts()).toContain("一键复用");

  await app.press("返回轨迹列表");
  await app.waitFor("清空全部", { timeout: 3000 });
  expect(app.texts()).toContain("较早任务四：整理微信文件");

  // Return to Home via page header back button
  await app.press("返回");
  await app.waitFor("快捷指令", { timeout: 3000 });
  expect(app.texts()).toContain("最新任务一：打开 Safari");
  expect(app.texts()).toContain("较早任务四：整理微信文件");

  // Also open dedicated page from footer "轨迹" button and test two-step clear all
  await app.press("轨迹");
  await app.waitFor("清空全部", { timeout: 3000 });
  await app.press("清空全部");
  await app.waitFor("确认清空", { timeout: 3000 });
  await app.press("确认清空");
  await app.waitFor("暂无任务轨迹", { timeout: 3000 });
  expect(app.texts()).toContain("暂无任务轨迹");
});

test("handles 10,000+ trajectories with fast indexed keyword filtering and virtualized rendering", async () => {
  const now = Date.now();
  const apps = ["Safari", "WeChat", "Terminal", "Finder", "Notes"];
  const bigList: AgentSession[] = Array.from({ length: 10_000 }, (_, i) => {
    const appName = apps[i % apps.length]!;
    const isDesktop = i % 3 !== 0;
    return {
      id: `bulk_${i}`,
      title: `批量轨迹 #${i} - ${appName}`,
      prompt: `在 ${appName} 中执行任务 ${i}`,
      mode: i % 5 === 0 ? "realtime" : "control",
      createdAt: now - i * 1000,
      updatedAt: now - i * 1000,
      stepCount: isDesktop ? 1 : 0,
      lastOutcome: i === 9876 ? "特殊命中目标：季度财报汇总" : `已完成任务 ${i}`,
      recordedSteps: isDesktop
        ? [
            {
              id: `st_${i}`,
              kind: "click",
              label: `点击 ${appName} 按钮`,
              tool: "mouse_click",
              args: { button: "left" },
              app: appName,
              timestamp: now - i * 1000,
            },
          ]
        : [],
    };
  });

  // Cold index + top keywords + multi-keyword filter on 10,000 sessions
  const topKws = extractTopTrajectoryKeywords(bigList);
  expect(topKws.length).toBeGreaterThan(0);
  expect(topKws.some((k) => k.label === "Safari")).toBe(true);

  const t0 = Date.now();
  const exactMatch = filterTrajectorySessions(bigList, "all", "季度财报汇总 9876");
  const wechatDesktop = filterTrajectorySessions(bigList, "desktop", "", "wechat");
  const elapsedMs = Date.now() - t0;

  expect(exactMatch.map((s) => s.id)).toEqual(["bulk_9876"]);
  expect(wechatDesktop.length).toBeGreaterThan(1000);
  expect(elapsedMs).toBeLessThan(250);

  // Verify end-to-end 10,000-item load + Home 3-item reusable workflow cap + virtualized <List> rendering
  const app = await open("./App.tsx", {
    storage: { "halo.agents.v1": JSON.stringify(bigList) },
  });
  await app.waitFor("批量轨迹 #1 - WeChat", { timeout: 5000 });
  // Home displays ONLY top 3 reusable desktop workflows (skipping 0-step #0 and #3)
  expect(app.texts()).toContain("常用流程");
  expect(app.texts()).not.toContain("批量轨迹 #0 - Safari");
  expect(app.texts()).toContain("批量轨迹 #1 - WeChat");
  expect(app.texts()).toContain("批量轨迹 #2 - Terminal");
  expect(app.texts()).toContain("批量轨迹 #4 - Notes");
  expect(app.texts()).not.toContain("批量轨迹 #3 - Finder");
  expect(app.texts()).toContain("查看更多");

  await app.press("查看更多");
  await app.waitUntil(() => app.texts().some((t) => t.startsWith("共 10000 条")), {
    timeout: 5000,
  });
  expect(app.texts()).toContain("批量轨迹 #0 - Safari");
  // Item #9876 is far below the viewport, so native <List> virtualization should NOT materialize it
  expect(app.texts()).not.toContain("批量轨迹 #9876 - WeChat");

  // Type multi-keyword query into top search bar and confirm instant match out of 10,000 rows
  await app.type("输入关键词筛选（支持空格分隔多个词）…", "季度财报汇总 9876");
  await app.waitFor("批量轨迹 #9876 - WeChat", { timeout: 3000 });
  expect(app.texts()).toContain("批量轨迹 #9876 - WeChat");
  expect(app.texts()).toContain("显示 1 / 10000 条");
});

test("adapts Realtime frame cadence cleanly under concurrent macOS screen recording", () => {
  // Init & tool_after stay immediate (0ms) so visual feedback never lags
  expect(resolveRealtimeFrameIntervalMs("init", false)).toBe(0);
  expect(resolveRealtimeFrameIntervalMs("init", true)).toBe(0);
  expect(resolveRealtimeFrameIntervalMs("tool_after", false)).toBe(0);
  expect(resolveRealtimeFrameIntervalMs("tool_after", true)).toBe(0);

  // Periodic & sparse heartbeats relax automatically during active screen recording
  expect(resolveRealtimeFrameIntervalMs("periodic", true)).toBeGreaterThan(
    resolveRealtimeFrameIntervalMs("periodic", false),
  );
  expect(resolveRealtimeFrameIntervalMs("sparse", true)).toBeGreaterThan(
    resolveRealtimeFrameIntervalMs("sparse", false),
  );
  expect(resolveRealtimeFrameIntervalMs("ui_change", true)).toBeGreaterThanOrEqual(
    resolveRealtimeFrameIntervalMs("ui_change", false),
  );
});

test("exposes system overlay targeting parameters on get_ui_tree tool schema", () => {
  const tools = getToolsForMode("control", true);
  const uiTreeTool = tools.find((t) => t.name === "get_ui_tree");
  expect(uiTreeTool).toBeDefined();
  const props = (uiTreeTool?.parameters as { properties?: Record<string, unknown> })?.properties ?? {};
  expect(Boolean(props.include_system_overlays)).toBe(true);
  expect(Boolean(props.target_app)).toBe(true);
});

test("keeps header shortcut hints consistent and predictable across all status states", () => {
  const base: HeaderStatusInput = {
    realtimeLiveConnecting: false,
    realtimeLiveActive: false,
    realtimeLiveStatus: "",
    realtimeLiveMuted: false,
    realtimeSessionMode: "idle",
    realtimePttHolding: false,
    realtimePttStandby: false,
    pttPressed: false,
    pttHotkeyLabel: "右 ⌥",
    agentStatus: "idle" as const,
    agentStatusText: "",
    voiceNotice: null as { ok: boolean; text: string } | null,
    recentMemoryHint: null as string | null,
    lastSkillLoadedHint: null as string | null,
    hasCurrentSession: false,
  };

  // Clean idle (Home & Task Detail) -> ALWAYS shows right-side shortcuts
  expect(resolveMainHeaderStatus(base).showShortcuts).toBe(true);
  expect(resolveMainHeaderStatus({ ...base, hasCurrentSession: true }).showShortcuts).toBe(true);
  expect(
    resolveMainHeaderStatus({
      ...base,
      realtimeLiveActive: true,
      realtimeSessionMode: "ptt",
      realtimePttStandby: true,
    }).showShortcuts,
  ).toBe(true);

  // Any active voice / realtime / agent / error / paused / notice state -> hides right-side shortcuts consistently
  expect(resolveMainHeaderStatus({ ...base, realtimePttHolding: true, pttPressed: true }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, realtimeLiveConnecting: true }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, realtimeLiveActive: true, realtimeSessionMode: "live", realtimeLiveStatus: "说话中…" }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, agentStatus: "running", agentStatusText: "点击按钮" }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, agentStatus: "paused", agentStatusText: "等待确认" }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, agentStatus: "error", voiceNotice: { ok: false, text: "网络超时" } }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, voiceNotice: { ok: true, text: "已重新开始" } }).showShortcuts).toBe(false);
  expect(resolveMainHeaderStatus({ ...base, recentMemoryHint: "已记住偏好" }).showShortcuts).toBe(false);
});

test("sessionless flow parses soft reset intents without false positives", () => {
  // Standalone soft reset utterances (Chinese & English)
  expect(parseSoftResetIntent("算了，重来")).toEqual({ isReset: true, remainingPrompt: "" });
  expect(parseSoftResetIntent("忘了刚才的。")).toEqual({ isReset: true, remainingPrompt: "" });
  expect(parseSoftResetIntent("换个话题")).toEqual({ isReset: true, remainingPrompt: "" });
  expect(parseSoftResetIntent("新对话")).toEqual({ isReset: true, remainingPrompt: "" });
  expect(parseSoftResetIntent("重新开始！")).toEqual({ isReset: true, remainingPrompt: "" });
  expect(parseSoftResetIntent("start over.")).toEqual({ isReset: true, remainingPrompt: "" });
  expect(parseSoftResetIntent("forget that")).toEqual({ isReset: true, remainingPrompt: "" });

  // Prefix reset + immediate new instruction
  expect(parseSoftResetIntent("忘了刚才的，帮我查一下明天北京天气")).toEqual({
    isReset: true,
    remainingPrompt: "帮我查一下明天北京天气",
  });
  expect(parseSoftResetIntent("换个话题，打开微信")).toEqual({
    isReset: true,
    remainingPrompt: "打开微信",
  });
  expect(parseSoftResetIntent("新对话帮我整理桌面截图")).toEqual({
    isReset: true,
    remainingPrompt: "帮我整理桌面截图",
  });
  expect(parseSoftResetIntent("start over, open Safari")).toEqual({
    isReset: true,
    remainingPrompt: "open Safari",
  });

  // Must NOT false-trigger on normal prose mentioning similar words
  expect(parseSoftResetIntent("帮我写一段关于重新开始的文案")).toEqual({
    isReset: false,
    remainingPrompt: "帮我写一段关于重新开始的文案",
  });
  expect(parseSoftResetIntent("搜索新对话交互怎么设计")).toEqual({
    isReset: false,
    remainingPrompt: "搜索新对话交互怎么设计",
  });
  expect(parseSoftResetIntent("算了，帮我发给李四吧")).toEqual({
    isReset: false,
    remainingPrompt: "算了，帮我发给李四吧",
  });
});

test("sessionless task routing slices unrelated tasks while keeping natural follow-ups seamless", () => {
  const t0 = 1_700_000_000_000;

  // 1. No active live context -> always new task
  expect(
    decideTaskRouting({
      prompt: "打开微信",
      hasActiveLiveContext: false,
      liveContextStatus: "idle",
      lastCompletedAt: t0,
      lastCompletedApp: "Safari",
      currentFrontmostApp: "Safari",
      nowMs: t0 + 5_000,
    }).action,
  ).toBe("new_task");

  // 2. Paused task -> continues seamlessly
  expect(
    decideTaskRouting({
      prompt: "点左边那个蓝色按钮",
      hasActiveLiveContext: true,
      liveContextStatus: "paused",
      lastCompletedAt: t0,
      lastCompletedApp: "Safari",
      currentFrontmostApp: "Cursor",
      nowMs: t0 + 300_000,
    }),
  ).toEqual({ action: "continue", reason: "paused_or_running" });

  // 3. Rapid follow-up in same app (10s) -> continues
  expect(
    decideTaskRouting({
      prompt: "找张三发个明天见",
      hasActiveLiveContext: true,
      liveContextStatus: "idle",
      lastCompletedAt: t0,
      lastCompletedApp: "WeChat",
      currentFrontmostApp: "WeChat",
      nowMs: t0 + 10_000,
    }),
  ).toEqual({ action: "continue", reason: "same_app_recent" });

  // 4. App switched without follow-up cue (30s) -> cleanly slices into new task
  expect(
    decideTaskRouting({
      prompt: "帮我看下这段代码为什么报错",
      hasActiveLiveContext: true,
      liveContextStatus: "idle",
      lastCompletedAt: t0,
      lastCompletedApp: "Safari",
      currentFrontmostApp: "Cursor",
      nowMs: t0 + 30_000,
    }),
  ).toEqual({ action: "new_task", reason: "app_switched" });

  // 5. Cross-app explicit follow-up cue within 3 min ("把刚才总结的发给张三") -> continues
  expect(
    decideTaskRouting({
      prompt: "把刚才那个总结发给张三",
      hasActiveLiveContext: true,
      liveContextStatus: "idle",
      lastCompletedAt: t0,
      lastCompletedApp: "Safari",
      currentFrontmostApp: "WeChat",
      nowMs: t0 + 120_000,
    }),
  ).toEqual({ action: "continue", reason: "explicit_followup_signal" });

  // 6. Idle timeout (>90s) without explicit follow-up cue -> cleanly slices into new task
  expect(
    decideTaskRouting({
      prompt: "今天有什么科技新闻",
      hasActiveLiveContext: true,
      liveContextStatus: "idle",
      lastCompletedAt: t0,
      lastCompletedApp: "Safari",
      currentFrontmostApp: "Safari",
      nowMs: t0 + 110_000,
    }),
  ).toEqual({ action: "new_task", reason: "idle_timeout" });

  // 7. Standalone new task opener in same app after 15s cooldown -> slices into new task
  expect(
    decideTaskRouting({
      prompt: "帮我整理桌面上的截屏文件",
      hasActiveLiveContext: true,
      liveContextStatus: "idle",
      lastCompletedAt: t0,
      lastCompletedApp: "Finder",
      currentFrontmostApp: "Finder",
      nowMs: t0 + 25_000,
    }),
  ).toEqual({ action: "new_task", reason: "standalone_opener" });

  // 8. Explicit forceNewTask -> always new task
  expect(
    decideTaskRouting({
      prompt: "继续",
      hasActiveLiveContext: true,
      liveContextStatus: "idle",
      lastCompletedAt: t0,
      lastCompletedApp: "Safari",
      currentFrontmostApp: "Safari",
      nowMs: t0 + 2_000,
      forceNewTask: true,
    }),
  ).toEqual({ action: "new_task", reason: "force_new" });
});

test("working-memory echo decays cleanly, caps at 2 items, and wakes hidden HUD to Home after idle", () => {
  const t0 = 1_700_000_000_000;
  let echoes: WorkingMemoryEcho[] = [];
  echoes = upsertWorkingMemoryEcho(
    echoes,
    {
      sessionId: "s1",
      prompt: "查一下 Cloudflare Workers 免费额度",
      outcome: "每天 10 万次请求",
      app: "Safari",
      completedAt: t0,
    },
    t0,
  );
  echoes = upsertWorkingMemoryEcho(
    echoes,
    {
      sessionId: "s2",
      prompt: "打开 Figma 调整按钮圆角",
      outcome: "已调整为 8px",
      app: "Figma",
      completedAt: t0 + 60_000,
    },
    t0 + 60_000,
  );
  echoes = upsertWorkingMemoryEcho(
    echoes,
    {
      sessionId: "s3",
      prompt: "整理桌面截图",
      outcome: "已移动 12 张截图",
      app: "Finder",
      completedAt: t0 + 120_000,
    },
    t0 + 120_000,
  );

  // Bounded to latest 2 entries
  expect(echoes.map((e) => e.sessionId)).toEqual(["s3", "s2"]);

  // Section includes valid recent echoes and skips excluded current sessionId
  const section = buildWorkingMemoryEchoSection(echoes, t0 + 180_000, "s3");
  expect(section).toContain("Recent Short-Term Working Context");
  expect(section).toContain("Figma");
  expect(section).not.toContain("整理桌面截图");

  // Expired after 10 minutes TTL
  expect(buildWorkingMemoryEchoSection(echoes, t0 + 15 * 60_000)).toBe("");

  // HUD wake-to-Home rules
  expect(
    shouldReturnHomeOnWake({
      activeTab: "main",
      displayedAgentId: "s_old",
      liveContextSessionId: "s_live",
      agentStatus: "idle",
      realtimeLiveActive: false,
      realtimeLiveConnecting: false,
      lastCompletedAt: t0,
      nowMs: t0 + 5_000,
    }),
  ).toBe(true); // read-only inspected older trajectory returns to Home
  expect(
    shouldReturnHomeOnWake({
      activeTab: "main",
      displayedAgentId: "s_live",
      liveContextSessionId: "s_live",
      agentStatus: "idle",
      realtimeLiveActive: false,
      realtimeLiveConnecting: false,
      lastCompletedAt: t0,
      nowMs: t0 + 20_000,
    }),
  ).toBe(false); // just finished 20s ago -> let user inspect result
  expect(
    shouldReturnHomeOnWake({
      activeTab: "main",
      displayedAgentId: "s_live",
      liveContextSessionId: "s_live",
      agentStatus: "idle",
      realtimeLiveActive: false,
      realtimeLiveConnecting: false,
      lastCompletedAt: t0,
      nowMs: t0 + 120_000,
    }),
  ).toBe(true); // stale >90s -> return cleanly to Home
});

test("read-only trajectory inspection does not hijack subsequent startTask execution", async () => {
  resetFlowStateForTests();
  const prevAgents = agents();
  try {
    const oldSession = createAgent("昨天整理的发票任务", "control");
    closeActiveAgent();
    // Simulate read-only inspection of yesterday's trajectory
    openAgent(oldSession.id);

    // Next voice/task command starts a fresh ephemeral execution card, NOT appending onto `oldSession`
    await startTask("查看今天杭州天气");
    const refreshedOld = agents().find((a) => a.id === oldSession.id);
    expect(refreshedOld?.prompt).toBe("昨天整理的发票任务");
    expect(activeAgent()?.id).not.toBe(oldSession.id);
    expect(activeAgent()?.prompt).toBe("查看今天杭州天气");
    // Casual unpromoted run stays ephemeral until substantive desktop steps or deep deliverables occur
    expect(isSessionPersisted(activeAgent()?.id)).toBe(false);
  } finally {
    resetFlowStateForTests();
    closeActiveAgent();
    agents.set(prevAgents);
  }
});

test("lazy action persistence filters casual Q&A while promoting desktop workflows and deep deliverables", () => {
  // 1. Casual quick Q&A -> stays ephemeral (never pollutes Action Trajectories)
  expect(
    shouldPersistTaskAsAction({
      recordedStepCount: 0,
      usedSubstantiveTool: false,
      usedWebSearch: false,
      planStepCount: 0,
      turnCount: 1,
      outcomeText: "杭州今天多云，18到24度。",
    }),
  ).toBe(false);

  // 2. Desktop GUI workflow -> persisted
  expect(
    shouldPersistTaskAsAction({
      recordedStepCount: 1,
      usedSubstantiveTool: false,
      usedWebSearch: false,
      planStepCount: 0,
      turnCount: 1,
      outcomeText: "已点击发送。",
    }),
  ).toBe(true);

  // 3. Substantive non-GUI tool (run_shell / web_fetch / mcp / kb_save) -> persisted
  expect(isSubstantiveActionTool("run_shell")).toBe(true);
  expect(isSubstantiveActionTool("web_fetch")).toBe(true);
  expect(isSubstantiveActionTool("mcp__linear__create_issue")).toBe(true);
  expect(isSubstantiveActionTool("capture_screen")).toBe(false);
  expect(
    shouldPersistTaskAsAction({
      recordedStepCount: 0,
      usedSubstantiveTool: true,
      usedWebSearch: false,
      planStepCount: 0,
      turnCount: 2,
      outcomeText: "已整理 200 个文件。",
    }),
  ).toBe(true);

  // 4. Structured long research report -> persisted
  expect(
    shouldPersistTaskAsAction({
      recordedStepCount: 0,
      usedSubstantiveTool: false,
      usedWebSearch: true,
      planStepCount: 0,
      turnCount: 2,
      outcomeText:
        "1. 方案 A：零延迟本地分流，覆盖 85% 场景。\n2. 方案 B：短期工作记忆余温兜底，覆盖跨任务指代。\n3. 方案 C：高频流程自动结晶为 SKILL.md，形成完整复用闭环。",
    }),
  ).toBe(true);

  // 5. Ephemeral lifecycle -> stays out of `agents()` until explicitly promoted
  const prevAgents = agents();
  try {
    const draft = createEphemeralAgent("今天杭州天气怎么样", "control");
    expect(ephemeralSession()?.id).toBe(draft.id);
    expect(activeAgent()?.id).toBe(draft.id);
    expect(isSessionPersisted(draft.id)).toBe(false);

    const promoted = promoteEphemeralAgent(draft.id, "deep");
    expect(promoted?.actionKind).toBe("deep");
    expect(ephemeralSession()).toBe(null);
    expect(isSessionPersisted(draft.id)).toBe(true);
  } finally {
    resetFlowStateForTests();
    closeActiveAgent();
    agents.set(prevAgents);
  }

  // 6. Home reusable workflow selector prioritizes replayed workflows and excludes 0-step items
  const picked = selectHomeReusableWorkflows(
    [
      { id: "a", stepCount: 0, replayCount: 5, updatedAt: 500 },
      { id: "b", stepCount: 3, replayCount: 0, updatedAt: 400 },
      { id: "c", stepCount: 2, replayCount: 2, updatedAt: 200 },
      { id: "d", stepCount: 4, replayCount: 1, updatedAt: 300 },
    ],
    2,
  );
  expect(picked.map((x) => x.id)).toEqual(["c", "d"]);
});

test("defaults modelSlots to OpenAI strongest models and supports capability matrix & cross-provider pairing", async () => {
  const prev = settings();
  try {
    expect(DEFAULT_REALTIME_MODEL_ID).toBe("gpt-live-1.1");
    expect(DEFAULT_CONTROL_MODEL_ID).toBe("gpt-6.1-terra");
    expect(DEFAULT_BACKGROUND_MODEL_ID).toBe("gpt-6-luna");

    expect(prev.modelSlots.realtime).toEqual({
      providerId: "openai",
      model: "gpt-live-1.1",
      thinkingLevel: DEFAULT_SLOT_THINKING_LEVELS.realtime,
    });
    expect(prev.modelSlots.control).toEqual({
      providerId: "openai",
      model: "gpt-6.1-terra",
      thinkingLevel: DEFAULT_SLOT_THINKING_LEVELS.control,
    });
    expect(prev.modelSlots.background).toEqual({
      providerId: "openai",
      model: "gpt-6-luna",
      thinkingLevel: DEFAULT_SLOT_THINKING_LEVELS.background,
    });
    expect(DEFAULT_SLOT_THINKING_LEVELS).toEqual({
      realtime: "minimal",
      control: "low",
      background: "medium",
    });

    const openai = PROVIDERS.find((p) => p.id === "openai")!;
    const anthropic = PROVIDERS.find((p) => p.id === "anthropic")!;
    const gemini = PROVIDERS.find((p) => p.id === "gemini")!;
    const qwen = PROVIDERS.find((p) => p.id === "qwen")!;

    expect(evaluateProviderForRole(openai, "realtime")).toEqual({ supported: true });
    expect(evaluateProviderForRole(gemini, "realtime")).toEqual({ supported: true });
    expect(evaluateProviderForRole(qwen, "realtime")).toEqual({ supported: true });
    expect(evaluateProviderForRole(anthropic, "realtime")).toEqual({
      supported: false,
      reason: "不支持全双工",
    });

    const liveModel = openai.catalogModels.find((m) => m.id === "gpt-live-1.1")!;
    const livePrevModel = openai.catalogModels.find((m) => m.id === "gpt-live-1")!;
    const halfDuplexOpenAi = openai.catalogModels.find((m) => m.id === "gpt-realtime-2.1")!;
    const geminiDuplex = gemini.catalogModels.find((m) => m.id === "gemini-live-duplex-1")!;
    const geminiHalfDuplex = gemini.catalogModels.find((m) => m.id === "gemini-live-1")!;
    const qwenDuplex = qwen.catalogModels.find((m) => m.id === "qwen3.8-omni-flash-realtime")!;
    const qwenHalfDuplex = qwen.catalogModels.find((m) => m.id === "qwen3.5-omni-flash-realtime")!;
    const ctrlModel = openai.catalogModels.find((m) => m.id === "gpt-6.1-terra")!;
    const qwenTurbo = qwen.catalogModels.find((m) => m.id === "qwen-turbo")!;

    expect(evaluateModelForRole(openai, liveModel, "realtime").supported).toBe(true);
    expect(evaluateModelForRole(openai, livePrevModel, "realtime").supported).toBe(true);
    expect(evaluateModelForRole(openai, halfDuplexOpenAi, "realtime")).toEqual({
      supported: false,
      reason: "非全双工",
    });
    expect(evaluateModelForRole(gemini, geminiDuplex, "realtime").supported).toBe(true);
    expect(evaluateModelForRole(gemini, geminiHalfDuplex, "realtime")).toEqual({
      supported: false,
      reason: "非全双工",
    });
    expect(evaluateModelForRole(qwen, qwenDuplex, "realtime").supported).toBe(true);
    expect(evaluateModelForRole(qwen, qwenHalfDuplex, "realtime")).toEqual({
      supported: false,
      reason: "非全双工",
    });
    expect(evaluateModelForRole(openai, ctrlModel, "realtime")).toEqual({
      supported: false,
      reason: "非全双工",
    });
    expect(evaluateModelForRole(openai, liveModel, "control")).toEqual({
      supported: false,
      reason: "仅实时语音",
    });
    expect(evaluateModelForRole(qwen, qwenTurbo, "control")).toEqual({
      supported: false,
      reason: "无视觉能力",
    });
    expect(evaluateModelForRole(qwen, qwenTurbo, "background").supported).toBe(true);

    // Cross-provider slot assignment works independently
    setModelSlot("realtime", { providerId: "gemini", model: "gemini-live-duplex-1" });
    setModelSlot("control", { providerId: "anthropic", model: "claude-sonnet-5-5" });
    setModelSlot("background", { providerId: "openai", model: "gpt-6-luna" });

    expect(getRealtimeProvider().preset.id).toBe("gemini");
    expect(getRealtimeProvider().model).toBe("gemini-live-duplex-1");
    expect(getRealtimeProvider().thinkingLevel).toBe("minimal");
    expect(getControlProvider().preset.id).toBe("anthropic");
    expect(getControlProvider().model).toBe("claude-sonnet-5-5");
    expect(getControlProvider().thinkingLevel).toBe("low");
    expect(getBackgroundProvider().preset.id).toBe("openai");
    expect(getBackgroundProvider().creds.model).toBe("gpt-6-luna");
    expect(getBackgroundProvider().creds.visionEnabled).toBe(false);
    expect(getBackgroundProvider().creds.thinkingLevel).toBe("medium");

    // Independent per-slot thinking levels
    setModelSlotThinkingLevel("realtime", "low");
    setModelSlotThinkingLevel("control", "high");
    setModelSlotThinkingLevel("background", "minimal");
    expect(getRealtimeProvider().thinkingLevel).toBe("low");
    expect(getControlProvider().thinkingLevel).toBe("high");
    expect(getBackgroundProvider().creds.thinkingLevel).toBe("minimal");

    // Effective control provider falls back to realtime provider's key while preserving control thinkingLevel
    await updateActiveCredentials({ apiKey: "sk-rt-test" });
    setModelSlot("realtime", { providerId: "openai", model: "gpt-live-1.1" });
    setModelSlot("control", { providerId: "anthropic", model: "claude-sonnet-5-5" });
    const fallbackCtrl = getEffectiveControlProviderForRealtime();
    expect(fallbackCtrl.preset.id).toBe("openai");
    expect(fallbackCtrl.creds.apiKey).toBe("sk-rt-test");
    expect(fallbackCtrl.model).toBe(openai.defaultModel);
    expect(fallbackCtrl.creds.thinkingLevel).toBe("high");
  } finally {
    await saveSettings(prev);
  }
});

test("builds unified realtime session setup payloads and URLs for OpenAI, Gemini, and Qwen full-duplex", () => {
  expect(isOpenAiLiveModel("gpt-live-1.1")).toBe(true);
  expect(isOpenAiLiveModel("gpt-live-1")).toBe(true);
  expect(isOpenAiLiveModel("gpt-realtime-2.1")).toBe(false);
  expect(isQwenFullDuplexModel("qwen3.8-omni-flash-realtime")).toBe(true);
  expect(isQwenFullDuplexModel("qwen3.5-omni-flash-realtime")).toBe(false);

  const openaiPreset = PROVIDERS.find((p) => p.id === "openai")!;
  const geminiPreset = PROVIDERS.find((p) => p.id === "gemini")!;
  const qwenPreset = PROVIDERS.find((p) => p.id === "qwen")!;
  const baseCreds = {
    apiKey: "test-key",
    model: "",
    backgroundModel: "",
    realtimeModel: "",
    baseUrl: "",
    visionEnabled: true,
    thinkingLevel: "minimal" as const,
  };

  expect(resolveRealtimeUrl(openaiPreset, baseCreds, "gpt-live-1.1")).toBe(
    "wss://api.openai.com/v1/live/sessions",
  );
  expect(
    resolveRealtimeUrl(openaiPreset, { ...baseCreds, baseUrl: "https://proxy.example.com/v1" }, "gpt-live-1.1"),
  ).toBe("wss://proxy.example.com/v1/live/sessions");

  expect(resolveRealtimeUrl(geminiPreset, baseCreds, "gemini-live-duplex-1")).toBe(
    "wss://generativelanguage.googleapis.com/v1beta/interactions/live?key=test-key",
  );
  expect(
    resolveRealtimeUrl(
      geminiPreset,
      { ...baseCreds, baseUrl: "https://gemini-proxy.example.com/v1beta" },
      "gemini-live-duplex-1",
    ),
  ).toBe("wss://gemini-proxy.example.com/v1beta/interactions/live?key=test-key");

  expect(resolveRealtimeUrl(qwenPreset, baseCreds, "qwen3.8-omni-flash-realtime")).toBe(
    "wss://dashscope.aliyuncs.com/api-ws/v1/realtime?model=qwen3.8-omni-flash-realtime",
  );
  expect(
    resolveRealtimeUrl(
      qwenPreset,
      { ...baseCreds, baseUrl: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1" },
      "qwen3.8-omni-flash-realtime",
    ),
  ).toBe("wss://dashscope-intl.aliyuncs.com/api-ws/v1/realtime?model=qwen3.8-omni-flash-realtime");

  const openaiLiveSessionStart = buildRealtimeSessionSetupPayload({
    protocol: "openai-realtime",
    model: "gpt-live-1.1",
    systemPrompt: "sys",
    tools: [],
    interactionMode: "live",
    voice: "coral",
  });
  expect(openaiLiveSessionStart.type).toBe("session.start");
  const liveSess = openaiLiveSessionStart.session as Record<string, unknown>;
  expect(liveSess.model).toBe("gpt-live-1.1");
  expect((liveSess.delegation as Record<string, unknown>).type).toBe("client");
  expect(((liveSess.audio as Record<string, unknown>).format as Record<string, unknown>).rate).toBe(24000);

  expect(mapGeminiDuplexThinkingLevel("minimal")).toBe("low");
  expect(mapGeminiDuplexThinkingLevel("low")).toBe("low");
  expect(mapGeminiDuplexThinkingLevel("medium")).toBe("medium");
  expect(mapGeminiDuplexThinkingLevel("high")).toBe("high");

  const geminiDuplexSetup = buildRealtimeSessionSetupPayload({
    protocol: "gemini-live",
    model: "gemini-live-duplex-1",
    systemPrompt: "sys",
    tools: [],
    interactionMode: "live",
    thinkingLevel: "minimal",
  });
  expect(geminiDuplexSetup.event_type).toBe("interaction.create");
  expect((geminiDuplexSetup.generation_config as Record<string, unknown>).thinking_level).toBe("low");

  expect(resolveQwenRealtimeVoice("qwen3.8-omni-flash-realtime", "coral")).toBe("Tina");
  expect(resolveQwenRealtimeVoice("qwen3.5-omni-flash-realtime", "coral")).toBe("Cherry");
  expect(resolveQwenRealtimeVoice("qwen3.8-omni-flash-realtime", "longanlingxin")).toBe("longanlingxin");

  const qwenLiveSetup = buildRealtimeSessionSetupPayload({
    protocol: "qwen-realtime",
    model: "qwen3.8-omni-flash-realtime",
    systemPrompt: "sys",
    tools: [],
    interactionMode: "live",
    voice: "coral",
  });
  const qwenLiveSess = qwenLiveSetup.session as Record<string, unknown>;
  expect(qwenLiveSess.voice).toBe("Tina");
  expect((qwenLiveSess.turn_detection as Record<string, unknown>).type).toBe("semantic_vad");

  const qwenPttSetup = buildRealtimeSessionSetupPayload({
    protocol: "qwen-realtime",
    model: "qwen3.8-omni-flash-realtime",
    systemPrompt: "sys",
    tools: [],
    interactionMode: "ptt",
    voice: "coral",
  });
  expect((qwenPttSetup.session as Record<string, unknown>).turn_detection).toBeNull();

  const parsedArgsObj = extractInteractionFunctionCall({
    call_id: "call_1",
    name: "delegate_desktop_task",
    args: { instruction: "打开 Safari" },
  });
  expect(parsedArgsObj).toEqual({
    callId: "call_1",
    name: "delegate_desktop_task",
    args: { instruction: "打开 Safari" },
  });

  const parsedArgsJson = extractInteractionFunctionCall({
    id: "call_2",
    name: "delegate_desktop_task",
    arguments: '{"instruction":"点击设置"}',
  });
  expect(parsedArgsJson).toEqual({
    callId: "call_2",
    name: "delegate_desktop_task",
    args: { instruction: "点击设置" },
  });

  const parsedStepStart = extractInteractionFunctionCall({
    event_type: "step.start",
    step: {
      type: "function_call",
      call_id: "call_3",
      name: "delegate_desktop_task",
      arguments: { instruction: "打开终端" },
    },
  });
  expect(parsedStepStart).toEqual({
    callId: "call_3",
    name: "delegate_desktop_task",
    args: { instruction: "打开终端" },
  });

  const openaiPtt = buildRealtimeSessionSetupPayload({
    protocol: "openai-realtime",
    model: "gpt-realtime-2.1",
    systemPrompt: "sys",
    tools: [],
    interactionMode: "ptt",
    voice: "coral",
  });
  expect(openaiPtt.type).toBe("session.update");
  const openaiPttSession = openaiPtt.session as Record<string, unknown>;
  expect(openaiPttSession.voice).toBe("coral");
  expect(openaiPttSession.turn_detection).toBeNull();

  const openaiLive = buildRealtimeSessionSetupPayload({
    protocol: "openai-realtime",
    model: "gpt-realtime-2.1",
    systemPrompt: "sys",
    tools: [],
    interactionMode: "live",
    voice: "marin",
  });
  const openaiLiveSession = openaiLive.session as Record<string, unknown>;
  expect(openaiLiveSession.voice).toBe("marin");
  expect((openaiLiveSession.turn_detection as Record<string, unknown>).type).toBe("server_vad");

  const geminiPtt = buildRealtimeSessionSetupPayload({
    protocol: "gemini-live",
    model: "gemini-live-1",
    systemPrompt: "sys",
    tools: [],
    interactionMode: "ptt",
  });
  const geminiSetup = geminiPtt.setup as Record<string, unknown>;
  const rtInputCfg = geminiSetup.realtimeInputConfig as Record<string, unknown>;
  expect((rtInputCfg.automaticActivityDetection as Record<string, unknown>).disabled).toBe(true);
});

test("Halo Board tools & enhanced clipboard/shell schemas are exposed", () => {
  const controlTools = getToolsForMode("control", true, false);
  const controlNames = new Set(controlTools.map((t) => t.name));
  expect(controlNames.has("board_present")).toBe(true);
  expect(controlNames.has("board_annotate")).toBe(true);
  expect(controlNames.has("board_control")).toBe(true);

  const hybridTools = getToolsForMode("realtime", true, true);
  const hybridNames = new Set(hybridTools.map((t) => t.name));
  expect(hybridNames.has("board_present")).toBe(true);
  expect(hybridNames.has("board_annotate")).toBe(true);
  expect(hybridNames.has("board_control")).toBe(true);

  const clipTool = controlTools.find((t) => t.name === "clipboard_write");
  expect(clipTool).toBeTruthy();
  const clipProps = (clipTool?.parameters as Record<string, unknown>).properties as Record<string, unknown>;
  expect(Boolean(clipProps.image_path)).toBe(true);
  expect(Boolean(clipProps.file_paths)).toBe(true);

  const shellTool = controlTools.find((t) => t.name === "run_shell");
  const shellProps = (shellTool?.parameters as Record<string, unknown>).properties as Record<string, unknown>;
  expect(Boolean(shellProps.timeout_ms)).toBe(true);
});

test("Halo Board state engine infers layouts, presents items, annotates, and builds context", async () => {
  setBoardNativeIoEnabledForTests(false);
  resetBoardStateForTests();

  expect(inferBoardItemKindFromPath("/tmp/a.png")).toBe("image");
  expect(inferBoardItemKindFromPath("/tmp/clip.mp4")).toBe("video");
  expect(inferBoardItemKindFromPath("/tmp/doc.pdf")).toBe("file");
  expect(inferBoardItemKindFromPath("/tmp/notes.md")).toBe("markdown");
  expect(inferBoardItemKindFromPath("/tmp/main.ts")).toBe("code");

  expect(clampBoardSize(100, 9999)).toEqual({ width: 340, height: 820 });

  expect(
    resolveEffectiveBoardLayout([{ id: "1", kind: "message", text: "你好" }], "auto"),
  ).toBe("compact");
  expect(
    resolveEffectiveBoardLayout(
      [
        { id: "1", kind: "image", path: "/a.png" },
        { id: "2", kind: "image", path: "/b.png" },
      ],
      "auto",
    ),
  ).toBe("compare");
  expect(
    resolveEffectiveBoardLayout(
      [
        { id: "1", kind: "image", path: "/a.png" },
        { id: "2", kind: "video", path: "/b.mp4" },
        { id: "3", kind: "message", text: "说明" },
      ],
      "auto",
    ),
  ).toBe("bento");

  const sz = computeIdealBoardSize([{ id: "1", kind: "message", text: "短消息" }], "compact");
  expect(sz.width).toBeGreaterThanOrEqual(340);
  expect(sz.height).toBeGreaterThanOrEqual(200);

  const p1 = await presentOnBoard({
    title: "设计对比",
    items: [
      { id: "img-a", kind: "image", path: "/tmp/a.png", title: "方案 A" },
      { id: "img-b", kind: "image", path: "/tmp/b.png", title: "方案 B" },
    ],
  });
  expect(p1.ok).toBe(true);
  expect(p1.layout).toBe("compare");
  expect(boardOpen()).toBe(true);
  expect(boardItems().length).toBe(2);

  const p2 = await presentOnBoard({
    mode: "append",
    items: [{ id: "note-1", kind: "message", text: "重点看配色" }],
  });
  expect(p2.count).toBe(3);

  const ann = annotateOnBoard({
    targetItemId: "img-a",
    kind: "circle",
    region: { x: 0.5, y: 0.4, w: 0.3, h: 0.25 },
    label: "这里细节更好",
    step: 1,
    spotlight: true,
    flyCursor: false,
  });
  expect(ann.ok).toBe(true);
  expect(boardAnnotations().length).toBe(1);
  expect(boardSpotlightId()).toBe("img-a");

  const ctx = buildBoardContextSummary();
  expect(ctx.includes("img-a")).toBe(true);
  expect(ctx.includes("active_annotations=1")).toBe(true);

  controlBoard({ action: "remove_item", itemId: "img-a" });
  expect(boardItems().length).toBe(2);
  expect(boardAnnotations().length).toBe(0);
  expect(boardSpotlightId()).toBeNull();

  controlBoard({ action: "clear" });
  expect(boardItems().length).toBe(0);
  controlBoard({ action: "hide" });
  expect(boardOpen()).toBe(false);

  resetBoardStateForTests();
});

test("Halo Board WebView HTML is self-contained and includes bridge & annotation layer", () => {
  const html = buildBoardWebViewHtml();
  expect(html.includes("window.nsh.postMessage")).toBe(true);
  expect(html.includes("ann-layer")).toBe(true);
  expect(html.includes('sandbox", "allow-scripts"') || html.includes("sandbox")).toBe(true);
  expect(html.includes("https://")).toBe(false);
});

test("RealtimeActionCoordinator enforces single-track preemption, stale-result gating, steering, and shared context", () => {
  const coord = new RealtimeActionCoordinator();
  coord.recordTranscript("user", "帮我打开浏览器查一下天气");
  coord.recordTranscript("assistant", "好，我马上帮你打开浏览器查天气。");

  const t1 = coord.beginTask("call_1", "打开 Safari 并搜索上海天气");
  expect(coord.isBusy()).toBe(true);
  expect(coord.isCurrent(t1.genId)).toBe(true);
  expect(t1.signal.aborted).toBe(false);

  // Pushing a live steer queues it only for the active generation
  expect(coord.pushSteer("顺便把明天也看一下")).toBe(true);
  expect(coord.consumeSteers(t1.genId)).toEqual(["顺便把明天也看一下"]);
  expect(coord.consumeSteers(t1.genId)).toEqual([]);

  // Preemption aborts t1 and rejects stale completion from t1
  const t2 = coord.beginTask("call_2", "改查北京天气");
  expect(t1.signal.aborted).toBe(true);
  expect(coord.isCurrent(t1.genId)).toBe(false);
  expect(coord.isCurrent(t2.genId)).toBe(true);

  const staleFinish = coord.finishTask(t1.genId, {
    instruction: "打开 Safari 并搜索上海天气",
    summary: "旧任务结果",
    ok: true,
    stepsExecuted: 2,
  });
  expect(staleFinish.accepted).toBe(false);
  expect(coord.isBusy()).toBe(true);

  const validFinish = coord.finishTask(t2.genId, {
    instruction: "改查北京天气",
    summary: "已打开 Safari 并显示北京天气",
    ok: true,
    stepsExecuted: 3,
    frontmostApp: "Safari",
  });
  expect(validFinish.accepted).toBe(true);
  expect(coord.isBusy()).toBe(false);

  const ctx = coord.buildDelegationContext("把结果截图发到微信");
  expect(ctx.includes("把结果截图发到微信")).toBe(true);
  expect(ctx.includes("改查北京天气")).toBe(true);
  expect(ctx.includes("已打开 Safari 并显示北京天气")).toBe(true);
  expect(ctx.includes("帮我打开浏览器查一下天气")).toBe(true);

  // Aborting active task gates subsequent finishTask
  const t3 = coord.beginTask("call_3", "打开微信");
  const aborted = coord.abortActive("user_stop");
  expect(aborted.aborted).toBe(true);
  expect(t3.signal.aborted).toBe(true);
  expect(coord.isBusy()).toBe(false);
  expect(
    coord.finishTask(t3.genId, {
      instruction: "打开微信",
      summary: "已完成",
      ok: true,
      stepsExecuted: 1,
    }).accepted,
  ).toBe(false);
});

test("isLiveActionCancelIntent matches short stop/cancel commands and ignores longer task instructions", () => {
  expect(isLiveActionCancelIntent("停")).toBe(true);
  expect(isLiveActionCancelIntent("停一下！")).toBe(true);
  expect(isLiveActionCancelIntent("别点了")).toBe(true);
  expect(isLiveActionCancelIntent("先别动")).toBe(true);
  expect(isLiveActionCancelIntent("算了吧")).toBe(true);
  expect(isLiveActionCancelIntent("stop it")).toBe(true);
  expect(isLiveActionCancelIntent("Cancel")).toBe(true);

  expect(isLiveActionCancelIntent("帮我取消订阅这个频道")).toBe(false);
  expect(isLiveActionCancelIntent("点击停止录制按钮")).toBe(false);
  expect(isLiveActionCancelIntent("把音乐暂停一下")).toBe(false);
  expect(isLiveActionCancelIntent("stop the background music app")).toBe(false);
});

test("Full-duplex protocol helpers align OpenAI, Gemini, and Qwen", () => {
  expect(isFullDuplexRealtimeModel("openai-realtime", "gpt-live-1.1")).toBe(true);
  expect(isFullDuplexRealtimeModel("openai-realtime", "gpt-realtime-2.1")).toBe(false);
  expect(isFullDuplexRealtimeModel("gemini-live", "gemini-live-duplex-1")).toBe(true);
  expect(isFullDuplexRealtimeModel("gemini-live", "gemini-live-1")).toBe(false);
  expect(isFullDuplexRealtimeModel("qwen-realtime", "qwen3.8-omni-flash-realtime")).toBe(true);
  expect(isFullDuplexRealtimeModel("qwen-realtime", "qwen3.5-omni-flash-realtime")).toBe(false);

  const gemPayload = buildGeminiInteractionFunctionResultPayload({
    callId: "call_99",
    name: "delegate_desktop_task",
    content: JSON.stringify({ ok: true, stepsExecuted: 2, summary: "已点击发送" }),
    ok: true,
    updatedScreenContext: "Frontmost app: WeChat | Window: 聊天",
  });
  expect(gemPayload.event_type).toBe("function_result");
  expect(gemPayload.call_id).toBe("call_99");
  expect(gemPayload.is_error).toBe(false);
  const gemResult = gemPayload.result as Record<string, unknown>;
  expect(gemResult.summary).toBe("已点击发送");
  expect(gemResult.screen_context).toBe("Frontmost app: WeChat | Window: 聊天");

  const gemErrPayload = buildGeminiInteractionFunctionResultPayload({
    callId: "call_100",
    name: "open_app",
    content: "raw error text",
    ok: false,
  });
  expect(gemErrPayload.is_error).toBe(true);
  expect((gemErrPayload.result as Record<string, unknown>).output).toBe("raw error text");

  const openAiInstr = buildOpenAiDelegationInstruction({
    rawPrompt: "",
    currentTranscript: "帮我把屏幕右上角关闭",
    lastUtterance: "刚才那个",
    recentTurns: ["用户: 打开设置", "助手: 好的"],
  });
  expect(openAiInstr.includes("帮我把屏幕右上角关闭")).toBe(true);
  expect(openAiInstr.includes("打开设置")).toBe(true);
});

test("buildLiveRealtimeSystemPrompt enforces action-first and anti-hallucination rules", () => {
  const openAiPrompt = buildLiveRealtimeSystemPrompt(true, "gpt-6.1-terra", "", true, false);
  expect(openAiPrompt.includes("ACT-FIRST")).toBe(true);
  expect(openAiPrompt.includes("HONESTY")).toBe(true);
  expect(openAiPrompt.includes("LIVE SCREEN PERCEPTION IS ALREADY ACTIVE")).toBe(true);
  expect(openAiPrompt.includes("Never claim an action is finished")).toBe(true);

  const directHybridPrompt = buildLiveRealtimeSystemPrompt(true, "gemini-4-hydrogen", "", false, true);
  expect(directHybridPrompt.includes("LIVE SCREEN SHARE IS ALREADY ACTIVE")).toBe(true);
  expect(directHybridPrompt.includes("DIRECT INSTANT CONTROL")).toBe(true);
  expect(directHybridPrompt.includes("mouse_click")).toBe(true);
  expect(directHybridPrompt.includes("delegate_desktop_task")).toBe(true);
  expect(directHybridPrompt.includes("AFTER the tool returns")).toBe(true);

  const nonVisionHybridPrompt = buildLiveRealtimeSystemPrompt(true, "gemini-4-hydrogen", "", false, false);
  expect(nonVisionHybridPrompt.includes("delegate_desktop_task")).toBe(true);
  expect(nonVisionHybridPrompt.includes("LIVE SCREEN SHARE IS ALREADY ACTIVE")).toBe(true);
});

test("Realtime native-vision exposes L1 direct mouse/keyboard tools and static-screen video heartbeat", () => {
  const visionHybrid = getToolsForMode("realtime", true, true);
  const visionNames = new Set(visionHybrid.map((t) => t.name));
  expect(visionNames.has("delegate_desktop_task")).toBe(true);
  expect(visionNames.has("mouse_click")).toBe(true);
  expect(visionNames.has("mouse_move")).toBe(true);
  expect(visionNames.has("mouse_scroll")).toBe(true);
  expect(visionNames.has("keyboard_type")).toBe(true);
  expect(visionNames.has("keyboard_hotkey")).toBe(true);

  const nonVisionHybrid = getToolsForMode("realtime", false, true);
  const nonVisionNames = new Set(nonVisionHybrid.map((t) => t.name));
  expect(nonVisionNames.has("delegate_desktop_task")).toBe(true);
  expect(nonVisionNames.has("mouse_click")).toBe(false);

  const now = 100_000;
  expect(
    shouldRefreshStaticVideoFrame({
      reason: "init",
      nowMs: now,
      lastVideoUploadedAt: now - 100,
      recordingActive: false,
    }),
  ).toBe(true);
  expect(
    shouldRefreshStaticVideoFrame({
      reason: "tool_after",
      nowMs: now,
      lastVideoUploadedAt: now - 100,
      recordingActive: false,
    }),
  ).toBe(true);
  expect(
    shouldRefreshStaticVideoFrame({
      reason: "speech",
      nowMs: now,
      lastVideoUploadedAt: now - 500,
      recordingActive: false,
    }),
  ).toBe(false);
  expect(
    shouldRefreshStaticVideoFrame({
      reason: "speech",
      nowMs: now,
      lastVideoUploadedAt: now - 1200,
      recordingActive: false,
    }),
  ).toBe(true);
  expect(
    shouldRefreshStaticVideoFrame({
      reason: "periodic",
      nowMs: now,
      lastVideoUploadedAt: now - 4200,
      recordingActive: false,
    }),
  ).toBe(true);
  expect(
    shouldRefreshStaticVideoFrame({
      reason: "periodic",
      nowMs: now,
      lastVideoUploadedAt: now - 4200,
      recordingActive: true,
    }),
  ).toBe(false);
  expect(
    shouldRefreshStaticVideoFrame({
      reason: "periodic",
      nowMs: now,
      lastVideoUploadedAt: now - 6200,
      recordingActive: true,
    }),
  ).toBe(true);
});
