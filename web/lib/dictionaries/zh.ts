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
      "原生适配 macOS 14+。录音、记忆、笔记和密钥全留在你的 Mac：实时看屏边聊边办、离线听懂中英与方言、只读连接现有笔记库、一键导入常用工具，直连 20+ 主流模型与订阅。",
    ogAlt: "Halo 本地优先的 Mac 桌面智能助手",
  },
  nav: {
    modes: "使用方式",
    architecture: "核心体验",
    localFirst: "本地优先",
    models: "模型",
    joinWaitlist: "加入候补",
    seedPass: "已锁定席位",
  },
  hero: {
    headline: "你的 Mac，一句话接管",
    subheadline:
      "录音、记忆与密钥都留在你的 Mac。实时看屏，按住说话或直接开聊，说着就把事办好。",
    emailPlaceholder: "输入邮箱，预约内测资格",
    submitLabel: "加入候补",
    submittingLabel: "发送中…",
    earlyBirdTitle: "优先内测 · 前 100 位赠 50% 通用折扣券",
    earlyBirdRemaining: (filled, remaining) =>
      `已预约 ${filled} / 100 · 余 ${remaining} 席`,
    earlyBirdFull: (total) => `前 100 席已满 · 共 ${total} 人候补`,
    platformNote: "macOS 14+ · 本地优先 · 直连不中转",
  },
  modesSection: {
    heading: "两种方式，同一位助手",
    body: "按住说话交代任务，或实时通话边聊边做；看屏、说话和动手始终合拍。",
    controlTab: "按住说话",
    realtimeTab: "实时通话",
    controlTitle: "交代一句，直接帮你办完",
    controlDesc: "可见光标操作，跟着你的当前输入法顺滑打字。",
    controlPoints: [
      "边想边移光标，落点快半拍，操作过程看得清清楚楚",
      "覆盖网页、Mac 软件、多屏与手机窗，还能自然画圈写字指路",
      "办完自动播报结果，重复流程一键重跑或整理成常用技能",
    ],
    realtimeTitle: "边看屏边通话，随时插话",
    realtimeDesc: "外放不开耳机也能流畅对讲，接入任意模型都能实时聊。",
    realtimePoints: [
      "实时看懂画面变化，切换窗口时自动停说旧话、清掉旧标注",
      "离线听懂中英与方言，自带回声消除，随时插话、改口或叫停",
      "点击、填表与画圈自然衔接，打断时顺滑收笔、不突兀",
    ],
    guardCaption: "⎋ 随时停手 · 移动鼠标自动暂停 · 弹窗自动避让",
  },
  bentoSection: {
    heading: "轻盈顺手，随时可控",
    body: "常驻菜单栏，不装浏览器插件；每一步都看得见、叫得停、能撤回。",
    nativeTitle: "实时看屏，画面一变不乱点",
    nativeDesc:
      "页面加载、弹出新窗或切换应用时自动等一拍再动手，不盲点也不念旧话。",
    safetyTitle: "懂事提醒，绝不刷屏",
    safetyDesc:
      "点开给出 3 条贴合当下的建议；复制报错或外文悄悄备草稿，忽略自动安静。",
    permissionsTitle: "仅 4 项权限，本机加密保管",
    permissionsDesc:
      "密钥与订阅凭证仅留在本机加密存储，直连官方，自动更新权限原样保留。",
    trajectoriesTitle: "主副搭配，一键重跑",
    trajectoriesDesc:
      "可选搭一个轻快小模型帮忙盯画面和听插话，更快更省钱，常用流程一点即跑。",
  },
  localFirstSection: {
    heading: "本地优先，数据全归你",
    body: "不绑云端账号，不锁私有格式。记忆、笔记、技能与密钥全留在自己的 Mac 上。",
    tabs: [
      {
        id: "memory",
        tab: "记忆与习惯",
        title: "越用越懂你，每一条都能打开看",
        subtitle:
          "称呼、偏好与日常事项都以纯文本留在本机。纠正它或接管鼠标，它都会默默记下经验。",
        bullets: [
          "手动添加与重要经验自动上锁，绝不误删",
          "闲置时自动精简整理，先留备份、随时撤回",
        ],
        pathLabel: "存在你电脑里的记忆",
        tree: [
          { path: "个人资料与风格", note: "称呼、偏好与语气边界" },
          { path: "日常长期记忆", note: "进行中事项与重要事实", badge: "已加锁" },
          { path: "经验与纠错笔记", note: "改口或接管后自动记下", badge: "已加锁" },
          { path: "历史备份与恢复", note: "整理前留档，随时撤回" },
        ],
        footerNote: "纯文本存储 · 随时可备份、可编辑、可带走",
      },
      {
        id: "knowledge",
        tab: "个人知识库",
        title: "自动整理笔记，只读连上你的资料夹",
        subtitle:
          "查过的资料自动理成本地专题笔记；你现有的 Obsidian 或文稿文件夹可按「只读」接入。",
        bullets: [
          "原笔记库严格只读，只查资料绝不修改",
          "按需翻出相关片段，不乱塞内容更省钱",
        ],
        pathLabel: "你的本地知识库",
        tree: [
          { path: "知识总目录", note: "自动分类、清晰好找" },
          { path: "专题总结笔记", note: "相关资料自动归并" },
          { path: "临时网页摘录", note: "30 天后自动归档" },
          { path: "现有 Obsidian / 文稿库", note: "只查资料、绝不改动", badge: "只读" },
        ],
        footerNote: "全留在本机硬盘 · 无缝兼容 Obsidian",
      },
      {
        id: "ecosystem",
        tab: "技能与工具",
        title: "常用流程存成技能，现有工具一键搬家",
        subtitle:
          "自动认出电脑里已有的技能，也能把 Claude、Cursor 等工具里配好的扩展一键导进来。",
        bullets: [
          "重复办过的事自动整理成可复用技能",
          "按需加载，不用手抄配置也不浪费额度",
        ],
        pathLabel: "自动发现与导入",
        tree: [
          { path: "通用技能目录", note: "兼容开放技能标准" },
          { path: "Claude / Codex 技能", note: "自动识别、直接复用", badge: "免迁移" },
          { path: "Claude Desktop · Cursor", note: "已有工具一键导入", badge: "一键" },
          { path: "Antigravity 工具配置", note: "已有工具一键导入", badge: "一键" },
        ],
        footerNote: "开放标准 · 一次配置，多款工具共用",
      },
      {
        id: "voice",
        tab: "语音与隐私",
        title: "录音不出电脑，密钥仅本机可解",
        subtitle:
          "离线语音按需下载，识别与播报全在本机完成。密钥与订阅凭证本机加密，不经第三方。",
        bullets: [
          "离线听懂中英与方言，外放也能随时插话",
          "可连本机免费模型，敏感内容完全不出机",
        ],
        pathLabel: "你的隐私边界",
        tree: [
          { path: "离线语音识别", note: "中英与方言 · 不出机", badge: "离线" },
          { path: "高清人声播报", note: "按需下载、自然清晰" },
          { path: "抗回声实时对讲", note: "外放也能流畅插话" },
          { path: "本机加密保险箱", note: "仅这台 Mac 可解开", badge: "加密" },
        ],
        footerNote: "绝不强制预下载 · 录音与密钥全留本机",
      },
    ],
    pillars: [
      {
        index: "01",
        title: "不锁死任何平台",
        desc: "记忆、笔记与技能都是普通文本，换电脑也能完整带走。",
      },
      {
        index: "02",
        title: "有锁、有备份",
        desc: "重要内容自动加锁；整理前留档，随时能撤回。",
      },
      {
        index: "03",
        title: "直连不中转",
        desc: "没有中间代理；配本机模型与离线语音可完全断网。",
      },
    ],
  },
  modelsSection: {
    heading: "20+ 模型与订阅，直接连上",
    body: "支持 ChatGPT / Copilot 订阅直连、聚合与国内包月套餐，也能连本机免费模型。",
    allGroup: "全部",
    globalGroup: "海外直连",
    gatewayGroup: "聚合订阅",
    chinaGroup: "国内套餐",
    localGroup: "本地离线",
    capabilitiesLabel: "能做什么",
    modelChoiceLabel: "可选模型",
    connectionLabel: "怎么连",
    decisionNoteTitle: "可选：再搭一个轻快小模型，又快又省",
    decisionNoteBody:
      "让聪明的大模型负责思考，再顺手搭一颗低延迟、低费用的小模型帮忙盯画面变化和听你插话——操作更跟手，平时用下来也更省钱。",
    privacyNote: "密钥与账号凭证只在这台 Mac 上加密保管，直连官方，不经过任何中转。",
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
