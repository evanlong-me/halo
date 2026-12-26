<div align="center">

<img src="./assets/icon.png" width="76" height="76" alt="Halo icon" />

# Halo

**Local-first native macOS AI desktop assistant.**

Live screen awareness, offline bilingual voice, a 120Hz virtual cursor with click-through annotations, and direct access to 20+ models and subscriptions — all staying right on your Mac.

<p>
  <a href="https://github.com/evanlong-me/halo/actions/workflows/ci.yml"><img src="https://github.com/evanlong-me/halo/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="https://github.com/evanlong-me/halo/releases/latest"><img src="https://img.shields.io/github/v/release/evanlong-me/halo?style=flat-square&color=236c4e" alt="Latest Release" /></a>
  <a href="https://halo.evanlong.me"><img src="https://img.shields.io/badge/Website-halo.evanlong.me-1b2a23?style=flat-square" alt="Website" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-236c4e?style=flat-square" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/macOS-14%2B-111827?style=flat-square" alt="macOS 14+" />
  <img src="https://img.shields.io/badge/Arch-Apple%20Silicon-111827?style=flat-square" alt="Apple Silicon" />
</p>

<p>
  <strong>English</strong> · <a href="./README.zh-CN.md">简体中文</a>
</p>

<br />

<img src="./web/public/og-halo.jpg" width="840" alt="Halo banner" />

</div>

## Highlights

- **Native AppKit HUD & 120Hz Virtual Cursor** — Borderless transparent floating panel, menu bar tray, and a smooth spring-physics virtual cursor with click-through hand-drawn circles and callouts directly on screen.
- **5fps `SCStream` Live Vision & Eye-Hand-Mouth Sync** — Continuous ScreenCaptureKit frame stream with zero-encoding motion pulse checks. Pauses before blind clicks when windows shift, stops outdated speech naturally at clause boundaries, and waits for loading screens to settle.
- **Offline Voice & Full-Duplex Live Calls** — Optional on-demand local ASR/TTS (English, Chinese, and common dialects) with acoustic echo cancellation so you can speak on speakers and interrupt anytime.
- **Plain-Text Memory & Read-Only Vault Mounting** — Human-readable local memory under `~/.halo/memory/` with protection locks, backups before idle cleanup, and read-only access to your existing Obsidian or notes folder.
- **Skills, MCP & Reusable Trajectories** — Auto-discovers `.agents` skills (`~/.halo/skills`, `~/.agents/skills`, `~/.claude/skills`, `~/.codex/skills`, `~/.gemini/antigravity/skills`), includes HTTP/SSE + Rust stdio MCP clients, and replays saved workflows in one click.
- **BYOK Across 20+ Models & Subscriptions** — Connects directly from your Mac to OpenAI, Anthropic Claude, Google Gemini, Qwen, DeepSeek, GLM, Kimi, Doubao, MiniMax, ChatGPT/Copilot OAuth, OpenRouter, or local OpenAI-compatible endpoints (e.g. Ollama). Keys are encrypted locally.

## Quick Start

### Download Prebuilt DMG

Download the latest Apple Silicon installer from [GitHub Releases](https://github.com/evanlong-me/halo/releases/latest), open the `.dmg`, and drag `Halo.app` into `/Applications`.

Because open-source release builds are ad-hoc signed (not Apple-notarized), if macOS Gatekeeper blocks first launch, run:

```sh
xattr -cr /Applications/Halo.app
```

### Build from Source

Requirements: **macOS 14.0+ (Apple Silicon)**, **Rust** (`rustup`), and **[Native Shell (`nsh`)](https://nsh.dev)**.

```sh
git clone https://github.com/evanlong-me/halo.git
cd halo
./scripts/install-macos.sh
```

`install-macos.sh` packages `Halo.app`, creates a persistent local code-signing identity (`Halo Local Code Signing` in your login keychain), and installs to `/Applications/Halo.app` so subsequent rebuilds keep your macOS permissions intact.

## Shortcuts & Permissions

### Default Shortcuts

| Action | Shortcut |
| :--- | :--- |
| Show / hide Halo | `Ctrl + Space` |
| Push to talk | Hold `Right Option` |
| Toggle full-duplex live call | `Option + Space` |
| Stop current task / go back | `Esc` |

### Required macOS Permissions

| Permission | Purpose |
| :--- | :--- |
| **Accessibility** | Virtual cursor clicks, typing, and global hotkeys |
| **Screen Recording** | Live 5fps `SCStream` screen awareness |
| **Microphone** | Push-to-talk and live voice calls |
| **Automation** | Window inspection and AppleScript app control |

## Repository Structure

```text
.
├── App.tsx                 # Desktop app entrypoint, tray, shortcuts, and windows
├── src/
│   ├── agent/              # Live sync, speech scheduler, tools, memory, MCP, logger
│   ├── llm/                # Provider registry, streaming transports, OAuth, routing
│   └── ui/                 # Floating HUD, trajectories, permissions, and settings
├── ext/halo-native/        # Rust + Objective-C/Python bridge (SCStream, cursor, audio)
├── scripts/                # Local macOS install, DMG packaging, and release scripts
└── web/                    # Marketing site (halo.evanlong.me) on Next.js + Cloudflare Workers
```

## Development & Testing

```sh
# Desktop typecheck, check & tests
./web/node_modules/.bin/tsc -p tsconfig.json --noEmit
nsh check
nsh test App.test.tsx

# Native Rust extension tests
cargo test --manifest-path ext/halo-native/Cargo.toml
```

Diagnostic logs stay strictly local on your Mac (`logs_query` tool / JSONL files). To report a bug or share an idea, open a [GitHub Issue](https://github.com/evanlong-me/halo/issues).

## License

Released under the [MIT License](./LICENSE).
