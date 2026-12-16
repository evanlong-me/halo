# Halo 仓库开发、安装与发布规则

本仓库同时包含 **macOS 桌面端应用**（根目录 `App.tsx`、`src/`、`ext/halo-native/`、`scripts/`、`nsh.json`）与 **Web 官网**（`web/` 目录）。两者必须严格分离构建、提交、推送与发布流程。

## 1. 桌面端（Halo.app）标准交付流程

每次修改桌面端代码后，按以下顺序执行：

1. **校验与测试**
   - `./web/node_modules/.bin/tsc -p tsconfig.json --noEmit`
   - `nsh check`
   - `nsh test App.test.tsx`（注意不要用无参 `nsh test`，它会误扫 `web/lib/*.test.ts`）
   - `cargo test --manifest-path ext/halo-native/Cargo.toml`
2. **重新打包、稳定签名并安装到 `/Applications/Halo.app`**
   - 执行 `./scripts/install-macos.sh`
   - 该脚本会自动完成 `nsh package --target macos`、使用本地持久化证书 `"Halo Local Code Signing"` 签名（保留 macOS TCC 辅助功能/屏幕录制/麦克风/自动化权限，无需重新勾选）、清理旧进程、安装到 `/Applications/Halo.app` 并启动应用。
3. **自动提交并推送桌面端代码**
   - 确认 `./scripts/install-macos.sh` 安装成功后，**无需等待用户再次确认**，直接 `git add`（仅包含桌面端相关文件与根目录配置）、`git commit` 并 `git push origin main`。

## 2. Web 端（`web/`）标准交付流程（与桌面端分开提交与推送）

每次修改 `web/` 端代码后，按以下顺序自动完成，**做完并校验通过后必须自动提交并推送，不要停下来等用户催促**：

1. **校验与测试**（在 `web/` 目录下执行）
   - `pnpm typecheck && pnpm test && pnpm lint`
2. **自动单独提交并推送**
   - **严格分开提交与推送**：桌面端改动与 `web/` 改动**不要混在同一个 commit 中提交或一起推送**。
   - `web/` 相关 commit 统一使用 `(web)` scope（如 `feat(web): ...`、`fix(web): ...`、`style(web): ...`）。
   - 校验通过后直接 `git add web/`、`git commit` 并 `git push origin main`。
3. **部署到 Cloudflare Workers**
   - `pnpm deploy`（仅在需要手动部署上线时执行；推送 `origin/main` 始终自动执行）。
