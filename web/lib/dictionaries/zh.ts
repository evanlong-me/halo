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
      "开源、本地优先的 macOS 14+ 桌面智能助手。实时看屏、离线语音、屏幕标注、只读笔记库与 20+ 模型直连，数据全留在你的 Mac。",
    ogAlt: "Halo 开源本地优先的 Mac 桌面智能助手",
  },
  nav: {
    modes: "体验",
    showcase: "桌面",
    architecture: "特性",
    localFirst: "本地优先",
    models: "模型",
    github: "GitHub",
  },
  hero: {
    headline: "你的 Mac，一句话接管",
    subheadline:
      "开源、本地优先的 macOS 桌面助手。实时看屏、离线语音，用你自己的模型直接操作电脑。",
    githubCta: "在 GitHub 查看",
    meta: "macOS 14+ · Apple Silicon · MIT",
  },
  modesSection: {
    heading: "两种方式，同一位助手",
    body: "按住说话直接执行，或打开实时通话边看边聊。",
    controlTab: "按住说话",
    realtimeTab: "实时通话",
    controlTitle: "交代一句，直接办完",
    controlDesc: "兼顾零等待极速执行与平滑可见光标，顺着当前输入法自然打字。",
    controlPoints: [
      "批量点击与输入流畅衔接，屏幕同步浮现简洁结果便签",
      "支持屏幕画圈、箭头、高亮，以及带轻重变化的弧线笔触",
      "完成后简要汇总，常用流程一键重跑或存为复用技能",
    ],
    realtimeTitle: "边看屏边通话，随时插话",
    realtimeDesc: "外放不开耳机也能自然对讲，接入任意模型都能实时聊。",
    realtimePoints: [
      "持续感知窗口变化，切窗后自然收口旧话并清除过期标注",
      "离线识别中英与方言，自带回声消除，随时插话或改口",
      "看屏、说话与操作保持同一节拍，被打断时顺滑停手",
    ],
    guardCaption: "Esc 停手 · 移动鼠标即暂停 · 敏感操作先确认",
  },
  showcaseSection: {
    heading: "真正替你在桌面上干活",
    body: "原生 macOS 悬浮界面，把高效执行、视觉指引与随时可控融为一体。",
    previewAlt: "Halo macOS 悬浮窗界面",
    tabs: [
      {
        id: "dualSpeed",
        tab: "双速协作",
        title: "在极速执行与实时通话间自由切换",
        description:
          "右上角一键切换执行与语音。赶进度时零等待高效完成；想边看边聊时，眼手嘴共享同一节拍。",
        highlights: [
          {
            label: "极速执行",
            detail: "合并相邻点击与打字，跳过播报等待，同步浮现简洁结果便签。",
          },
          {
            label: "实时通话",
            detail: "持续看屏保持眼手嘴合拍，切窗时句末自然收口。",
          },
          {
            label: "跟随画面节奏",
            detail: "页面加载或动画进行时稍等一拍，落点更稳。",
          },
        ],
      },
      {
        id: "visualCraft",
        tab: "屏幕指路",
        title: "直接圈注指路，也能在画板里作画",
        description:
          "可在任意应用上方画圈、下划线、箭头和写字指引；打开 Freeform、Excalidraw 或 Figma 时，会用流畅弧线笔触真实绘制。",
        highlights: [
          {
            label: "透传屏幕标注",
            detail: "圆圈、箭头、高亮与文字便签浮于屏幕上方，不挡点击。",
          },
          {
            label: "自然弧线笔触",
            detail: "按轻、中、重层次落笔，画出流畅曲线而非生硬折线。",
          },
          {
            label: "一次手势扫图",
            detail: "流畅拖扫时间轴与滚动长页面，减少反复等待。",
          },
        ],
      },
      {
        id: "safetyNet",
        tab: "随时掌控",
        title: "操作前校验画面，随时把控制权还给你",
        description:
          "每一次敏感动作前都会确认当前窗口，高风险操作弹出独立确认窗，轻动鼠标或按 Esc 即可立刻暂停。",
        highlights: [
          {
            label: "操作前画面校验",
            detail: "点击前瞬间核对当前窗口，画面切换时立刻停手。",
          },
          {
            label: "敏感操作确认",
            detail: "涉及系统修改或高风险命令时，弹窗确认后再执行。",
          },
          {
            label: "动鼠标即接管",
            detail: "随时接管鼠标或按 Esc 暂停，当前进度完整保留。",
          },
        ],
      },
      {
        id: "everydayReady",
        tab: "日常就绪",
        title: "把每天用到的 Mac 细节一次做好",
        description:
          "跨 Mac 同步、原生代理与热更新全部内置，不装浏览器插件，打开就能用。",
        highlights: [
          {
            label: "WebDAV 跨机同步",
            detail: "多台 Mac 同步设置、工具与记忆，支持自动脱敏密钥。",
          },
          {
            label: "原生网络与代理",
            detail: "支持跟随系统、直连、HTTP 与 SOCKS5 代理，并支持 HTTP/3 与测速。",
          },
          {
            label: "签名热更新",
            detail: "轻量验证更新，无需反复重装完整安装包。",
          },
        ],
      },
    ],
  },
  bentoSection: {
    heading: "细节扎实，处处顺手",
    body: "从底层视觉到轨迹回放、联网搜索与隐私边界，为长期在 Mac 上使用而设计。",
    tiles: [
      {
        id: "liveVision",
        category: "实时视觉",
        title: "持续看屏，切窗即停",
        description:
          "持续感知当前屏幕与窗口变化，加载未稳时自动等待，切窗瞬间停说旧话并清除旧标注。",
        details: ["毫秒级画面校验", "多屏精准映射"],
        span: "7",
      },
      {
        id: "canvasSketch",
        category: "屏幕表达",
        title: "画圈指路，也能作画",
        description:
          "在任意窗口上方手绘标注与渐进便签；在画板应用里自然切换弧线笔触，支持拖扫时间轴。",
        details: ["透传标注层", "轻中重弧线笔触"],
        span: "5",
      },
      {
        id: "proactive",
        category: "恰到好处",
        title: "懂事提醒，适时安静",
        description:
          "打开瞬间给出贴合当下的快捷建议；复制报错或长外文时悄悄准备草稿，忽略后自动降低打扰。",
        details: ["零消耗建议", "智能静默冷却"],
        span: "5",
      },
      {
        id: "routingReplay",
        category: "双脑与回放",
        title: "主副搭配，一键重跑",
        description:
          "可搭配轻快小模型负责画面判断与插话识别，响应更快更省额度；支持轨迹检索、用量统计与一键重跑。",
        details: ["快判搭档", "万级轨迹检索与回放"],
        span: "7",
      },
      {
        id: "connectivity",
        category: "搜索与同步",
        title: "多引擎搜索、同步与代理",
        description:
          "内置 Exa、Tavily、Bocha、SearXNG 等搜索预设，支持 WebDAV 跨机同步、原生代理与签名热更新。",
        details: ["5 种搜索预设", "WebDAV 脱敏同步"],
        span: "6",
      },
      {
        id: "privacyVault",
        category: "隐私边界",
        title: "仅 4 项权限，本机加密",
        description:
          "密钥与订阅凭证保存在 macOS 本机加密保险箱，直连官方模型，不经过中转服务器。",
        details: [],
        span: "6",
      },
    ],
    permissionsCaption: "辅助功能 · 屏幕录制 · 麦克风 · 自动化",
  },
  localFirstSection: {
    heading: "本地优先，数据全归你",
    body: "不绑云端账号，不锁私有格式。记忆、笔记、技能与密钥全留在你的 Mac。",
    tabs: [
      {
        id: "memory",
        tab: "记忆与习惯",
        title: "越用越懂你，每条都能打开看",
        subtitle:
          "称呼、偏好与日常日志以纯文本留在本机。纠正或接管鼠标后，经验会自动记录并锁定。",
        bullets: [
          "手动添加与纠错经验自动上锁，整理时不误删",
          "闲置整理前先留快照，随时可撤回恢复",
        ],
        pathLabel: "存在你电脑里的记忆",
        tree: [
          { path: "SOUL.md 与个人资料", note: "称呼、语气与协作边界" },
          { path: "长期记忆与日志", note: "进行中事项与每日脉络", tag: "已加锁" },
          { path: "纠错与接管经验", note: "改口或接管后沉淀", tag: "已加锁" },
          { path: "归档快照与恢复", note: "整理前留档，随时回退" },
        ],
        footerNote: "纯文本存储 · 可编辑、可备份、可同步",
      },
      {
        id: "knowledge",
        tab: "个人知识库",
        title: "自动整理笔记，只读挂载资料夹",
        subtitle:
          "调研结果自动整理为本地专题笔记，你现有的 Obsidian 或 Markdown 文件夹按只读接入。",
        bullets: [
          "原笔记库严格只读，只检索引用不修改原文件",
          "搭配 Exa、Tavily、Bocha、SearXNG 按需查证",
        ],
        pathLabel: "你的本地知识库",
        tree: [
          { path: "知识总目录", note: "自动分类、清晰好找" },
          { path: "专题编译笔记", note: "联网调研后自动归并" },
          { path: "临时网页剪藏", note: "30 天后自动归档" },
          { path: "Obsidian / Markdown", note: "只查资料、不改动", tag: "只读" },
        ],
        footerNote: "全留在本机硬盘 · 兼容 Obsidian",
      },
      {
        id: "ecosystem",
        tab: "技能与扩展",
        title: "复用已有技能，工具一键导入",
        subtitle:
          "自动发现电脑里现有的 .agents、Claude 与 Codex 技能，并支持标准 MCP 授权与本地服务池。",
        bullets: [
          "重复流程自动沉淀成技能，按需加载更省额度",
          "一键导入 Claude Desktop、Cursor 与 Antigravity 配置",
        ],
        pathLabel: "自动发现与导入",
        tree: [
          { path: "通用 .agents 技能", note: "开放可移植格式" },
          { path: "Claude / Codex 技能", note: "自动识别、直接复用", tag: "复用" },
          { path: "MCP OAuth 与 stdio", note: "标准授权与持久进程池", tag: "标准" },
          { path: "Claude Desktop · Cursor", note: "扩展配置一键导入", tag: "一键" },
        ],
        footerNote: "开放标准 · 一次配置，多款工具共用",
      },
      {
        id: "voice",
        tab: "语音与隐私",
        title: "双离线引擎可选，录音不出机",
        subtitle:
          "按需下载极速流式识别或 Qwen3 多语言方言识别，搭配本地人声播报与抗回声通话。",
        bullets: [
          "按需选择极速识别（约 239 MB）或 Qwen3 多语言识别",
          "可直连 Ollama 本地模型，语音与推理全程离线",
        ],
        pathLabel: "你的隐私边界",
        tree: [
          { path: "极速流式识别", note: "低延迟本地转写", tag: "离线" },
          { path: "Qwen3 多语言识别", note: "中英与方言精准识别", tag: "离线" },
          { path: "Qwen3-TTS 播报", note: "多音色可选，外放可插话" },
          { path: "本机加密保险箱", note: "仅这台 Mac 可解开", tag: "加密" },
        ],
        footerNote: "按需下载 · 录音与密钥全留本机",
      },
    ],
  },
  modelsSection: {
    heading: "20+ 模型与订阅，直接连上",
    body: "支持 ChatGPT 与 Copilot 订阅登录、官方直连、聚合网关和本机离线模型。",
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
    body: "MIT 协议开源，原生适配 macOS 14+ 与 Apple Silicon。",
  },
  footer: {
    note: "开源、本地优先的 macOS 桌面智能助手。",
  },
};
