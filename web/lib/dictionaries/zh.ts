import type { WaitlistWorkflow } from "../waitlist-db.ts";

export interface Dictionary {
  meta: {
    defaultTitle: string;
    defaultDescription: string;
    ogAlt: string;
  };
  nav: {
    modes: string;
    architecture: string;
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
  modelsSection: {
    heading: string;
    body: string;
    globalGroup: string;
    chinaGroup: string;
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
      generic: string;
    };
  };
  footer: {
    note: string;
  };
}

export const zh: Dictionary = {
  meta: {
    defaultTitle: "Halo · 你的 Mac 桌面智能助手",
    defaultDescription:
      "顺手、省心的 Mac 桌面助手。按住开口交代任务，或一键实时通话，边看屏边办妥。前 100 位加入候补赠 50% 通用折扣券。",
    ogAlt: "Halo 你的 Mac 桌面智能助手",
  },
  nav: {
    modes: "使用方式",
    architecture: "核心体验",
    models: "模型接入",
    joinWaitlist: "加入候补",
    seedPass: "已锁定席位",
  },
  hero: {
    headline: "你的 Mac，一句话接管",
    subheadline: "按住开口交代任务，或一键实时通话，边看屏边办妥。",
    emailPlaceholder: "输入邮箱，预约内测资格",
    submitLabel: "加入候补",
    submittingLabel: "发送中…",
    earlyBirdTitle: "优先内测 · 前 100 位赠 50% 通用折扣券",
    earlyBirdRemaining: (filled, remaining) =>
      `已预约 ${filled} / 100 · 余 ${remaining} 席`,
    earlyBirdFull: (total) => `前 100 席已满 · 共 ${total} 人候补`,
    platformNote: "macOS 14+ · 自带密钥",
  },
  modesSection: {
    heading: "两种说话方式，同一位助手",
    body: "按住说话利落办妥，或开启实时通话边聊边做。",
    controlTab: "按住说话",
    realtimeTab: "实时通话",
    controlTitle: "交代一句，亲手点完或画圈指路",
    controlDesc: "可见光标自然操作，支持用你的当前输入法直接打字。",
    controlPoints: [
      "独立模拟光标，零延迟丝滑响应，跨软件、多屏与手机窗都能点",
      "支持中英与方言语音，问「在哪」时画柔和圆圈指路",
      "办完自动播报摘要，留存步骤与用量，常用流程一键重跑",
    ],
    realtimeTitle: "边看屏边通话，边聊边动手",
    realtimeDesc: "按一下热键自然开聊，任意接入的模型都能实时对话。",
    realtimePoints: [
      "实时看懂当前画面，开口就答，支持多地方言与自然音色",
      "边操作边对话，随时插话、改口或叫停，节奏归你",
      "需要点击、填表、画圈或铺开小黑板讲解时，自动衔接",
    ],
    guardCaption: "⎋ 随时停手 · 支持开启移动鼠标自动暂停",
  },
  bentoSection: {
    heading: "轻盈顺手，随时可控",
    body: "常驻菜单栏，用完即隐。",
    nativeTitle: "屏幕看得见，就能帮你点、帮你讲",
    nativeDesc:
      "不装插件，网页、软件、多屏与桌面手机窗全覆盖；梳理对比时，自动铺开浮窗小黑板画圈讲清。",
    safetyTitle: "懂方言、记得住，不打扰地帮一把",
    safetyDesc:
      "本地离线语音听懂中英与多地方言；沉淀你的长期记忆与个人知识库，悄悄备好快捷建议，绝不抢焦点。",
    permissionsTitle: "仅 4 项基础权限，升级免重授",
    permissionsDesc:
      "不装浏览器插件，支持按需扩展常用工具与本地资料；自动更新保留全部系统权限，无需反复授权。",
    trajectoriesTitle: "用量心里有数，教一次一键重跑",
    trajectoriesDesc:
      "清晰记录每次任务的步骤、耗时与用量，支持结果朗读，报税填表等重复事下次一点就跑。",
  },
  modelsSection: {
    heading: "直连主流模型",
    body: "不绑订阅，填入自己的密钥即可，所有平台均支持看屏操作与实时通话。",
    globalGroup: "海外模型",
    chinaGroup: "国内模型",
    localGroup: "本地运行",
    capabilitiesLabel: "支持能力",
    modelChoiceLabel: "模型选择",
    connectionLabel: "连接方式",
    privacyNote: "密钥仅存本机，直连所选服务商，无中转。",
  },
  closingSection: {
    heading: "预约优先内测",
    body: "按序发放 macOS 内测资格；前 100 位随邮件获赠 50% 通用折扣券，永不过期。",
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
      generic: "请求未能完成，请稍后重试。",
    },
  },
  footer: {
    note: "Halo · 你的 Mac 桌面智能助手",
  },
};
