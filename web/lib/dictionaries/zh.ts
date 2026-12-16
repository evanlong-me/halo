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
      "支持无感视频帧流与严格零像素真不采图——极速响应、大幅省 Token。原生 macOS 桌面助手，三模式自由切换，全局按住右 Option 直接说话，前 100 位内测用户立享正式版首次 50% 优惠。",
    ogAlt: "Halo 你的 Mac 桌面智能助手",
  },
  nav: {
    modes: "三模式",
    architecture: "核心架构",
    models: "模型接入",
    joinWaitlist: "加入候补",
    seedPass: "已锁定席位",
  },
  hero: {
    headline: "你的 Mac，一句话接管",
    subheadline:
      "无感视频帧流或严格零像素直读——极速响应、大幅省 Token。按住右 Option 就能直接开口。",
    emailPlaceholder: "输入邮箱，锁定内测席位",
    submitLabel: "加入候补",
    submittingLabel: "发送中…",
    earlyBirdTitle: "前 100 位内测用户立享正式版首次 50% 优惠",
    earlyBirdRemaining: (filled, remaining) =>
      `已报名 ${filled} / 100 · 剩余 ${remaining} 席`,
    earlyBirdFull: (total) => `前 100 席早鸟已满 · 当前共 ${total} 人候补`,
    platformNote: "macOS 14+ · 零像素省 Token · 自带密钥",
    shortcutHint: "按住右 Option 说话 · Ctrl+Space 呼出",
  },
  modesSection: {
    heading: "为什么极快，又省 Token？",
    body: "按需切换三模式与双看屏通道，把速度与成本做到极致。",
    controlTab: "接管模式",
    guideTab: "引导模式",
    realtimeTab: "实时极速",
    controlTitle: "键鼠协同，跑通即留存",
    controlDesc: "跨网页与本地应用自然点击、滚动与打字，跑通的步骤自动记录、下次一键复用。",
    controlPoints: [
      "自然模拟点击、滚轮拖拽与中文逐段录入",
      "操作步骤自动沉淀，周期填表一键复用",
      "动鼠标或按 Esc 即停，敏感操作自动暂停",
    ],
    guideTitle: "只画光环，键鼠全归你",
    guideDesc: "陌生工具或敏感配置时，在对应按钮上浮现柔和光环指路，零点击零干扰。",
    guidePoints: [
      "严格只读，不模拟任何鼠标或键盘输入",
      "光环穿透点击，直接操作下方真实界面",
      "随你的每一步实时刷新下一步指引",
    ],
    realtimeTitle: "无感帧流 × 严格零像素",
    realtimeDesc: "直连全双工实时模型，边说边操作；按场景一键切换 1 FPS 帧流或 0 像素 UI 树。",
    realtimePoints: [
      "严格零像素：直读 UI 树真不采图，极速省 Token",
      "无感视频帧流：1 FPS 零落盘内存流实时看屏",
      "全双工实时语音，随时插话毫秒级打断",
    ],
    guardCaption: "动一下鼠标立刻暂停 · 按 Esc 随时停止",
  },
  bentoSection: {
    heading: "原生轻盈，把控制权留给你",
    body: "常驻菜单栏，只需 4 项最小权限；告别截图等待循环，像系统自带快捷键一样跟手。",
    nativeTitle: "严格零像素，也能无感帧流",
    nativeDesc: "常规操作直读 UI 树真不采图，复杂画面走 1 FPS 内存帧流，又快又省 Token。",
    safetyTitle: "右 Option 说话，动鼠标即停",
    safetyDesc: "按住右 Option 全局直接开口，支持实时通话与离线中英语音；轻动鼠标立刻停手。",
    permissionsTitle: "精简 4 项权限，全应用通吃",
    permissionsDesc: "不装浏览器插件，仅需辅助功能、录屏、麦克风与自动化，覆盖网页与本地软件。",
    trajectoriesTitle: "无限步数，步骤一键复用",
    trajectoriesDesc: "自动滚动压缩长对话记忆；跑通的报税与填表轨迹留存本机，下次一键重放。",
  },
  modelsSection: {
    heading: "直连主流多模态与实时语音模型",
    body: "不绑订阅，无需中转。填入你自己的 API Key，自由搭配视觉模型与全双工实时模型，叠加零像素模式进一步省 Token。",
    globalGroup: "海外模型",
    chinaGroup: "国内模型",
    localGroup: "本地运行",
    protocolLabel: "接口类型",
    defaultModelLabel: "主力模型",
    realtimeModelLabel: "实时全双工",
    endpointLabel: "服务地址",
    privacyNote: "你的 API Key 仅存于本机，请求直接发往所选服务商，不经过任何第三方中转服务器。",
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
    note: "Halo · 支持无感视频帧流与严格零像素直读的极速 Mac 智能助手",
  },
};
