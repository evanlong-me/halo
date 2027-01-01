export interface LocalFirstTab {
  id: "memory" | "knowledge" | "ecosystem" | "voice";
  tab: string;
  title: string;
  subtitle: string;
  bullets: string[];
  pathLabel: string;
  tree: Array<{ path: string; note: string; tag?: string }>;
  footerNote: string;
}

export interface ShowcaseTab {
  id: "dualSpeed" | "visualCraft" | "safetyNet" | "everydayReady";
  tab: string;
  title: string;
  description: string;
  highlights: Array<{ label: string; detail: string }>;
  footnote: string;
}

export interface BentoTile {
  id:
    | "liveVision"
    | "canvasSketch"
    | "proactive"
    | "routingReplay"
    | "connectivity"
    | "privacyVault";
  category: string;
  title: string;
  description: string;
  details: string[];
  span: "7" | "5" | "6";
}

export interface Dictionary {
  meta: {
    defaultTitle: string;
    defaultDescription: string;
    ogAlt: string;
  };
  nav: {
    modes: string;
    showcase: string;
    architecture: string;
    localFirst: string;
    models: string;
    github: string;
  };
  hero: {
    headline: string;
    subheadline: string;
    githubCta: string;
    meta: string;
  };
  modesSection: {
    heading: string;
    body: string;
    controlTab: string;
    realtimeTab: string;
    controlTitle: string;
    controlDesc: string;
    controlPoints: string[];
    realtimeTitle: string;
    realtimeDesc: string;
    realtimePoints: string[];
    guardCaption: string;
  };
  showcaseSection: {
    heading: string;
    body: string;
    previewCaption: string;
    previewAlt: string;
    tabs: ShowcaseTab[];
  };
  bentoSection: {
    heading: string;
    body: string;
    tiles: BentoTile[];
    permissionsCaption: string;
  };
  localFirstSection: {
    heading: string;
    body: string;
    tabs: LocalFirstTab[];
  };
  modelsSection: {
    heading: string;
    body: string;
    allGroup: string;
    directGroup: string;
    gatewayGroup: string;
    localGroup: string;
    capabilitiesLabel: string;
    modelChoiceLabel: string;
    connectionLabel: string;
    privacyNote: string;
  };
  closingSection: {
    heading: string;
    body: string;
  };
  footer: {
    note: string;
  };
}

