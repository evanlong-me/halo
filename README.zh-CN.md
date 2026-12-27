<div align="center">

<h1><img src="./assets/icon.png" width="40" height="40" alt="Halo" align="absmiddle" />&nbsp;&nbsp;Halo</h1>

<p>
  <strong>本地优先的 macOS 桌面 AI 助手。</strong><br />
  实时看屏、离线语音、自带模型，直接帮你操作电脑。
</p>

<p>
  <a href="https://github.com/evanlong-me/halo/releases/latest"><img src="https://img.shields.io/github/v/release/evanlong-me/halo?style=flat-square&color=236c4e" alt="最新版本" /></a>
  <a href="https://halo.evanlong.me/zh"><img src="https://img.shields.io/badge/官网-halo.evanlong.me-1b2a23?style=flat-square" alt="官网" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-236c4e?style=flat-square" alt="MIT 协议" /></a>
  <img src="https://img.shields.io/badge/macOS-14%2B-111827?style=flat-square" alt="macOS 14+" />
  <img src="https://img.shields.io/badge/芯片-Apple%20Silicon-111827?style=flat-square" alt="Apple Silicon" />
</p>

<p>
  <a href="./README.md">English</a> · <strong>简体中文</strong>
</p>

<br />

<img src="./web/public/og-halo.jpg" width="840" alt="Halo" />

</div>

## 核心功能

- **桌面操控与屏幕指路** — 用可见光标操作应用、网页与多屏，或只在屏幕上画圈指路不代点。
- **按住说话与实时通话** — 热键口述或直接实时通话，自带回声消除，外放可随时插话，支持离线语音。
- **本地记忆与只读笔记** — 纯文本记忆保存在本机，支持只读连接现有的 Obsidian 或文稿目录。
- **技能、MCP 与一键重跑** — 自动发现 `.agents` 技能、接入 MCP 工具，重复流程一键复用。
- **自带模型直连** — 直连 OpenAI、Claude、Gemini、DeepSeek、Qwen、GLM、Kimi、Copilot、OpenRouter 或 Ollama 本地模型，密钥仅留本机。

## 快速开始

### 直接下载

前往 [GitHub Releases](https://github.com/evanlong-me/halo/releases/latest) 下载最新的 Apple Silicon `.dmg`，双击并将 `Halo.app` 拖入 `/Applications`。

因开源版本采用 ad-hoc 签名，首次打开如遇系统提示，执行：

```sh
xattr -cr /Applications/Halo.app
```

### 从源码构建

需要 **macOS 14+（Apple Silicon）**、**Rust**（`rustup`）与 **[nsh](https://nsh.dev)**。

```sh
git clone https://github.com/evanlong-me/halo.git
cd halo
./scripts/install-macos.sh
```

`install-macos.sh` 会自动打包、在本机钥匙串生成持久签名证书（重编后保留系统权限）并安装至 `/Applications/Halo.app`。

## 快捷键与权限

| 操作 | 默认快捷键 |
| :--- | :--- |
| 显示 / 隐藏 Halo | `Ctrl + Space` |
| 按住说话 | 按住 `右侧 Option` |
| 实时通话 | `Option + Space` |
| 停止 / 返回 | `Esc` |

需要 4 项 macOS 权限：**辅助功能**、**屏幕录制**、**麦克风**、**自动化**。

## 开发与测试

```sh
./web/node_modules/.bin/tsc -p tsconfig.json --noEmit
nsh check
nsh test App.test.tsx   # 运行 tests/ 下全部模块化桌面端测试套件
# 也可单独运行指定测试文件：
# nsh test tests/agent/visual-sync.test.ts
cargo test --manifest-path ext/halo-native/Cargo.toml
```

诊断日志仅保留在本机。问题与建议欢迎提交 [GitHub Issue](https://github.com/evanlong-me/halo/issues)。

## 开源协议

[MIT](./LICENSE)
