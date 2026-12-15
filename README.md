# Halo

极简原生 macOS 桌面操控与视觉引导助手，基于 [Native Shell (`nsh.dev`)](https://nsh.dev) 框架（TSX + Rust 原生扩展）构建。

## 特性

- **原生 AppKit 悬浮面板 + 穿透标注层**：无边框透明圆角浮窗、全屏点击穿透高亮标注层（`overlay`）、菜单栏托盘与全局快捷键（`Ctrl+Space` / `Option+Space`）。
- **双模式交互**：**接管模式**（视觉/UI 树 + 键鼠控制 + AppleScript + zsh）与 **引导模式**（仅屏幕观察与可视化标注），支持移动鼠标自动交还控制权及 `Esc` 一键急停。
- **macOS 权限拉满**：关闭沙盒并配置完整 TCC Usage Descriptions 与 Entitlements，内置权限中心一键触发系统授权并直达系统设置对应面板。
- **BYOK 多模型支持**：
  - **海外主流**：OpenAI (`gpt-6.2-sol`)、Anthropic Claude (`claude-sonnet-5-5`)、Google Gemini (`gemini-4-hydrogen`)
  - **国内主流**：通义千问 (`qwen3.6-plus`)、DeepSeek (`deepseek-flash`)、智谱 GLM (`glm-5v-turbo`)、Kimi (`kimi-k3.1-pro-highspeed`)、豆包 (`doubao-seed-evolving`)、MiniMax (`MiniMax-M4-Highspeed`) 及自定义 OpenAI 兼容端点

## 开发与打包

```sh
# 检查 Rust 与 TypeScript 类型
nsh check

# 运行 Rust 单元测试与无头 UI 测试
nsh test

# 打包独立的 macOS .app
nsh package --target macos
```

打包产物位于 `.nsh/out/Halo.app`。
