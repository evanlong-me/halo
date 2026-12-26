<div align="center">
  <img src="./assets/icon.png" width="64" height="64" alt="Halo" />
  <h3 align="center">Halo</h3>
  <p align="center">
    Local-first macOS AI assistant that sees your screen, talks offline, and acts on your Mac.
    <br />
    <a href="https://halo.evanlong.me">Website</a> ·
    <a href="https://github.com/evanlong-me/halo/releases/latest">Releases</a> ·
    <a href="./README.zh-CN.md">简体中文</a> ·
    <a href="./LICENSE">MIT License</a>
  </p>
  <img src="./web/public/og-halo.jpg" width="820" alt="Halo" />
</div>

## Features

- **Screen control & visual guidance** — Click, type, and work across apps, web, and displays, or simply draw circles on screen to point the way.
- **Push-to-talk & live voice** — Hold a hotkey to speak or start a live voice call with echo cancellation and offline speech support.
- **Local memory & read-only notes** — Keeps plain-text memory on your Mac and mounts existing Obsidian or notes folders read-only.
- **Skills, MCP & 1-click replay** — Discovers `.agents` skills, connects MCP tools, and replays repeated workflows in one click.
- **Bring your own model** — Connects directly to OpenAI, Claude, Gemini, DeepSeek, Qwen, GLM, Kimi, Copilot, OpenRouter, or local models like Ollama. Keys stay on your Mac.

## Quick Start

### Download

Grab the latest Apple Silicon installer from [GitHub Releases](https://github.com/evanlong-me/halo/releases/latest), open the `.dmg`, and drag `Halo.app` into `/Applications`.

Because release builds are ad-hoc signed, if macOS blocks the first launch, run:

```sh
xattr -cr /Applications/Halo.app
```

### Build from Source

Requires **macOS 14+ (Apple Silicon)**, **Rust** (`rustup`), and **[nsh](https://nsh.dev)**.

```sh
git clone https://github.com/evanlong-me/halo.git
cd halo
./scripts/install-macos.sh
```

`install-macos.sh` builds `Halo.app`, signs it with a persistent local certificate in your keychain so macOS permissions survive rebuilds, and installs it to `/Applications/Halo.app`.

## Shortcuts & Permissions

| Action | Default |
| :--- | :--- |
| Show / hide Halo | `Ctrl + Space` |
| Push to talk | Hold `Right Option` |
| Live voice call | `Option + Space` |
| Stop / go back | `Esc` |

Halo uses 4 macOS permissions: **Accessibility**, **Screen Recording**, **Microphone**, and **Automation**.

## Development

```sh
./web/node_modules/.bin/tsc -p tsconfig.json --noEmit
nsh check
nsh test App.test.tsx
cargo test --manifest-path ext/halo-native/Cargo.toml
```

Diagnostic logs stay local on your Mac. Bug reports and feature requests are welcome via [GitHub Issues](https://github.com/evanlong-me/halo/issues).

## License

[MIT](./LICENSE)