export const zh: Dictionary = {
  meta: {
    defaultTitle: "Halo · 开源本地优先的 Mac 桌面智能助手",
    defaultDescription:
      "开源、本地优先的 macOS 14+ 桌面智能助手。双速执行与实时通话、5fps 实时看屏、手绘标注与 4D 笔触、离线双引擎语音、中英双语界面、WebDAV 同步与 20+ 模型直连。",
    ogAlt: "Halo 开源本地优先的 Mac 桌面智能助手",
  },
  nav: {
    modes: "体验",
    showcase: "实景",
    architecture: "特性",
    localFirst: "本地优先",
    models: "模型",
    github: "GitHub",
  },
  hero: {
    headline: "你的 Mac，一句话接管",
    subheadline:
      "开源、本地优先的 macOS 桌面助手。双速执行、实时看屏、离线语音与 20+ 模型直连，数据全留在你的 Mac。",
    githubCta: "在 GitHub 查看",
    meta: "MIT · macOS 14+ · Apple Silicon · 中英双语",
  },
  modesSection: {
    heading: "两种方式，同一位助手",
    body: "按住说话或极速执行，也能直接实时通话边聊边做；看屏、说话与动手始终合拍。",
    controlTab: "按住说话",
    realtimeTab: "实时通话",
    controlTitle: "交代一句，直接帮你办完",
    controlDesc: "可切换零等待极速执行与平滑可见光标，跟着当前输入法顺滑打字。",
    controlPoints: [
      "极速模式下批量点击与打字零播报等待，屏幕同步浮现渐进式毛玻璃便签",
      "支持直接屏幕画圈、箭头、高亮、进度条拖扫，以及 4D 轻重笔触真实作画",
      "办完自动汇总结果，常用多步流程一键重跑或自动沉淀成可复用技能",
    ],
    realtimeTitle: "边看屏边通话，随时插话",
    realtimeDesc: "依托 5fps 实时视频流与抗回声对讲，外放不开耳机也能流畅聊。",
    realtimePoints: [
      "实时感知画面与窗口突变，切窗瞬间句末自然收口并自动清掉过期标注",
      "离线双引擎识别中英与方言，自带回声消除，随时插话、改口或叫停",
      "边看边说边动手共享同一节拍，被打断时顺滑停手、不硬掐也不抢话",
    ],
    guardCaption: "⎋ 随时停手 · 移动鼠标自动暂停 · 敏感指令弹窗确认",
  },
  showcaseSection: {
    heading: "不只是能聊天，真正在桌面上干活",
    body: "从原生悬浮窗、手绘批注到多机同步与网络代理，把桌面助手该有的细节做扎实。",
    previewCaption: "Halo v0.1.72 真实 macOS 截图 · 内置中英文双语界面",
    previewAlt: "Halo v0.1.72 macOS 原生英文悬浮窗界面截图",
    tabs: [
      {
        id: "dualSpeed",
        tab: "双速模式",
        title: "既能极速执行，也能边聊边做",
        description:
          "右上角一键切换 Run 与 Voice。需要快速办完任务时走零等待极速通道；想边看边聊时切到语音模式，眼、手、嘴共享同一套自然节拍。",
        highlights: [
          {
            label: "Run 极速执行",
            detail: "零播报等待，连续点击与输入顺滑合并，屏幕同步浮现渐进式结果便签。",
          },
          {
            label: "Voice 眼手嘴同步",
            detail: "依托持久化 5fps 实时视频流，切窗或画面变化时句末自然收口，不念旧话。",
          },
          {
            label: "自动适应加载节奏",
            detail: "网页重绘或动画进行中自动多等一拍落稳，避免对着半渲染画面抢话或误判。",
          },
        ],
        footnote: "支持菜单栏常驻与全局热键呼出，不装任何浏览器插件。",
      },
      {
        id: "visualCraft",
        tab: "手绘与 4D 笔触",
        title: "在屏幕上圈注指路，在画板里真实作画",
        description:
          "不想让助手代点时，它可以直接在你的屏幕上画圈、下划线、箭头和分步文字笔记；进入 Freeform、Excalidraw 或 Figma 等画布时，还会用带压感的弧线笔触作画。",
        highlights: [
          {
            label: "不挡点击的屏幕标注",
            detail: "支持圆圈、方框、箭头、高亮、下划线与逐段写字，透传点击且温柔淡出。",
          },
          {
            label: "4D 轻重笔触作画",
            detail: "用轻笔起稿、中笔勾线、重笔定骨的连续曲线运笔，告别生硬直线折角。",
          },
          {
            label: "一次手势连贯扫图",
            detail: "支持拖扫时间轴、滚动浏览长页面与多点探查，边滑边看省去反复截图等待。",
          },
        ],
        footnote: "标注层在窗口切换后会自动清理，不留过期残影。",
      },
      {
        id: "safetyNet",
        tab: "三层安全防护",
        title: "随时接管，绝不盲点或越权操作",
        description:
          "把控制权完整留给人。操作前毫秒级核对画面基线，敏感命令弹出独立确认窗，任何时候动一下鼠标或按 Esc 都能立刻停下来。",
        highlights: [
          {
            label: "操作前视觉刹停",
            detail: "点击、拖拽或输入前以毫秒级校验实时流画面，发现意外切窗立刻停手同步。",
          },
          {
            label: "敏感操作确认窗",
            detail: "遇到高风险系统命令或危险路径时弹出独立 Action Guard 确认，拒绝静默执行。",
          },
          {
            label: "物理接管优先",
            detail: "移动鼠标或按下 Esc 立即暂停当前步骤并保留进度，可随时接着继续。",
          },
        ],
        footnote: "仅需辅助功能、录屏、麦克风与自动化 4 项 macOS 权限。",
      },
      {
        id: "everydayReady",
        tab: "双语与多机同步",
        title: "为每天真用 Mac 的人打磨好细节",
        description:
          "原生中英双语界面即时切换、跨 Mac WebDAV 配置同步、原生 HTTP/3 与代理分流、签名热更新与标准 MCP OAuth 2.1，开箱即用不折腾。",
        highlights: [
          {
            label: "原生中英双语",
            detail: "跟随系统或一键在中文与 English 之间即时切换，菜单、提示与快捷指令同步更新。",
          },
          {
            label: "WebDAV 跨机同步",
            detail: "多台 Mac 同步设置、MCP 与记忆，支持自动脱敏密钥，避免敏感信息上云。",
          },
          {
            label: "HTTP/3 与代理分流",
            detail: "原生 NSURLSession 支持跟随系统、直连与 HTTP/SOCKS5 代理，并支持签名热更新。",
          },
        ],
        footnote: "更新包与签名校验全程公开透明，无任何中转遥测。",
      },
    ],
  },
  bentoSection: {
    heading: "细节扎实，处处顺手",
    body: "从底层视频流到轨迹索引、搜索预设与隐私边界，每一块都为长期在 Mac 上使用而打磨。",
    tiles: [
      {
        id: "liveVision",
        category: "实时视觉",
        title: "持续看屏，切窗立刻停手",
        description:
          "基于持久化 5fps ScreenCaptureKit 视频流感知画面，非按次离散截屏。加载未稳时自动等待，外部切窗立即收口旧话并清除旧标注。",
        details: ["毫秒级视觉脉搏校验", "动态落稳防误判", "多屏坐标精准映射"],
        span: "7",
      },
      {
        id: "canvasSketch",
        category: "屏幕表达",
        title: "能画圈写字，也能拖扫时间轴",
        description:
          "支持在屏幕任意位置手绘圆圈、箭头、高亮与渐进式便签；在画板应用中自动切入弧线 4D 笔触，支持滚动扫图与滑块拖扫。",
        details: ["透传标注层", "轻中重弧线运笔"],
        span: "5",
      },
      {
        id: "proactive",
        category: "克制主动",
        title: "贴合当下，绝不刷屏打扰",
        description:
          "呼出瞬间零模型消耗给出 3 条上下文快捷指令；复制报错堆栈、长外文或深夜久坐时悄悄准备草稿，忽略两次自动拉长冷却。",
        details: ["30ms 零消耗建议", "2h / 12h 静默预算"],
        span: "5",
      },
      {
        id: "routingReplay",
        category: "双脑与轨迹",
        title: "主副搭配，万条轨迹秒查重跑",
        description:
          "主力大模型之外可搭配轻快判断模型盯画面与听插话，响应更快更省额度；内置万级轨迹索引与 Token 消耗记录，常用流程一键重跑并自动沉淀技能。",
        details: ["Gemini Decision · Jev · GPT-6 Luna", "Token 统计与回放", "自动沉淀技能"],
        span: "7",
      },
      {
        id: "connectivity",
        category: "联网与同步",
        title: "多引擎搜索、代理与热更新齐备",
        description:
          "内置 Smart Search、Exa、Tavily、Bocha 与 SearXNG 搜索预设；支持 WebDAV 跨机同步、原生 HTTP/3 与 SOCKS5/HTTP 代理，以及签名 OTA 热更新。",
        details: ["5 种搜索预设", "WebDAV 自动脱敏", "签名热更新"],
        span: "6",
      },
      {
        id: "privacyVault",
        category: "隐私与权限",
        title: "仅 4 项权限，密钥仅本机可解",
        description:
          "所有 API Key、OAuth 订阅令牌与 WebDAV 密码均由 macOS 本机加密保险箱保管，直连官方模型与服务，不经任何中转服务器。",
        details: [],
        span: "6",
      },
    ],
    permissionsCaption: "辅助功能 · 屏幕录制 · 麦克风 · 自动化",
  },
  localFirstSection: {
    heading: "本地优先，数据全归你",
    body: "不绑云端账号，不锁私有格式。记忆、笔记、技能、轨迹与密钥全留在自己的 Mac 上。",
    tabs: [
      {
        id: "memory",
        tab: "记忆与习惯",
        title: "越用越懂你，每一条都能打开看",
        subtitle:
          "称呼、偏好、SOUL 风格与日常日志以纯文本留在本机。纠正它或接管鼠标，它都会默默记下经验并锁定。",
        bullets: [
          "手动添加与纠错经验自动上锁，整理时绝不误删",
          "Auto-Dream 闲置时先合并备份再精简，随时可撤回恢复",
        ],
        pathLabel: "存在你电脑里的记忆",
        tree: [
          { path: "SOUL.md 与个人资料", note: "称呼、语气与协作边界" },
          { path: "日常长期记忆与日志", note: "进行中事项与每日脉络", tag: "已加锁" },
          { path: "纠错与接管经验", note: "改口或接管后自动沉淀", tag: "已加锁" },
          { path: "归档快照与恢复", note: "整理前留档，随时回退" },
        ],
        footerNote: "纯文本存储 · 可备份、可编辑、可随 WebDAV 跨机同步",
      },
      {
        id: "knowledge",
        tab: "个人知识库",
        title: "自动整理专题笔记，只读挂载资料夹",
        subtitle:
          "联网调研结果自动编译成本地专题笔记；你现有的 Obsidian 或 Markdown 文件夹可按严格只读接入。",
        bullets: [
          "原笔记库严格只读，只检索引用绝不修改原文件",
          "内置 Smart Search / Exa / Tavily / Bocha / SearXNG 按需查证",
        ],
        pathLabel: "你的本地知识库",
        tree: [
          { path: "知识总目录", note: "自动分类、清晰好找" },
          { path: "专题编译笔记", note: "联网查证后自动归并整理" },
          { path: "临时网页剪藏", note: "30 天后自动移入冷归档" },
          { path: "Obsidian / 文稿库", note: "只查资料、绝不改动", tag: "只读" },
        ],
        footerNote: "全留在本机硬盘 · 无缝兼容 Obsidian 与纯 Markdown",
      },
      {
        id: "ecosystem",
        tab: "技能与扩展",
        title: "自动认出已有技能，MCP 授权开箱即用",
        subtitle:
          "发现电脑里现有的 .agents、Claude 与 Codex 技能，并完整支持标准 MCP OAuth 2.1 (PKCE) 与本地 stdio 服务池。",
        bullets: [
          "高频成功轨迹自动沉淀成可复用技能，按需加载不浪费额度",
          "一键扫描导入 Claude Desktop、Cursor 与 Antigravity 的工具配置",
        ],
        pathLabel: "自动发现与导入",
        tree: [
          { path: "通用 .agents 技能", note: "兼容开放技能标准" },
          { path: "Claude / Codex 技能", note: "自动识别、直接复用", tag: "免迁移" },
          { path: "MCP OAuth 2.1 + stdio", note: "标准 PKCE 授权与持久进程池", tag: "标准" },
          { path: "Claude Desktop · Cursor", note: "已有扩展配置一键导入", tag: "一键" },
        ],
        footerNote: "开放标准 · 一次配置，多款工具共用",
      },
      {
        id: "voice",
        tab: "语音与隐私",
        title: "双离线引擎可选，录音与密钥不出机",
        subtitle:
          "极速流式识别与 Qwen3 多语言方言识别按需下载，配合 Qwen3-TTS 本地人声播报与抗回声通话，敏感内容可全程离线。",
        bullets: [
          "支持极速流式识别（约 239MB）与 Qwen3 多语言方言识别按需选装",
          "可直连 Ollama 等本地免费模型，从语音到推理完全不出你的 Mac",
        ],
        pathLabel: "你的隐私边界",
        tree: [
          { path: "极速流式识别", note: "约 239MB · 低延迟本地转写", tag: "离线" },
          { path: "Qwen3 多语言与方言识别", note: "中英与方言 · 精准离线", tag: "离线" },
          { path: "Qwen3-TTS 播报与抗回声", note: "多音色按需下载，外放可插话" },
          { path: "本机加密保险箱", note: "密钥与令牌仅这台 Mac 可解", tag: "加密" },
        ],
        footerNote: "绝不强制预下载 · 录音与密钥全留本机",
      },
    ],
  },
  modelsSection: {
    heading: "20+ 模型与订阅，直接连上",
    body: "支持 ChatGPT / Copilot 订阅直连、各大模型官方接口与多模型网关，也能连本机免费模型。",
    allGroup: "全部",
    directGroup: "官方直连",
    gatewayGroup: "聚合网关",
    localGroup: "本地离线",
    capabilitiesLabel: "能做什么",
    modelChoiceLabel: "可选模型",
    connectionLabel: "怎么连",
    privacyNote: "密钥与账号凭证只在这台 Mac 上加密保管，直连官方，不经过任何中转。",
  },
  closingSection: {
    heading: "开源，留在本机",
    body: "MIT 协议开源，原生适配 macOS 14+ 与 Apple Silicon，支持中英双语。",
  },
  footer: {
    note: "开源、本地优先的 macOS 桌面智能助手。",
  },
};
