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
    shortcutHint: string;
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
    protocolLabel: string;
    capabilitiesLabel: string;
    modelChoiceLabel: string;
    endpointLabel: string;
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
    groupMobileHint: string;
    groupSaveQr: string;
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
      "更快、更省 Token 的原生 Mac 桌面助手。加入候补优先获取内测资格，前 100 位随邮件获赠一次性、永不过期的 50% 通用折扣券。",
    ogAlt: "Halo 你的 Mac 桌面智能助手",
  },
  nav: {
    modes: "双模式",
    architecture: "核心体验",
    models: "模型接入",
    joinWaitlist: "加入候补",
    seedPass: "已锁定席位",
  },
  hero: {
    headline: "你的 Mac，一句话接管",
    subheadline: "按住热键开口，操控电脑、画圈指路或实时对话。",
    emailPlaceholder: "输入邮箱，预约内测资格",
    submitLabel: "加入候补",
    submittingLabel: "发送中…",
    earlyBirdTitle: "优先内测 · 前 100 位赠 50% 通用折扣券",
    earlyBirdRemaining: (filled, remaining) =>
      `已预约 ${filled} / 100 · 余 ${remaining} 席`,
    earlyBirdFull: (total) => `前 100 席已满 · 共 ${total} 人候补`,
    platformNote: "macOS 14+ · 自带密钥",
    shortcutHint: "右 Option 说话 · Ctrl+Space 呼出",
  },
  modesSection: {
    heading: "双模式，操控与对话一体",
    body: "操控模式既能动手干活也能手绘指路；实时模式边看屏边自然通话。",
    controlTab: "操控模式",
    realtimeTab: "实时模式",
    controlTitle: "接管键鼠，也会手绘圆圈指路",
    controlDesc: "让你动手就干活，问「在哪」就画圈提示，跑通自动存轨迹。",
    controlPoints: [
      "纯键鼠操作：跨软件、多屏与桌面手机窗口都能点",
      "手绘圆圈引导：不挡点击，缓缓淡出不打扰",
      "三段式任务轨迹：需求 → 轨迹 → 语音播报，一键复用",
    ],
    realtimeTitle: "边看屏边通话，随时插话打断",
    realtimeDesc: "免反复截图等待，像坐身边的朋友一样边聊边办妥。",
    realtimePoints: [
      "无感看屏响应极快，常规操作大幅省 Token",
      "自然口语交流，随时开口或按热键打断",
      "通话中也能直接动手操作，或画圈指出位置",
    ],
    guardCaption: "动鼠标即停 · Esc 随时停止",
  },
  bentoSection: {
    heading: "轻盈顺手，随时可控",
    body: "常驻菜单栏，用完即隐。",
    nativeTitle: "屏幕看得见，就能帮你操作",
    nativeDesc: "不装插件，跨网页、本地应用、多屏与桌面里的手机窗口都能操作。",
    safetyTitle: "自定义热键开口，自然如朋友",
    safetyDesc: "默认按住右 Option 说话，支持自由录制热键与离线多音色中英语音。",
    permissionsTitle: "仅 4 项最小权限",
    permissionsDesc: "不装浏览器插件，网页与本地软件全覆盖。",
    trajectoriesTitle: "教一次，下次一键重跑",
    trajectoriesDesc: "只留干净键鼠轨迹，报税填表跑通一次即可一键重跑。",
  },
  modelsSection: {
    heading: "直连主流模型",
    body: "不绑订阅，填入自己的密钥即可。",
    globalGroup: "海外模型",
    chinaGroup: "国内模型",
    localGroup: "本地运行",
    protocolLabel: "兼容方式",
    capabilitiesLabel: "支持能力",
    modelChoiceLabel: "模型选择",
    endpointLabel: "官方地址",
    privacyNote: "密钥仅存本机，直连所选服务商，无中转。",
  },
  closingSection: {
    heading: "预约优先内测",
    body: "按序发放 macOS 内测版；前 100 位随邮件获赠 50% 通用折扣券（一次性、永不过期）。",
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
    groupDialogTitle: "加入 Halo 内测用户群",
    groupDialogDesc: "微信扫一扫下方二维码加入内测群，第一时间获取内测版本、更新动态与使用交流。",
    groupQrAlt: "Halo 内测用户微信群二维码",
    groupMobileHint: "手机端可长按识别，或保存后微信扫一扫",
    groupSaveQr: "保存二维码",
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
