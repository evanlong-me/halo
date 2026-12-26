<div align="center">

<img src="./assets/icon.png" width="76" height="76" alt="Halo icon" />

# Halo

**开源、本地优先的原生 macOS 桌面智能助手。**

实时看屏、离线中英与方言语音、120Hz 虚拟光标与点击穿透手绘标注，直连 20+ 主流模型与订阅——所有数据留在你的 Mac。

<p>
  <a href="https://github.com/evanlong-me/halo/actions/workflows/ci.yml"><img src="https://github.com/evanlong-me/halo/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/evanlong-me/halo/releases/latest"><img src="https://img.shields.io/github/v/release/evanlong-me/halo?style=flat-square&color=236c4e" alt="Latest Release" /></a>
  <a href="https://halo.evanlong.me/zh"><img src="https://img.shields.io/badge/Website-halo.evanlong.me-1b2a23?style=flat-square" alt="Website" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-236c4e?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/macOS-14%2B-111827?style=flat-square" alt="macOS 14+" />
  <img src="https://img.shields.io/badge/Arch-Apple%20Silicon-111827?style=flat-square" alt="Apple Silicon" />
</p>

<p>
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

<br />

<img src="./web/public/og-halo.jpg" width="840" alt="Halo banner" />

</div>

## 核心特性

- **原生 AppKit 悬浮窗 + 120Hz 虚拟光标**：无边框透明圆角浮窗、菜单栏常驻，带物理弹簧手感的虚拟光标与全屏点击穿透手绘画圈引导。
- **5fps `SCStream` 实时看屏与眼-手-嘴合一**：基于持久化 ScreenCaptureKit 视频流与零编码视觉脉搏，切窗或画面突变时自动刹停防盲点、句末自然收口旧话，并等待页面落稳后再动作。
- **离线语音与全双工实时通话**：按需下载本地 ASR/TTS（支持中英混说与常见方言），自带抗回声消除，外放不开耳机也能随时插话、改口或叫停。
- **纯文本记忆与 Obsidian 只读挂载**：可读可编辑的 `~/.halo/memory/`，重要条目自动加锁、闲置整理前留备份；支持以只读方式接入现有 Obsidian 或文稿库。
- **Skills、MCP 与轨迹一键复用**：自动识别 `~/.halo/skills`、`~/.agents/skills`、`~/.claude/skills`、`~/.codex/skills`、`~/.gemini/antigravity/skills`，内置 HTTP/SSE 与 Rust stdio MCP 客户端，常用流程一键重跑。
- **20+ 模型与订阅直连**：支持 OpenAI、Anthropic Claude、Google Gemini、通义千问、DeepSeek、智谱 GLM、Kimi、豆包、MiniMax、ChatGPT/Copilot 订阅直连、OpenRouter 及本地 OpenAI 兼容端点（如 Ollama）。密钥仅在本机加密保管。

## 快速开始

### 直接下载安装包

前往 [GitHub Releases](https://github.com/evanlong-me/halo/releases/latest) 下载最新的 Apple Silicon `.dmg`，双击并将 `Halo.app` 拖入 `/Applications`。

因开源版本采用 ad-hoc 签名（暂未经过 Apple 公证），首次打开如遇系统安全提示，执行：

```sh
xattr -cr /Applications/Halo.app
```

### 从源码构建

环境要求：**macOS 14.0+（Apple Silicon）**、**Rust**（`rustup`）、**[Native Shell (`nsh`)](https://nsh.dev)**。

```sh
git clone https://github.com/evanlong-me/halo.git
cd halo
./scripts/install-macos.sh
```

`install-macos.sh` 会自动打包 `Halo.app`、在本机登录钥匙串生成持久签名证书（`Halo Local Code Signing`）并安装至 `/Applications/Halo.app`，后续重新编译也能保留 macOS 系统权限。

## 快捷键与权限

### 默认快捷键

| 功能 | 快捷键 |
| :--- | :--- |
| 显示 / 隐藏 Halo | `Ctrl + Space` |
| 按住说话 | 按住 `右侧 Option` |
| 开启 / 结束实时通话 | `Option + Space` |
| 停止当前任务 / 返回 | `Esc` |

### 所需的 4 项 macOS 权限

| 权限 | 用途 |
| :--- | :--- |
| **辅助功能（Accessibility）** | 虚拟光标点击、输入与全局快捷键 |
| **屏幕录制（Screen Recording）** | 5fps `SCStream` 实时看屏 |
| **麦克风（Microphone）** | 按住说话与实时语音通话 |
| **自动化（Automation）** | 检查当前窗口与 AppleScript 应用控制 |

## 仓库结构

```text
.
├── App.tsx                 # 桌面端入口、托盘菜单、全局快捷键与窗口
├── src/
│   ├── agent/              # 实时视觉同步、语音节拍、工具、记忆、MCP、本地日志
│   ├── llm/                # 模型注册表、流式传输、OAuth 与路由
│   └── ui/                 # 悬浮 HUD、轨迹、权限与设置界面
├── ext/halo-native/        # Rust + Objective-C/Python 原生桥（SCStream、光标、音频）
├── scripts/                # 本地安装、DMG 打包与发布脚本
└── web/                    # 官网（halo.evanlong.me），基于 Next.js + Cloudflare Workers
```

## 开发与校验

```sh
# 桌面端类型校验、检查与测试
./web/node_modules/.bin/tsc -p tsconfig.json --noEmit
nsh check
nsh test App.test.tsx

# Rust 原生桥测试
cargo test --manifest-path ext/halo-native/Cargo.toml
```

所有诊断日志仅保留在本机（支持 `logs_query` 工具 / JSONL 本地文件）。遇到问题或有建议欢迎提交 [GitHub Issue](https://github.com/evanlong-me/halo/issues)。

## 开源协议

基于 [MIT License](./LICENSE) 开源。
