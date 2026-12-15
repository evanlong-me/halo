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
  demo: {
    inputPlaceholder: string;
    modeControl: string;
    modeGuide: string;
    footerPermissions: string;
    footerSettings: string;
    scenarios: {
      id: "control" | "guide" | "trajectory";
      label: string;
      command: string;
      mode: "control" | "guide";
      hint: string;
      status: string;
      steps: {
        kind: "tool" | "assistant" | "guard";
        title: string;
        detail?: string;
      }[];
      overlayCallout?: {
        targetApp: string;
        targetTitle: string;
        stepLabel: string;
        ringCaption: string;
      };
    }[];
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
    defaultTitle: "Halo · 原生 macOS 桌面操控与视觉引导助手",
    defaultDescription:
      "原生 AppKit 悬浮指令栏与全屏视觉标注层。看懂屏幕、接管键鼠、自带密钥直连主流大模型，现已开放首批种子用户候补。",
    ogAlt: "Halo 原生 macOS 桌面操控与视觉引导助手",
  },
  nav: {
    modes: "双模式",
    architecture: "原生架构",
    models: "BYOK 模型",
    joinWaitlist: "加入候补",
    seedPass: "已锁定席位",
  },
  hero: {
    headline: "你的 Mac，一句话接管",
    subheadline:
      "原生 AppKit 悬浮指令栏与全屏视觉标注层。看懂屏幕、接管键鼠、本地直连任意大模型，专为 macOS 打造。",
    emailPlaceholder: "输入你的邮箱，锁定首批内测席位",
    submitLabel: "加入候补",
    submittingLabel: "发送验证码…",
    earlyBirdTitle: "前 100 位种子用户立享正式版首次 50% 优惠",
    earlyBirdRemaining: (filled, remaining) =>
      `已报名 ${filled} / 100 · 剩余 ${remaining} 个早鸟席位`,
    earlyBirdFull: (total) => `前 100 位早鸟席位已满 · 当前共 ${total} 人候补`,
    platformNote: "macOS 14+ · Native Rust 与 AppKit · 本地 BYOK",
    shortcutHint: "按 ⌃Space 随时呼出",
  },
  demo: {
    inputPlaceholder: "输入指令，启动新 Agent…",
    modeControl: "接管",
    modeGuide: "引导",
    footerPermissions: "权限 5/5",
    footerSettings: "设置",
    scenarios: [
      {
        id: "control",
        label: "接管整理桌面",
        command: "把桌面上的截屏按月份归档，并汇报最耗电的应用",
        mode: "control",
        hint: "自动化",
        status: "移动鼠标立即交还控制权 · Esc 急停",
        steps: [
          {
            kind: "tool",
            title: "capture_screen · 读取主屏幕与窗口层级",
            detail: "发现 14 张桌面临时截屏与 3 个高耗电后台进程",
          },
          {
            kind: "tool",
            title: "run_shell · 归档截屏至 ~/Desktop/Screenshots/2026-12",
            detail: "已安全移动 14 个文件，未覆盖任何同名文件",
          },
          {
            kind: "assistant",
            title:
              "已整理 14 张截屏到 2026-12 目录。当前最耗电进程为 Xcode 索引器（41% CPU）与 Chrome Renderer（18% CPU）。",
          },
        ],
      },
      {
        id: "guide",
        label: "视觉标注引导",
        command: "教我在系统设置里开启屏幕录制权限，不要帮我点",
        mode: "guide",
        hint: "视觉引导",
        status: "仅视觉观察与标注，不接管键鼠",
        steps: [
          {
            kind: "tool",
            title: "inspect_accessibility_tree · 定位系统设置窗口",
            detail: "已找到「隐私与安全性 > 屏幕与系统音频录制」开关坐标",
          },
          {
            kind: "tool",
            title: "overlay_highlight · 绘制穿透标注圆环与步骤气泡",
            detail: "全屏点击穿透层已高亮目标开关，你可以直接点击下方界面",
          },
        ],
        overlayCallout: {
          targetApp: "系统设置 · 隐私与安全性",
          targetTitle: "Halo.app",
          stepLabel: "第 1 步：点击开启屏幕录制开关",
          ringCaption: "全屏点击穿透标注层",
        },
      },
      {
        id: "trajectory",
        label: "持久化轨迹与权限",
        command: "继续刚才的发布检查会话，核对核心权限状态",
        mode: "control",
        hint: "多会话",
        status: "已从本地轨迹恢复上下文 · 压缩 12 条记忆",
        steps: [
          {
            kind: "tool",
            title: "load_trajectory · 恢复「发布前检查」会话",
            detail: "18 步历史 · 自动压缩早期截图，保留精确操作摘要",
          },
          {
            kind: "tool",
            title: "check_macos_permissions · 校验 5 项核心 TCC 权限",
            detail: "辅助功能、屏幕录制、自动化、AppleEvents、剪贴板全部就绪",
          },
          {
            kind: "assistant",
            title: "上下文与权限均已就绪，可以直接继续执行下一步构建与验签检查。",
          },
        ],
      },
    ],
  },
  modesSection: {
    heading: "接管执行，或只做视觉引导",
    body: "不是所有操作都该交给 AI 直接点击。Halo 在同一个原生浮窗里提供两种边界清晰的工作模式，随时一键切换。",
    controlTab: "接管模式",
    guideTab: "引导模式",
    controlTitle: "看懂界面，直接帮你把事做完",
    controlDesc:
      "结合视觉理解、macOS 辅助功能 UI 树、原生键鼠模拟、AppleScript 与 zsh 命令，端到端完成跨应用操作。",
    controlPoints: [
      "移动物理鼠标即刻暂停任务，控制权始终在你手里",
      "任意时刻按下 Esc 触发底层急停，立即中断后续动作",
      "所有操作轨迹按步骤记录，每一步工具调用清晰可查",
    ],
    guideTitle: "不动你的鼠标，只在屏幕上画圈指路",
    guideDesc:
      "通过全屏点击穿透的原生 Overlay 窗口，直接在目标按钮和菜单上绘制高亮框与操作提示，适合敏感操作或陌生软件上手。",
    guidePoints: [
      "严格只读屏幕与窗口结构，不发送任何鼠标键盘事件",
      "标注层完全穿透点击，高亮期间你照常操作下方窗口",
      "边操作边动态更新下一步标注，像坐在身边的资深同事",
    ],
    guardCaption: "物理接管保护已开启 · 动鼠标即暂停",
  },
  bentoSection: {
    heading: "原生骨架，毫不妥协的速度",
    body: "摒弃笨重的浏览器壳。Halo 基于 Native Shell（TSX + Rust）直连 macOS AppKit 与 CoreGraphics，常驻菜单栏，随呼随到。",
    nativeTitle: "无边框 hudWindow 原生毛玻璃",
    nativeDesc:
      "跟随 macOS 窗口混合材质与连续圆角，隐藏 Dock 图标常驻菜单栏。按下 Ctrl+Space 毫秒唤起，失去焦点自动收起。",
    safetyTitle: "物理级接管守护与一键急停",
    safetyDesc:
      "后台独立 Rust 守护进程实时监测你的鼠标位移。只要你伸手移动鼠标或按下 Esc，Agent 立刻停手交还桌面。",
    permissionsTitle: "内置 macOS 权限中心",
    permissionsDesc:
      "告别繁琐的隐私排查。实时探测辅助功能、屏幕录制与自动化状态，一键唤起系统授权并直达系统设置对应面板。",
    trajectoriesTitle: "持久化 Agent 轨迹与记忆压缩",
    trajectoriesDesc:
      "每次任务自动保存为可随时回看与续跑的本地轨迹。长流程自动压缩冗余历史，不丢目标也不爆上下文。",
  },
  modelsSection: {
    heading: "自带密钥，直连全球与国产旗舰模型",
    body: "不绑订阅，不经中转服务器。配置你自己的 API Key，即可在海外旗舰、国内多模态与本地 Ollama 之间自由切换。",
    globalGroup: "海外旗舰",
    chinaGroup: "国内主流",
    localGroup: "本地与自定义",
    protocolLabel: "协议",
    defaultModelLabel: "默认视觉模型",
    endpointLabel: "直连端点",
    privacyNote: "所有 API Key 仅保存在你的 Mac 本地存储中，请求由本机直发模型服务商。",
  },
  closingSection: {
    heading: "成为 Halo 首批种子用户",
    body: "我们正在按批次邀请 macOS 深度用户参与内测。留下邮箱并完成验证，你的批次就绪后会第一时间收到安装包。",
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
    passTitle: (pos) => `已锁定种子用户席位 ${pos}`,
    passEarlyBirdNote: "前 100 位专属 · 正式版首次 50% 优惠资格已生效",
    passSubtitle: (maskedEmail) => `已验证邮箱 ${maskedEmail}，轮到你的批次时会发送内测安装包。`,
    profilePrompt: "补充你的常用场景与模型（可选），帮助我们优先适配你的工作流：",
    workflowLabel: "主要使用场景",
    providerLabel: "常用模型服务",
    providerAny: "暂不指定",
    saveProfile: "保存偏好",
    savedProfile: "偏好已更新",
    leaveWaitlist: "退出候补",
    workflows: {
      general: "日常效率与桌面整理",
      dev: "研发、终端与构建自动化",
      research: "信息检索与屏幕总结",
      automation: "跨应用批处理与脚本",
      design: "设计与运营工作流",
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
    note: "Halo · 原生 macOS 桌面操控与视觉引导助手",
  },
};
