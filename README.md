# Halo

极简原生 macOS 个人 AI 助手与桌面操控引擎，基于 [Native Shell (`nsh.dev`)](https://nsh.dev) 框架（TSX + Rust + Objective-C）构建，现已以 **MIT 协议**开源。

> 说明：Halo 最初是为作者个人日常使用而打磨的工具，现按现状（as-is）公开源码，已移除内测登录与设备绑定门禁，欢迎自取、改造或本地构建；本项目不承诺商业 SLA 或持续社区运营。

- **仓库地址**：https://github.com/evanlong-me/halo
- **系统要求**：macOS 14.0+（Apple Silicon）
- **开源协议**：[MIT License](./LICENSE)

## 特性

- **原生 AppKit 悬浮面板 + 120Hz 虚拟光标与标注层**：无边框透明圆角浮窗、全屏点击穿透手绘画圈引导、菜单栏托盘与全局快捷键（`Ctrl+Space` / `右侧 Option` 按住说话 / `Option+Space` 全双工实时语音）。
- **眼-手-嘴合一实时语音与桌面操控**：基于持久化 5fps `SCStream` 实时视频流与统一节拍调度，支持按住说话与全双工实时通话、语义轨迹复用。
- **Agent 专用免费网络搜索预设**：默认零配置免费方案（Exa 免费端点 + Jina Reader + Bing/DuckDuckGo/Wikipedia 级联兜底），也可按需切换 Tavily、博查、SearXNG 等。
- **`.agents` 标准 Skills + 通用 MCP 工具生态**：自动兼容 `~/.halo/skills`、`~/.agents/skills`、`~/.claude/skills`、`~/.codex/skills`、`~/.gemini/antigravity/skills`，支持 Streamable HTTP/SSE 与 Rust stdio MCP 客户端。
- **双层仿生长期记忆与个人知识库**：本地纯文本 `~/.halo/memory/`，支持中英文混合检索、对话后后台静默沉淀与只读挂载现有笔记库。
- **BYOK 多模型直连**：覆盖 OpenAI、Anthropic Claude、Google Gemini、通义千问、DeepSeek、智谱 GLM、Kimi、豆包、MiniMax 及本地 OpenAI 兼容端点，密钥仅在本机加密存储。

## 本地开发与校验

```sh
# 1. 类型校验与测试（桌面端）
./web/node_modules/.bin/tsc -p tsconfig.json --noEmit
nsh check
nsh test App.test.tsx
cargo test --manifest-path ext/halo-native/Cargo.toml

# 2. 本地安装 .app（需自行配置 macOS 签名环境）
./scripts/install-macos.sh
```

> 仓库内 `web/` 目录为项目介绍页与配套 Cloudflare Workers 配置（默认绑定域名与密钥均不在仓库中，如需自建部署请替换为自己的配置）。
