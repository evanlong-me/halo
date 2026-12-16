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
    controlTitle: string;
    controlDesc: string;
    controlPoints: string[];
    guideTitle: string;
    guideDesc: string;
    guidePoints: string[];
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
    defaultModelLabel: string;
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
      "看懂你的屏幕，替你操作，或只为你指路。轻量原生 macOS 悬浮助手，自带模型密钥，前 100 位内测用户立享正式版首次 50% 优惠。",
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
    subheadline: "看懂你的屏幕，用键盘和鼠标替你操作浏览器与本地应用，或只在界面上为你指路。",
    emailPlaceholder: "输入邮箱，锁定内测席位",
    submitLabel: "加入候补",
    submittingLabel: "发送中…",
    earlyBirdTitle: "前 100 位内测用户立享正式版首次 50% 优惠",
    earlyBirdRemaining: (filled, remaining) =>
      `已报名 ${filled} / 100 · 剩余 ${remaining} 席`,
    earlyBirdFull: (total) => `前 100 席早鸟已满 · 当前共 ${total} 人候补`,
    platformNote: "macOS 14+ · 轻量原生 · 自带模型密钥",
    shortcutHint: "快捷键随时呼出",
  },
  modesSection: {
    heading: "替你操作，或只指路",
    body: "重复琐事交给 Halo 一步完成，重要设置只在屏幕上高亮指路。",
    controlTab: "接管模式",
    guideTab: "引导模式",
    controlTitle: "说清目标，键鼠协同直接办好",
    controlDesc: "跨浏览器比价填表、在本地应用代输入与整理文案、归档桌面文件，每一步流畅可见。",
    controlPoints: [
      "自然模拟鼠标点击、滚动拖拽与键盘逐段输入",
      "移动一下鼠标立刻暂停，或按 Esc 随时立即停止",
      "遇到支付与敏感确认自动停手，控制权始终在你手里",
    ],
    guideTitle: "不碰鼠标，只在屏幕上画圈指路",
    guideDesc: "面对陌生软件或敏感设置时，直接在对应按钮上浮现柔和光环与步骤提示。",
    guidePoints: [
      "只看画面不模拟任何点击，安全零干扰",
      "提示框完全不挡操作，直接点击下方按钮",
      "跟着你的节奏实时更新下一步指引",
    ],
    guardCaption: "动一下鼠标立刻暂停 · 按 Esc 随时停止",
  },
  bentoSection: {
    heading: "轻盈顺手，恰如系统原生",
    body: "常驻菜单栏，需要时瞬间出现，用完即隐，把注意力留给正在做的事。",
    nativeTitle: "随呼随到，不占空间",
    nativeDesc: "按下快捷键即刻浮现，切回工作自动隐藏，轻巧流畅不卡顿。",
    safetyTitle: "随时停手，掌控在你",
    safetyDesc: "只要你移动鼠标或轻按 Esc，Halo 立刻停下并将桌面交还给你。",
    permissionsTitle: "浏览器与本地应用通吃",
    permissionsDesc: "不依赖特定插件或接口，只要屏幕上看得到，网页、表格、笔记与系统软件都能操作。",
    trajectoriesTitle: "长任务不断线，随时续跑",
    trajectoriesDesc: "每次对话与操作轨迹自动留存，隔天回来也能接着上一步继续。",
  },
  modelsSection: {
    heading: "接入你常用的模型",
    body: "不绑订阅，无需中转。填入你自己的 API Key，即可在主流海外、国内与本地模型间自由切换。",
    globalGroup: "海外模型",
    chinaGroup: "国内模型",
    localGroup: "本地运行",
    protocolLabel: "接口类型",
    defaultModelLabel: "默认模型",
    endpointLabel: "服务地址",
    privacyNote: "你的 API Key 仅存于本机，请求直接发往所选服务商，不经过第三方服务器。",
  },
  closingSection: {
    heading: "加入首批内测体验",
    body: "内测将按批次发放。现在验证邮箱加入候补，前 100 位可享正式版首次 50% 优惠。",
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
    passTitle: (pos) => `已锁定首批内测席位 ${pos}`,
    passEarlyBirdNote: "前 100 位专属 · 正式版首次 50% 优惠资格已生效",
    passSubtitle: (maskedEmail) => `已验证邮箱 ${maskedEmail}，轮到你的批次时会发送内测安装包。`,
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
    note: "Halo · 看懂屏幕、替你操作或指路的 Mac 智能助手",
  },
};
