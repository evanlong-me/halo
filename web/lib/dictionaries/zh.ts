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
    guideTab: string;
    realtimeTab: string;
    controlTitle: string;
    controlDesc: string;
    controlPoints: string[];
    guideTitle: string;
    guideDesc: string;
    guidePoints: string[];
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
      "更快、更省 Token 的原生 Mac 桌面助手。加入候补优先获取 macOS 内测资格，前 100 位随邮件获赠一次性、永不过期的 50% 折扣券。",
    ogAlt: "Halo 你的 Mac 桌面智能助手",
  },
  nav: {
    modes: "三模式",
    architecture: "核心体验",
    models: "模型接入",
    joinWaitlist: "加入候补",
    seedPass: "已锁定席位",
  },
  hero: {
    headline: "你的 Mac，一句话接管",
    subheadline:
      "极速响应，大幅省 Token。按住右 Option 说话，替你操控、对话或画圈指路。",
    emailPlaceholder: "输入邮箱，预约内测资格",
    submitLabel: "加入候补",
    submittingLabel: "发送中…",
    earlyBirdTitle: "优先内测资格 · 前 100 位赠 50% 永不过期折扣券",
    earlyBirdRemaining: (filled, remaining) =>
      `已报名 ${filled} / 100 · 剩余 ${remaining} 席`,
    earlyBirdFull: (total) => `前 100 席早鸟已满 · 当前共 ${total} 人候补`,
    platformNote: "macOS 14+ · 极速省 Token · 自带密钥",
    shortcutHint: "按住右 Option 说话 · Ctrl+Space 呼出",
  },
  modesSection: {
    heading: "更快，也更省 Token",
    body: "告别反复截图等待，三种方式按需切换。",
    controlTab: "接管模式",
    guideTab: "引导模式",
    realtimeTab: "实时极速",
    controlTitle: "键鼠协同，跑通即留存",
    controlDesc: "跨网页与本地应用自然操作，跑通步骤下次一键复用。",
    controlPoints: [
      "自然点击、滚动与中文录入",
      "常用流程自动留存，一键重跑",
      "动鼠标或按 Esc 即停，敏感步暂停",
    ],
    guideTitle: "只画光环，键鼠全归你",
    guideDesc: "只用柔和光环指路，不碰你的鼠标和键盘。",
    guidePoints: [
      "零点击、零干扰，完全由你操作",
      "光环穿透点击，不遮挡按钮",
      "随你的每一步实时更新指引",
    ],
    realtimeTitle: "免截图直达，或流畅实时看屏",
    realtimeDesc: "常规操作免截图秒响，复杂画面流畅实时跟进。",
    realtimePoints: [
      "免截图极速：不传画面精准操作，大幅省 Token",
      "流畅看屏：实时跟进画面，告别截图卡顿",
      "自然语音：边聊边做，随时插话打断",
    ],
    guardCaption: "动一下鼠标立刻暂停 · 按 Esc 随时停止",
  },
  bentoSection: {
    heading: "轻盈顺手，随时可控",
    body: "常驻菜单栏，仅需 4 项基础授权，用完即隐。",
    nativeTitle: "极速响应，大幅省 Token",
    nativeDesc: "常规操作免截图秒完成，复杂画面流畅跟进。",
    safetyTitle: "右 Option 说话，动鼠标即停",
    safetyDesc: "随时按住开口，支持实时与离线中英语音；轻动鼠标即停。",
    permissionsTitle: "仅 4 项授权，全应用通吃",
    permissionsDesc: "免装浏览器插件，网页与本地软件全覆盖。",
    trajectoriesTitle: "长任务不断线，步骤一键复用",
    trajectoriesDesc: "聊再久也不忘前文，跑通步骤留存本机一键重放。",
  },
  modelsSection: {
    heading: "直连你常用的模型",
    body: "不绑订阅，填入自己的密钥即可直连。",
    globalGroup: "海外模型",
    chinaGroup: "国内模型",
    localGroup: "本地运行",
    protocolLabel: "兼容方式",
    capabilitiesLabel: "支持能力",
    modelChoiceLabel: "模型选择",
    endpointLabel: "官方地址",
    privacyNote: "密钥仅存本机，请求直发所选服务商，无第三方中转。",
  },
  closingSection: {
    heading: "预约优先内测资格",
    body: "按批次优先发放 macOS 内测版；前 100 位加入后将随邮件获赠一次性、永不过期的 50% 折扣券。",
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
    passTitle: (pos) => `已锁定优先内测资格 ${pos}`,
    passEarlyBirdNote: "前 100 位专属 · 一次性 50% 折扣券（永不过期）已随邮件发送",
    passSubtitle: (maskedEmail) => `已验证邮箱 ${maskedEmail}，我们将按候补顺序优先发送内测安装包。`,
    profilePrompt: "补充你的常用场景与模型（可选），帮助我们优先适配：",
    workflowLabel: "主要使用场景",
    providerLabel: "常用模型服务",
    providerAny: "暂不指定",
    saveProfile: "保存偏好",
    savedProfile: "偏好已更新",
    leaveWaitlist: "退出候补",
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
    note: "Halo · 更快、更省 Token 的原生 Mac 桌面智能助手",
  },
};
