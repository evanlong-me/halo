# Halo 仓库开发、更新与发布规则

本仓库同时包含 **macOS 桌面端应用**（根目录 `App.tsx`、`src/`、`ext/halo-native/`、`scripts/`、`nsh.json`）与 **Web 官网**（`web/` 目录，含 `/updates/` R2 自动更新分发路由）。两者必须严格分离构建、提交、推送与发布流程。

> **安全红线**：NSH 自动更新签名私钥、内测 License Ed25519 私钥、下载签名密钥及 Webhook/Admin 密钥全部保存在本机 `~/.halo-release-keys/`，**严禁**复制到仓库内、回显明文或提交至 Git。

## 0. 管理后台架构原则：只做项目级 Skill 后台，不做可视化 Web Admin

- **禁止建设 Web 管理员可视化后台**：严禁在 `web/` 中新增 `/admin` 页面、管理员登录页或任何面向运营/管理员的后台可视化 UI。
- **统一使用项目级 Skill 后台**：所有运营与运维操作（内测名单查询、大盘统计、单机绑定核查、换机解绑、内测白名单/撤销、内测名额扩容、国内 CDN 加速配置、下载与反馈排查等）统一通过项目级 Skill [`.agents/skills/halo-admin/SKILL.md`](.agents/skills/halo-admin/SKILL.md) 及其配套 CLI 脚本 [`.agents/skills/halo-admin/scripts/halo-admin.mjs`](.agents/skills/halo-admin/scripts/halo-admin.mjs) 完成。
- **新增管理能力的标准做法**：每当业务新增需要管理员介入的能力时，只做两件事：
  1. 在 `web/app/api/admin/` 下新增（或扩展）受 `BETA_ADMIN_SECRET` / `UPDATE_WEBHOOK_SECRET` 鉴权保护的后端 API（或 D1/R2 查询命令）；
  2. 同步补充到 `.agents/skills/halo-admin/scripts/halo-admin.mjs` 与 `.agents/skills/halo-admin/SKILL.md` 中，使其立即可通过自然语言召唤 Agent 执行。
- **变更类操作安全确认**：执行换机解绑（`unbind`）、撤销资格（`revoke`）、修改白名单或扩容上线前，应先 `inspect` 确认目标账号/状态，并在操作后回显结果摘要。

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
     - 自动递增 `nsh.json` 的 patch `version` 与 `build` 号，完成符号剥离 + Hardened Runtime 签名，同时生成 OTA 包（`.tar.gz`）与标准 macOS 内测安装包（`beta/Halo-<version>-macos-arm64.dmg` + `beta-installer.json`）上传至 Cloudflare R2（若配置了 `HALO_CN_MIRROR_SYNC_CMD` 会自动同步至中国大陆加速镜像）；用户端通过内置更新器直接下载替换并重启即可完成升级（保留本机 TCC 权限）。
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
