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
    defaultModelLabel: string;
    realtimeModelLabel: string;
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
      "更快、更省 Token 的原生 Mac 桌面助手。不用反复等待截图，按住右 Option 就能直接开口——替你操作、实时对话，或只在屏幕上画圈指路。前 100 位内测用户立享正式版首次 50% 优惠。",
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
      "响应极快、大幅省 Token。按住右 Option 就能直接开口，替你操控电脑、实时对话，或只画圈指路。",
    emailPlaceholder: "输入邮箱，锁定内测席位",
    submitLabel: "加入候补",
    submittingLabel: "发送中…",
    earlyBirdTitle: "前 100 位内测用户立享正式版首次 50% 优惠",
    earlyBirdRemaining: (filled, remaining) =>
      `已报名 ${filled} / 100 · 剩余 ${remaining} 席`,
    earlyBirdFull: (total) => `前 100 席早鸟已满 · 当前共 ${total} 人候补`,
    platformNote: "macOS 14+ · 极速省 Token · 自带密钥",
    shortcutHint: "按住右 Option 说话 · Ctrl+Space 呼出",
  },
  modesSection: {
    heading: "为什么更快，也更省 Token？",
    body: "告别「截一张图等几秒」的旧体验。按任务随心切换三种方式，又快又省心。",
    controlTab: "接管模式",
    guideTab: "引导模式",
    realtimeTab: "实时极速",
    controlTitle: "键鼠协同，跑通即留存",
    controlDesc: "跨网页与本地应用自然点击、滚动与打字，跑通的步骤自动记住、下次一键复用。",
    controlPoints: [
      "自然模拟点击、滚轮拖拽与中文逐段录入",
      "常用流程自动留存，下次一键重跑不用再教",
      "动鼠标或按 Esc 即停，敏感步骤自动暂停",
    ],
    guideTitle: "只画光环，键鼠全归你",
    guideDesc: "面对陌生软件或敏感设置时，在对应按钮上浮现柔和光环指路，零点击零干扰。",
    guidePoints: [
      "只看画面，不碰你的鼠标和键盘",
      "光环不挡操作，直接点击下方真实按钮",
      "跟着你的每一步实时更新下一步指引",
    ],
    realtimeTitle: "免截图直达，或流畅实时看屏",
    realtimeDesc: "一边说话一边办事，随时插话打断；常规任务免截图秒响应，复杂画面流畅实时跟进。",
    realtimePoints: [
      "免截图极速模式：不传画面也能精准操作，大幅省 Token",
      "流畅实时看屏：无需反复等待截屏，像真人实时看着桌面",
      "自然语音通话，边说边做、随时开口打断",
    ],
    guardCaption: "动一下鼠标立刻暂停 · 按 Esc 随时停止",
  },
  bentoSection: {
    heading: "轻盈顺手，把控制权留给你",
    body: "常驻菜单栏，只需 4 项基础授权；用完即隐，轻快得像系统自带快捷键。",
    nativeTitle: "极速响应，大幅省 Token",
    nativeDesc: "常规操作免截图秒级完成，复杂界面流畅实时看屏，不再为反复截图买单。",
    safetyTitle: "右 Option 说话，动鼠标即停",
    safetyDesc: "按住右 Option 随时直接开口，支持实时语音与离线中英语音；轻动鼠标立刻停手。",
    permissionsTitle: "精简 4 项授权，全应用通吃",
    permissionsDesc: "不装浏览器插件，仅需辅助功能、录屏、麦克风与自动化，网页与本地软件全覆盖。",
    trajectoriesTitle: "长任务不断线，步骤一键复用",
    trajectoriesDesc: "聊再久也不忘前文，跑通的报税与填表步骤留存本机，下次一键重放。",
  },
  modelsSection: {
    heading: "直连你常用的各类模型",
    body: "不绑订阅，无需中转。填入你自己的密钥，自由切换多模态与实时语音模型，怎么顺手怎么配。",
    globalGroup: "海外模型",
    chinaGroup: "国内模型",
    localGroup: "本地运行",
    protocolLabel: "兼容方式",
    defaultModelLabel: "主力模型",
    realtimeModelLabel: "实时语音",
    endpointLabel: "官方地址",
    privacyNote: "你的密钥仅存于本机，请求直接发往所选服务商，不经过任何第三方中转。",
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
    note: "Halo · 更快、更省 Token 的原生 Mac 桌面智能助手",
  },
};
