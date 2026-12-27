# Contributing to Halo

Thanks for checking out Halo! This repo contains both the native macOS desktop app (root, `src/`, `tests/`, `ext/halo-native/`) and the website (`web/`).

## Prerequisites

- **macOS 14.0+ on Apple Silicon** (for building/running the desktop app)
- **Rust** (`rustup`, toolchain pinned in `rust-toolchain.toml`)
- **[Native Shell (`nsh`)](https://nsh.dev)** CLI
- **Node.js 22+ & pnpm** (for `web/`)

## Verification

Run the checks for the area you changed:

```sh
# Desktop
nsh check
nsh test App.test.tsx
cargo test --manifest-path ext/halo-native/Cargo.toml

# Website
cd web && pnpm install && pnpm typecheck && pnpm test && pnpm lint
```

## Pull Requests

- Keep desktop app changes and `web/` changes in separate commits/PRs when possible.
- Do not commit secrets, API keys, or local signing keys.
- Run the relevant checks above before opening a PR (CI runs them automatically).
