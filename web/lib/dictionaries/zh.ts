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
      "无感视频帧流与严格零像素双通道看屏——速度极快、大幅省 Token。替你操控键鼠、实时语音对话，或只画圈指路。",
    emailPlaceholder: "输入邮箱，锁定内测席位",
    submitLabel: "加入候补",
    submittingLabel: "发送中…",
    earlyBirdTitle: "前 100 位内测用户立享正式版首次 50% 优惠",
    earlyBirdRemaining: (filled, remaining) =>
      `已报名 ${filled} / 100 · 剩余 ${remaining} 席`,
    earlyBirdFull: (total) => `前 100 席早鸟已满 · 当前共 ${total} 人候补`,
    platformNote: "macOS 14+ · 无感帧流 & 零像素省 Token · 自带密钥",
    shortcutHint: "按住右 Option 说话 · Ctrl+Space 呼出",
  },
  modesSection: {
    heading: "接管、指路，或实时极速对话",
    body: "独创无感视频帧流与严格零像素双通道，告别「截一张图等几秒」的慢循环——速度极快，更大幅省下 Token。",
    controlTab: "接管模式",
    guideTab: "引导模式",
    realtimeTab: "实时极速",
    controlTitle: "说清目标，键鼠协同直接办好",
    controlDesc: "跨浏览器比价填表、在本地应用代输入与整理文案、归档桌面文件，每一步流畅可见并可一键复用。",
    controlPoints: [
      "自然模拟鼠标点击、滚动拖拽与键盘逐段输入",
      "自动记录操作步骤，周期性申报或填表下次一键复用",
      "动鼠标或按 Esc 立刻暂停，支付与敏感操作自动停手",
    ],
    guideTitle: "不碰鼠标，只在屏幕上画圈指路",
    guideDesc: "面对陌生软件或敏感设置时，直接在对应按钮上浮现柔和光环与步骤提示，键鼠完全交给你。",
    guidePoints: [
      "只看界面不模拟任何点击，安全零干扰",
      "柔和光环不挡操作，直接穿透点击下方真实按钮",
      "跟着你的操作节奏实时更新下一步指引",
    ],
    realtimeTitle: "无感视频帧流 × 严格零像素，极速省 Token",
    realtimeDesc: "直连实时全双工语音模型，随时按住右 Option 或开启通话边说边做；双通道看屏可一键切换。",
    realtimePoints: [
      "无感视频帧流（1 FPS ScreenCaptureKit）：零磁盘 I/O 内存画面流，像真人实时看屏",
      "严格零像素 / 真不采图（UI 树直读）：0 像素上传，响应极快并省下海量视觉 Token",
      "全双工实时语音与随时打断插话，边听边执行系统与键鼠动作",
    ],
    guardCaption: "动一下鼠标立刻暂停 · 按 Esc 随时停止",
  },
  bentoSection: {
    heading: "极速、省 Token，恰如系统原生",
    body: "常驻菜单栏，只需 4 项最小系统权限；无需反复截图落盘，让每一次响应都轻快得像本机快捷键。",
    nativeTitle: "无感视频帧流，也可严格零像素",
    nativeDesc: "需要视觉细节时走 ScreenCaptureKit 内存帧流；常规操作直读系统 UI 树、真不采图，速度极快并大幅省 Token。",
    safetyTitle: "按住右 Option 说话，动鼠标即停",
    safetyDesc: "全局按住右侧 Option 免弹窗发语音，支持全双工实时通话与本地离线中英双语语音；轻动鼠标或按 Esc 立刻停手。",
    permissionsTitle: "精简 4 项最小权限，全应用通吃",
    permissionsDesc: "不依赖特定浏览器插件，仅需辅助功能、屏幕录制、麦克风与自动化 4 项权限，即可跨网页与本地应用协同。",
    trajectoriesTitle: "无限步数不丢记忆，步骤一键复用",
    trajectoriesDesc: "自动滚动上下文压缩让长任务不断线；已跑通的操作轨迹留存本机，下次一键复用重放。",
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
