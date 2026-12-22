import type { WaitlistWorkflow } from "../waitlist-db.ts";

export interface LocalFirstTab {
  id: "memory" | "knowledge" | "ecosystem" | "voice";
  tab: string;
  title: string;
  subtitle: string;
  bullets: string[];
  pathLabel: string;
  tree: Array<{ path: string; note: string; badge?: string }>;
  footerNote: string;
}

export interface Dictionary {
  meta: {
    defaultTitle: string;
    defaultDescription: string;
    ogAlt: string;
  };
  nav: {
    modes: string;
    architecture: string;
    localFirst: string;
    models: string;
    joinWaitlist: string;
    seedPass: string;
  };
  hero: {
    headline: string;
    subheadline: string;
    emailPlaceholder: string;
    submitLabel: string;
    submittingLabel: string;
    earlyBirdTitle: string;
    earlyBirdRemaining: (filled: number, remaining: number) => string;
    earlyBirdFull: (total: number) => string;
    platformNote: string;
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
  bentoSection: {
    heading: string;
    body: string;
    nativeTitle: string;
    nativeDesc: string;
    safetyTitle: string;
    safetyDesc: string;
    permissionsTitle: string;
    permissionsDesc: string;
    trajectoriesTitle: string;
    trajectoriesDesc: string;
  };
  localFirstSection: {
    heading: string;
    body: string;
    tabs: LocalFirstTab[];
    pillars: Array<{
      index: string;
      title: string;
      desc: string;
    }>;
  };
  modelsSection: {
    heading: string;
    body: string;
    allGroup: string;
    globalGroup: string;
    gatewayGroup: string;
    chinaGroup: string;
    localGroup: string;
    capabilitiesLabel: string;
    modelChoiceLabel: string;
    connectionLabel: string;
    decisionNoteTitle: string;
    decisionNoteBody: string;
    privacyNote: string;
  };
  closingSection: {
    heading: string;
    body: string;
  };
  waitlist: {
    dialogTitle: string;
    dialogDesc: (email: string) => string;
    codeLabel: string;
    verifyButton: string;
    verifyingButton: string;
    resendButton: string;
    resendCountdown: (sec: number) => string;
    changeEmail: string;
    closeLabel: string;
    passTitle: (pos: string) => string;
    passEarlyBirdNote: string;
    passSubtitle: (maskedEmail: string) => string;
    profilePrompt: string;
    workflowLabel: string;
    providerLabel: string;
    providerAny: string;
    saveProfile: string;
    savedProfile: string;
    leaveWaitlist: string;
    joinGroupButton: string;
    joinGroupSublabel: string;
    groupDialogTitle: string;
    groupDialogDesc: string;
    groupQrAlt: string;
    workflows: Record<WaitlistWorkflow, string>;
    errors: {
      invalidEmail: string;
      rateLimited: (sec: number) => string;
      invalidCode: string;
      expiredCode: string;
      mailUnavailable: string;
      recipientSuppressed: string;
      generic: string;
    };
  };
  footer: {
    note: string;
  };
}

export const zh: Dictionary = {
  meta: {
    defaultTitle: "Halo · 本地优先的 Mac 桌面智能助手",
    defaultDescription:
      "原生适配 macOS 14+。5fps 实时视频流同步看屏操控、离线中英方言语音、本地 Markdown 记忆与 Obsidian 知识库、Skills 与 MCP 一键互通、硬件加密保险箱直连 20+ 主流模型与订阅。",
    ogAlt: "Halo 本地优先的 Mac 桌面智能助手",
  },
  nav: {
    modes: "使用方式",
    architecture: "原生架构",
    localFirst: "本地优先",
    models: "模型与订阅",
    joinWaitlist: "加入候补",
    seedPass: "已锁定席位",
  },
  hero: {
    headline: "你的 Mac，一句话接管",
    subheadline:
      "本地语音、本地记忆、本地加密保险箱。5fps 实时看屏，按住说话或实时通话，边看边办妥。",
    emailPlaceholder: "输入邮箱，预约内测资格",
    submitLabel: "加入候补",
    submittingLabel: "发送中…",
    earlyBirdTitle: "优先内测 · 前 100 位赠 50% 通用折扣券",
    earlyBirdRemaining: (filled, remaining) =>
      `已预约 ${filled} / 100 · 余 ${remaining} 席`,
    earlyBirdFull: (total) => `前 100 席已满 · 共 ${total} 人候补`,
    platformNote: "macOS 14+ · 本地优先 · 零中转",
  },
  modesSection: {
    heading: "两种方式，同一位助手",
    body: "按住说话交代任务，或实时通话边聊边做；眼睛、嘴和手共享同一套节拍。",
    controlTab: "按住说话",
    realtimeTab: "实时通话",
    controlTitle: "交代一句，直接帮你办完",
    controlDesc: "Token 刚出光标已动，可见操作搭配当前输入法顺滑打字。",
    controlPoints: [
      "参数尚未吐完，光标已提前滑向目标，体感快半拍",
      "跨网页、Mac 软件、多屏与手机窗，还能画圈、压感曲线批注",
      "重复流程一键重跑，并可自动结晶为标准 SKILL.md",
    ],
    realtimeTitle: "眼手嘴合一，随时插话",
    realtimeDesc: "外放不开耳机也能流畅对讲，任意接入的模型都能实时通话。",
    realtimePoints: [
      "5fps 实时视频流感知，切窗或跳转立刻收口旧话、清旧标注",
      "离线中英与方言识别 + WebRTC AEC3 回声消除，随时打断改口",
      "点击、填表与圈画柔和衔接，打断时约 64ms 优雅收笔抬手",
    ],
    guardCaption: "⎋ 随时停手 · 移动鼠标自动暂停 · 零盲点保护",
  },
  bentoSection: {
    heading: "原生工程感，轻盈也可靠",
    body: "常驻菜单栏，不装浏览器插件；每一拍都看得见、收得住、可回滚。",
    nativeTitle: "5fps 实时视频流，眼管嘴也管手",
    nativeDesc:
      "告别离散截屏与卡顿盲点。零编码视觉脉搏毫秒级察觉切窗、弹窗与加载动画：画面一变自动刹停并同步新帧，不在半渲染页面上抢话。",
    safetyTitle: "克制的主动感知，从不打扰",
    safetyDesc:
      "点开瞬间读取前台应用与剪贴板上下文，给出 3 条贴合当下的建议；复制报错或长外语时静默预备草稿，严守静默预算与冷却退避。",
    permissionsTitle: "4 项系统权限，硬件加密保险箱",
    permissionsDesc:
      "不装浏览器插件；API 密钥与订阅凭证经本机硬件绑定 AES-256 + HMAC 加密保管，自动更新完整保留全部系统权限。",
    trajectoriesTitle: "双脑分流、清晰用量、一键重跑",
    trajectoriesDesc:
      "可挂载独立高速决策模型负责视觉核验与插话判断；主脑与决策用量分列透明记录，常用轨迹一点即重跑。",
  },
  localFirstSection: {
    heading: "本地优先，越用越懂你",
    body: "不绑云端账号、不锁私有格式。你的记忆、知识、技能与凭证全留在自己的 Mac 上，用任意编辑器都能打开查看。",
    tabs: [
      {
        id: "memory",
        tab: "记忆与人格",
        title: "纯 Markdown 透明记忆，纠错即成长",
        subtitle:
          "身份画像、偏好习惯、进行中事项与对话日记全部落在本地目录，可用任意编辑器查看与修改；你每次改口或接管鼠标，Halo 都会悄悄沉淀为受保护的「经验教训」。",
        bullets: [
          "按时间衰减 × 重要度 × 相关度混合召回，不撑爆上下文",
          "置顶、手动录入与经验教训自带代码级保护锁，后台绝不误删",
          "电脑闲置时自动「无损蒸馏」：先浓缩规则，再归档原文，支持一键回滚",
        ],
        pathLabel: "本地目录结构",
        tree: [
          { path: "~/.halo/memory/PROFILE.md", note: "常驻称呼、角色与沟通偏好" },
          { path: "~/.halo/memory/SOUL.md", note: "陪伴性格与行为边界" },
          { path: "~/.halo/memory/MEMORY.md", note: "六类结构化长期记忆", badge: "保护锁" },
          { path: "~/.halo/memory/evolution.log.json", note: "自进化记录与一键回滚" },
          { path: "~/.halo/archive/memory/", note: "历史快照与无损归档" },
        ],
        footerNote: "纯文本 Markdown · 随时可备份、可编辑、可带走",
      },
      {
        id: "knowledge",
        tab: "知识库挂载",
        title: "内置个人 Wiki，也能只读挂载 Obsidian",
        subtitle:
          "Halo 会把高价值调研与长结果增量整理为本地专题笔记；你现有的 Obsidian Vault 或文稿文件夹可按「只读模式」直接挂载检索。",
        bullets: [
          "自动维护 _index.md 双链目录，Obsidian 或任意编辑器无缝共读",
          "外部知识库严格只读，Halo 只做检索参考，永不擅自改写原文件",
          "零 Prompt 膨胀：平时仅按关键词快速召回相关片段，省下大量 Token",
        ],
        pathLabel: "双轨知识库",
        tree: [
          { path: "~/.halo/knowledge/_index.md", note: "人类可读双链总目录" },
          { path: "~/.halo/knowledge/notes/*.md", note: "自动合并的专题笔记" },
          { path: "~/.halo/knowledge/raw/", note: "临时摘录（30 天自动归档）" },
          { path: "~/Documents/Obsidian Vault/", note: "外部个人知识库", badge: "严格只读" },
        ],
        footerNote: "数据留在本机磁盘 · 兼容 Obsidian 双链生态",
      },
      {
        id: "ecosystem",
        tab: "技能与 MCP",
        title: "无缝兼容开放标准，现有工具一键搬家",
        subtitle:
          "不需要为 Halo 重新配置一遍环境。自动发现本机已有的 Agent Skills，并一键扫描导入 Claude Desktop、Cursor 等工具的 MCP 配置。",
        bullets: [
          "兼容 agentskills.io 标准 SKILL.md，渐进式按需加载，平时零冗余",
          "常用复杂轨迹自动结晶为 ~/.halo/skills/auto-*/SKILL.md，复用更稳",
          "原生支持远程 HTTP/SSE 与本机常驻 stdio MCP（npx / uvx / python）",
        ],
        pathLabel: "自动发现与导入",
        tree: [
          { path: "~/.agents/skills/", note: "通用开放技能目录" },
          { path: "~/.claude/skills/ · ~/.codex/skills/", note: "自动识别已有技能", badge: "免迁" },
          { path: "Claude Desktop · Claude Code", note: "一键导入 mcpServers" },
          { path: "Cursor · Antigravity", note: "一键导入 mcpServers", badge: "一键" },
          { path: "~/.halo/mcp.json", note: "标准 JSON 配置文件" },
        ],
        footerNote: "开放协议 · 一次配置，跨工具复用",
      },
      {
        id: "voice",
        tab: "语音与保险箱",
        title: "录音不出本机，密钥硬件绑定加密",
        subtitle:
          "语音识别与合成全部按需下载至本机运行，搭配纯 Rust CoreAudio 音频栈；全部 API Key 与订阅凭证经本机硬件特征派生密钥加密保存。",
        bullets: [
          "Qwen3-ASR 0.6B 纯 C + Apple Accelerate，中英与方言离线识别",
          "Qwen3-TTS 1.7B MLX 24kHz 无损播报，国内/海外多节点并发按需下载",
          "AES-256-CBC + HMAC-SHA256 加密保险箱，直连官方零中转；可配 Ollama 全离线",
        ],
        pathLabel: "本机隐私边界",
        tree: [
          { path: "halo-qwen-asr (0.6B)", note: "纯 C 离线识别 · 录音不出机", badge: "离线" },
          { path: "Qwen3-TTS (1.7B MLX)", note: "24kHz 本机自然播报" },
          { path: "WebRTC AEC3 + CoreAudio", note: "纯 Rust 实时回声消除" },
          { path: "HLV1 Vault (AES-256 + HMAC)", note: "硬件绑定加密保险箱", badge: "加密" },
          { path: "127.0.0.1:11434/v1", note: "Ollama / LM Studio 免密钥直连" },
        ],
        footerNote: "模型绝不强制预下载 · 全部音频与密钥留在本机",
      },
    ],
    pillars: [
      {
        index: "01",
        title: "不锁死任何平台",
        desc: "记忆、Wiki、技能与配置均为纯 Markdown 与标准 JSON，卸载或换机都能完整带走。",
      },
      {
        index: "02",
        title: "默认克制且可回滚",
        desc: "保护锁守住重要经验与外部笔记；每次自动蒸馏与技能更新均先留快照，随时一键恢复。",
      },
      {
        index: "03",
        title: "真正直连与离线可用",
        desc: "无云端代理服务器；配合本地 Ollama 与离线语音，敏感文档与内部操作完全留在内网与本机。",
      },
    ],
  },
  modelsSection: {
    heading: "20+ 模型、订阅与套餐直连",
    body: "不止 API 密钥——原生支持 ChatGPT / Copilot 订阅登录、OpenCode 等多模型网关，以及国内主流 Coding / Token Plan。",
    allGroup: "全部",
    globalGroup: "海外直连",
    gatewayGroup: "订阅与网关",
    chinaGroup: "国内套餐",
    localGroup: "本地离线",
    capabilitiesLabel: "支持能力",
    modelChoiceLabel: "模型选择",
    connectionLabel: "连接与授权",
    decisionNoteTitle: "独立决策模型槽位（可选）",
    decisionNoteBody:
      "在主力大模型之外，单独挂载一颗低延迟、低成本快模型（如 TypeSafe Jev、Gemini Decision、DeepSeek Flash、GPT-6 Luna、Haiku 等），负责动作后视觉校验、插话意图判断与车道分流——体感更快，Token 更省。",
    privacyNote: "凭证经本机硬件绑定加密保险箱存储，直连服务商，零中转。",
  },
  closingSection: {
    heading: "预约优先内测",
    body: "按序发放 macOS 内测资格；前 100 位赠 50% 通用折扣券，永不过期。",
  },
  waitlist: {
    dialogTitle: "验证邮箱以锁定席位",
    dialogDesc: (email) => `我们已向 ${email} 发送了 6 位数字验证码，请查收并在下方输入。`,
    codeLabel: "6 位验证码",
    verifyButton: "确认加入候补",
    verifyingButton: "验证中…",
    resendButton: "重新发送",
    resendCountdown: (sec) => `${sec} 秒后可重发`,
    changeEmail: "更换邮箱",
    closeLabel: "关闭",
    passTitle: (pos) => `已锁定优先内测 ${pos}`,
    passEarlyBirdNote: "前 100 位专属 · 50% 通用折扣券（永不过期）已发送至邮箱",
    passSubtitle: (maskedEmail) => `已验证 ${maskedEmail}，将按顺序优先发放内测版。`,
    profilePrompt: "补充你的常用场景与模型（可选），帮助我们优先适配：",
    workflowLabel: "主要使用场景",
    providerLabel: "常用模型服务",
    providerAny: "暂不指定",
    saveProfile: "保存偏好",
    savedProfile: "偏好已更新",
    leaveWaitlist: "退出候补",
    joinGroupButton: "加入用户群",
    joinGroupSublabel: "微信扫码",
    groupDialogTitle: "Halo 内测用户群",
    groupDialogDesc: "微信扫码加入，获取内测动态与交流。",
    groupQrAlt: "Halo 内测用户微信群二维码",
    workflows: {
      general: "日常效率与桌面整理",
      dev: "开发辅助与日常批处理",
      research: "信息检索与屏幕总结",
      automation: "跨应用重复流程代办",
      design: "设计与运营协作",
    },
    errors: {
      invalidEmail: "请输入有效的邮箱地址。",
      rateLimited: (sec) => `发送过于频繁，请在 ${sec} 秒后重试。`,
      invalidCode: "验证码不正确，请核对后重新输入。",
      expiredCode: "验证码已过期或尝试次数过多，请重新获取。",
      mailUnavailable: "邮件服务暂不可用，请稍后再试。",
      recipientSuppressed:
        "该邮箱因历史退信或拒收暂时无法投递，请更换其他邮箱或联系 mail@evanlong.me 解除抑制。",
      generic: "请求未能完成，请稍后重试。",
    },
  },
  footer: {
    note: "Halo · 本地优先的 Mac 桌面智能助手",
  },
};
