import { NextResponse } from "next/server";
import { HALO_PROVIDERS } from "@/lib/halo-catalog";
import { hasLocale, SITE_URL, type Locale } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const langParam = url.searchParams.get("lang")?.trim().toLowerCase() ?? "";
  const locale: Locale = hasLocale(langParam) ? langParam : "en";
  const isEn = locale === "en";

  const providerLines = HALO_PROVIDERS.map((p) => {
    const cap = isEn ? p.connectionEn : p.connectionZh;
    return `- **${p.name}** (${cap})`;
  }).join("\n");

  const body = isEn
    ? `# Halo · Local-First Native Mac Desktop Assistant

> Local voice, local Markdown memory, Obsidian read-only vault mounting, hardware-bound encrypted credential vault, and 5fps live video screen control. Built for macOS 14+. Join the waitlist for priority beta access—first 100 receive a single-use, never-expiring 50% universal voucher by email.

Built by [Evan Long](https://evanlong.me/en).

## Core Pages

- [Halo Waitlist (English)](${SITE_URL}/en): Early-access waitlist and interactive product preview
- [Halo Waitlist (Chinese)](${SITE_URL}/zh): 中文版 Halo 首批内测候补与交互演示
- [Terms of Service](${SITE_URL}/en/terms): Licensing, waitlist, and refund terms (Zesto, LLC)
- [Privacy Policy](${SITE_URL}/en/privacy): Local-first desktop privacy and minimal waitlist data policy
- [Sitemap](${SITE_URL}/sitemap.xml): Bilingual XML sitemap

## Key Capabilities & Local-First Advantages

- **5fps Live Video Sync (Eye-Hand-Mouth Aligned)**: Persistent macOS SCStream visual pipeline with sub-millisecond visual pulse, pre-action visual guard, motion-aware settling, token-level speculative cursor pre-move, and soft pen lift on interruption.
- **On-Device Offline Voice & Full-Duplex AEC**: Qwen3-ASR 0.6B pure-C Accelerate engine for offline bilingual & dialect speech recognition, Qwen3-TTS 1.7B MLX 24kHz synthesis, and pure-Rust CoreAudio with WebRTC AEC3 echo cancellation so you can talk on speakers and interrupt anytime.
- **Local Plain-Markdown Memory & Self-Evolution**: \`~/.halo/memory/\` stores PROFILE.md, SOUL.md, and structured MEMORY.md in plain text with code-enforced protection locks, correction learning, idle Merge-before-Delete distillation, and 1-click rollback.
- **Built-in Personal Wiki + Read-Only Obsidian Vault**: Incrementally compiles local topic notes with \`_index.md\` wiki links and mounts existing Obsidian vaults strictly read-only with zero prompt bloat.
- **Skills & MCP Open Ecosystem**: Follows the open \`agentskills.io\` \`SKILL.md\` standard (auto-discovering \`~/.agents/skills\`, \`~/.claude/skills\`, \`~/.codex/skills\`), auto-crystallizes repeated workflows, supports HTTP/SSE and local stdio MCP, and imports configs from Claude Desktop, Claude Code, Cursor, and Antigravity in one click.
- **Hardware-Bound Encrypted Vault & Minimal Permissions**: API keys and OAuth tokens are encrypted locally via AES-256-CBC + HMAC-SHA256 bound to device hardware. Direct provider connections with zero proxy. Only 4 macOS permissions—preserved across OTA updates.
- **Dual-Brain Decision Slot & Quiet Initiative**: Optional fast sidecar decision model (TypeSafe Jev, Gemini Decision, DeepSeek Flash, GPT-6 Luna, Claude Haiku) for visual checks and interrupt routing; restrained proactive help governed by a strict silence budget.

## Supported Models, Subscriptions & Gateways

${providerLines}
`
    : `# Halo · 本地优先的 Mac 桌面智能助手

> 本地离线语音、纯 Markdown 记忆、Obsidian 只读知识库挂载、硬件绑定加密保险箱与 5fps 实时视频流操控。原生适配 macOS 14+。加入候补可优先获得 macOS 内测资格，前 100 位随邮件获赠一次性、永不过期的 50% 通用折扣券。

由 [Evan Long](https://evanlong.me/zh) 构建。

## 核心页面

- [Halo 首批内测候补（中文）](${SITE_URL}/zh): 首批内测候补注册与交互预览
- [Halo Waitlist (English)](${SITE_URL}/en): English waitlist and product preview
- [服务条款](${SITE_URL}/zh/terms): 候补权益、授权许可与退款约定（Zesto, LLC）
- [隐私政策](${SITE_URL}/zh/privacy): 本机隐私优先与极简候补数据说明
- [站点地图](${SITE_URL}/sitemap.xml): 中英双语 XML 站点地图

## 核心特性与本地优先优势

- **5fps 实时视频流协同（眼-手-嘴合一）**：基于持久化 macOS SCStream 实时视频流与 <0.1ms 零编码视觉脉搏，支持操作前防盲点校验、动态落稳、Token 级光标抢跑预移以及打断时约 64ms 柔和收笔抬手。
- **本机离线语音与抗回声全双工**：内嵌 Qwen3-ASR 0.6B（纯 C + Apple Accelerate）中英与方言离线识别、Qwen3-TTS 1.7B MLX 24kHz 无损播报，以及纯 Rust CoreAudio + WebRTC AEC3 回声消除，外放也能随时插话打断。
- **纯 Markdown 本地记忆与自进化**：记忆落盘于 \`~/.halo/memory/\`（PROFILE.md / SOUL.md / MEMORY.md），支持纠错沉淀、代码级保护锁、闲置无损蒸馏与一键回滚。
- **内置个人 Wiki 与 Obsidian 只读挂载**：增量整理双链专题笔记，并支持只读挂载现有 Obsidian Vault 或文稿目录，零 Prompt 膨胀。
- **Skills 与 MCP 开放生态一键互通**：兼容开放 \`SKILL.md\` 标准（自动识别 \`~/.agents/skills\`、\`~/.claude/skills\`、\`~/.codex/skills\`），常用流程自动结晶，支持远程 HTTP/SSE 与本机 stdio MCP，并一键导入 Claude Desktop、Claude Code、Cursor、Antigravity 配置。
- **硬件绑定加密保险箱与免重授更新**：密钥与 OAuth 凭证经本机硬件绑定 AES-256-CBC + HMAC-SHA256 加密存储，直连官方服务商零中转；仅需 4 项系统权限，OTA 更新免重授。
- **独立决策模型槽位与克制主动感知**：支持挂载 TypeSafe Jev、Gemini Decision、DeepSeek Flash 等快模型负责视觉校验与意图路由；点开瞬间感知上下文，严守静默预算不打扰。

## 支持的模型、订阅与套餐

${providerLines}
`;

  return new NextResponse(body, {
    headers: {
      "content-type": "text/markdown; charset=utf-8",
      "cache-control": "public, max-age=300, stale-while-revalidate=600",
      "x-robots-tag": "noindex",
    },
  });
}
