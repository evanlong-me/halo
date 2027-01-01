# Changelog

All notable changes to the **Halo** macOS desktop app are documented in this file.
Every GitHub Release automatically reads the matching version section below via `scripts/extract-release-notes.mjs`.

## [Unreleased]

- （在发布新版本前于此处补充用户可见的改动条目，打 tag 时请重命名为 `## [vX.Y.Z] - YYYY-MM-DD`。）

## [v0.1.72] - 2026-12-31

### 语音引擎 / Voice
- 为本地 TTS 新增有状态 `FastAudioDecoder` 流式解码器，修正 RTF（实时率）统计，并稳定播报状态 HUD 表现。

### 缓存与上下文 / Prompt Cache & Context
- 将对话与工具循环 Prompt 改为纯追加（append-only）结构并稳定工具集定义。
- 新增工具裁剪迟滞（hysteresis）、Anthropic Prompt Caching 断点与实时画面帧去重，大幅提升前缀缓存命中率。

## [v0.1.71] - 2026-12-30

### 语音合成 / Local TTS
- 本地 Qwen3-TTS 切换至 Q8_0 Metal + SDPA 与单次同步采样器，显著加快首字响应与合成速度。
- 修复播报按钮并发竞态问题。

## [v0.1.70] - 2026-12-30

### 交互体验 / UX
- 支持屏幕玻璃批注逐条渐进显现（progressive reveal）。
- 统一按住说话（PTT）聆听状态反馈。

## [v0.1.69] - 2026-12-30

### 语音播报 / Voice
- 移除硬编码口头填充词，为本地 TTS 引入自适应 RTF 动态缓冲策略。

### 云同步与 MCP / WebDAV & MCP
- 修复 WebDAV 根路径 `/` 解析问题，补齐全部设置项同步覆盖。
- 精简 MCP 配置界面，移除预设快捷标签与冗余 Exa MCP，固定核心内置服务。

## [v0.1.68] - 2026-12-29

### 网络协议栈 / Network
- macOS HTTP 底层切换至原生 `NSURLSession`（默认启用 HTTP/2，支持在设置中切换 HTTP/3 / QUIC）。

### 云同步 / WebDAV Sync
- 新增基于本机加密保险库的 WebDAV 配置云同步能力（build 123）。

## [v0.1.67] - 2026-12-29

### 全局快捷键 / Global Shortcuts
- 采用活跃 HID `CGEventTap` 恢复系统级全局快捷键呼出稳定性。

## [v0.1.66] - 2026-12-29

### 执行模式标注 / Screen Notes
- 修复执行模式下屏幕玻璃便签偶发不显示的问题，确保标注稳定呈现。

## [v0.1.65] - 2026-12-29

### MCP 生态增强 / MCP
- 新增 MCP OAuth 2.1 登录流程、自定义鉴权 Header 与环境变量编辑器。
- 完善错误详情展示并增加旧版 `nvm` 路径兜底。

## [v0.1.64] - 2026-12-29

### 发布与签名 / Release & Signing
- CI 发布流程改用持久化本地签名证书对 `Halo.app` 签名，跨版本更新完整保留 macOS 辅助功能 / 录屏 / 麦克风等 TCC 系统权限，无需每次重新授权。

## [v0.1.63] - 2026-12-29

### 全局快捷键与设置 / Shortcuts & Settings
- 修复全局热键竞态、`CGEventTap` 自动恢复逻辑及设置面板多项交互问题。

## [v0.1.62] - 2026-12-29

### 语音与界面 / Voice & UI
- 修复 TTS 播放中断恢复与即时停止播报状态。
- 移除重复首页详情页，改为通过光标直接启动 Agent。

### 工程与发布 / CI & Release
- 将桌面端测试、OTA 增量发布与官网部署全面迁移至 GitHub Actions（Apple Silicon 自托管 runner）。

## [v0.1.61] - 2026-12-28

### 纯 Rust 原生引擎重构 / Native Rust Migration
- 全面以纯 Rust（Candle Metal / `objc2`）重构本地语音合成（Qwen3-TTS）、语音识别（Qwen-ASR / SenseVoice）、屏幕采集（ScreenCaptureKit）、桌面光标浮层（`halo-cursor`）、窗口/剪贴板/QuickLook 桥接、网络代理及安全存储。
- 彻底移除 Python MLX 与 C/Objective-C 混合胶水层，清零编译器告警。

### 语音修复 / Voice Fix
- 修复语音回合初始化缺失上下文的问题。

## [v0.1.60] - 2026-12-28

### 模块化架构治理 / Modular Architecture
- 全面拆分桌面端 TypeScript 与原生 Rust 代码模块（单文件 ≤ 500 行约束）。
- 拆分并规范化测试套件；CI 优化为仅在 PR / 手动触发桌面端测试并使用简洁 tag 标题。

## [v0.1.59] - 2026-12-26

### 正式开源 / MIT Open Source
- 正式以 MIT 协议开源发布，移除内测登录门禁与云端反馈收集，保留纯本地诊断日志与开源文档。

### Agent 与主动辅助 / Agent & Proactive
- 支持跨模式单条连续对话与历史轨迹自动复用。
- 修复 L2 剪贴板主动建议草稿与去重逻辑，优化屏幕批注气泡样式。

### 原生网络修复 / Native Fix
- 清除 OAuth 回环监听接收套接字的 `O_NONBLOCK` 标志，提升本地回调稳定性。
