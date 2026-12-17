# Halo 仓库开发、更新与发布规则

本仓库同时包含 **macOS 桌面端应用**（根目录 `App.tsx`、`src/`、`ext/halo-native/`、`scripts/`、`nsh.json`）与 **Web 官网**（`web/` 目录，含 `/updates/` R2 自动更新分发路由）。两者必须严格分离构建、提交、推送与发布流程。

> **安全红线**：NSH 自动更新签名私钥保存在本机 `~/.halo-release-keys/`，**严禁**复制到仓库内或提交至 Git。

## 1. 桌面端（Halo.app）标准交付流程

每次修改桌面端代码后，按以下顺序执行：

1. **校验与测试**
   - `./web/node_modules/.bin/tsc -p tsconfig.json --noEmit`
   - `nsh check`
   - `nsh test App.test.tsx`（注意不要用无参 `nsh test`，它会误扫 `web/lib/*.test.ts`）
   - 若改动了 `ext/halo-native/`，额外执行 `cargo test --manifest-path ext/halo-native/Cargo.toml`
2. **统一通过 OTA 发版（由客户端应用内更新，不要擅自强杀重装用户的 `/Applications/Halo.app`）**
   - **纯 TS/TSX 改动（未改动 `ext/halo-native/`、`nsh.json` 原生能力或 NSH Runtime）**：
     - 直接执行：`./scripts/release.sh --hot --bump-build --notes "<简短中文更新说明>"`
     - 自动递增 `nsh.json` 的 `build` 号、打包签名 `.nshpkg` 热更新包并上传至 Cloudflare R2（`https://halo.evanlong.me/updates/latest.json`）；用户端应用内检测并一键重启即可生效，不改动 `/Applications/Halo.app`。
   - **改动了 Rust 原生桥（`ext/halo-native/`）、`nsh.json` 权限/原生配置、或升级 NSH Runtime**：
     - 直接执行：`./scripts/release.sh --full --bump-build --notes "<简短中文更新说明>"`
     - 自动递增 `nsh.json` 的 patch `version` 与 `build` 号，打包并用持久化证书 `"Halo Local Code Signing"` 稳定签名完整 `Halo.app`（`.tar.gz`）上传至 Cloudflare R2，用户端通过内置更新器直接下载替换并重启即可完成升级（保留本机 TCC 权限）。
   - `./scripts/install-macos.sh` **仅用于全新机器首次装壳**或用户明确要求本机直接覆盖安装时，日常改动一律走 `./scripts/release.sh` 正常发版。
3. **自动提交并推送桌面端代码**
   - 确认发版成功后，**无需等待用户再次确认**，直接 `git add`（仅包含桌面端相关文件与根目录配置，如递增后的 `nsh.json`）、`git commit` 并 `git push origin main`。

## 2. Web 端（`web/`）标准交付流程（与桌面端分开提交与推送）

每次修改 `web/` 端代码后，按以下顺序自动完成，**做完并校验通过后必须自动提交并推送，不要停下来等用户催促**：

1. **校验与测试**（在 `web/` 目录下执行）
   - `pnpm typecheck && pnpm test && pnpm lint`
2. **自动单独提交并推送**
   - **严格分开提交与推送**：桌面端改动与 `web/` 改动**不要混在同一个 commit 中提交或一起推送**。
   - `web/` 相关 commit 统一使用 `(web)` scope（如 `feat(web): ...`、`fix(web): ...`、`style(web): ...`）。
   - 校验通过后直接 `git add web/`、`git commit` 并 `git push origin main`。
3. **部署到 Cloudflare Workers**
   - 在 `web/` 目录下执行 `pnpm run deploy`（注意不要用 `pnpm deploy`，那是 pnpm 内置子命令；仅在需要手动部署上线时执行，推送 `origin/main` 始终自动执行）。
