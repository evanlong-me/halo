# Halo

极简原生 macOS 个人 AI 助手与桌面操控引擎，基于 [Native Shell (`nsh.dev`)](https://nsh.dev) 框架（TSX + Rust 原生扩展）构建。

## 特性

- **原生 AppKit 悬浮面板 + 120Hz 虚拟光标与标注层**：无边框透明圆角浮窗、全屏点击穿透手绘画圈引导、菜单栏托盘与全局快捷键（`Ctrl+Space` / `右侧 Option` 按住说话 / `Option+Space` 全双工实时语音）。
- **统一桌面操控 + 语音实时协同**：视觉/UI 树精准操控、全双工实时语音通话 + 专家 Control Model 委派、可复用的语义轨迹回放。
- **双轨自动更新推送（`.nshpkg` 热更新 + 壳更新）**：基于 `nsh/updater` 与 Cloudflare R2（`https://halo.evanlong.me/updates/`），日常功能升级通过签名热更包秒级触达，**不改动 `/Applications/Halo.app` 本体，100% 保留全部 macOS 系统权限**。
- **Agent 专用免费网络搜索预设**：默认零配置免费方案（Exa 神经搜索免费端点 + Jina Reader 网页转 Markdown + Bing/DuckDuckGo/Wikipedia 级联兜底），可选切换 Exa Key、Tavily、博查、SearXNG 或纯直连。
- **`.agents` 标准 Skills + 通用 MCP 工具生态**：自动兼容 `~/.halo/skills`、`~/.agents/skills`、`~/.claude/skills`、`~/.codex/skills`、`~/.gemini/antigravity/skills`（渐进式披露按需加载）；内置 Streamable HTTP/SSE 与 Rust stdio 持久化 MCP 客户端，兼容 `~/.halo/mcp.json` 与一键导入本机配置。
- **双层仿生长期记忆与陪伴感**：本地可读 `~/.halo/memory/`（`PROFILE.md`、`SOUL.md`、`MEMORY.md`），支持中英文混合检索、对话后后台静默沉淀、显式记忆工具与时段化暖心问候。
- **BYOK 多模型支持**：覆盖 OpenAI、Anthropic Claude、Google Gemini、通义千问、DeepSeek、智谱 GLM、Kimi、豆包、MiniMax 及自定义 OpenAI 兼容端点。

## 开发、测试与发布

```sh
# 1. 类型校验与测试（桌面端）
./web/node_modules/.bin/tsc -p tsconfig.json --noEmit
nsh check
nsh test App.test.tsx
cargo test --manifest-path ext/halo-native/Cargo.toml

# 2. 日常热更新推送（免重装，不掉 macOS 权限）
./scripts/release.sh --hot --bump-build --notes "本次更新说明"

# 3. 首次装壳或改动 Rust 原生桥后重新安装本地 .app
./scripts/install-macos.sh
# 同步推送全量壳更新 + 热更包
./scripts/release.sh --full --bump-build --notes "原生升级说明"
```
