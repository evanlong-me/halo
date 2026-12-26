---
name: halo-admin
description: >-
  Project-level Skill Admin Console (Halo Skill 后台) for operating Halo's closed beta,
  waitlist, 1:1 Mac device bindings, installer distribution, China CDN mirror, and user feedback
  without any web admin UI. Use whenever the user asks to inspect a beta user, unbind/reset a
  user's Mac device (换机解绑), whitelist or revoke beta access (加白/封禁/撤销内测), check waitlist
  rankings or beta stats (查内测数据/名单/绑定设备/下载记录/用户反馈), expand the beta cap
  (内测扩容), or configure the China acceleration mirror (国内下载加速).
---

# Halo Skill 后台（项目级运维与内测管理）

Halo **不建设 Web 管理员可视化后台**；本 Skill 即为 Halo 唯一的管理员后台入口，通过受鉴权的线上 Admin API（`/api/admin/beta`）与 Cloudflare D1/Workers CLI 统一管理内测业务。

## 核心原则

1. **绝不回显明文密钥**：脚本自动读取本机 `~/.halo-release-keys/webhook.secret`（或环境变量 `HALO_ADMIN_SECRET`），严禁打印密钥本身。
2. **变更先核查**：执行 `unbind`（换机解绑）、`whitelist`（手动加白）、`revoke`（撤销资格）等写操作前，先对目标邮箱执行 `inspect` 确认当前排位与绑定设备，再执行变更并向用户汇报结果。
3. **持续沉淀**：每当 `web/app/api/admin/` 新增管理员能力时，同步扩展 `./scripts/halo-admin.mjs` 与本文件，严禁新建 `/admin` 前端页面。

---

## 统一 CLI 入口

所有常用管理操作封装在 [halo-admin.mjs](./scripts/halo-admin.mjs) 中（仓库根目录直接运行）：

```bash
node .agents/skills/halo-admin/scripts/halo-admin.mjs <command> [args]
```

### 1. 内测用户与单机绑定管理（走线上 `/api/admin/beta`）

| 场景 | 命令 | 说明 |
| :--- | :--- | :--- |
| 核查单个用户 | `node .agents/skills/halo-admin/scripts/halo-admin.mjs inspect <email>` | 查看候补位次 `#xxx`、内测资格状态、`beta_override`、当前绑定 Mac 与活跃时间 |
| **换机解绑** | `node .agents/skills/halo-admin/scripts/halo-admin.mjs unbind <email>` | 清空该账号的 1:1 硬件绑定记录，用户可在新 Mac 上重新登录绑定 |
| **手动加白** | `node .agents/skills/halo-admin/scripts/halo-admin.mjs whitelist <email>` | 即使排位 > 100 也放行下载与 App 登录（`beta_override = 1`） |
| **撤销资格** | `node .agents/skills/halo-admin/scripts/halo-admin.mjs revoke <email>` | 立即撤销下载与 App 授权，客户端下次心跳自动锁回登录门禁（`beta_override = -1`） |
| 恢复默认规则 | `node .agents/skills/halo-admin/scripts/halo-admin.mjs reset-override <email>` | 恢复按名单顺序前 `BETA_ELIGIBLE_LIMIT` 自动判定（`beta_override = 0`） |
| **内测发版通知（预览名单）** | `node .agents/skills/halo-admin/scripts/halo-admin.mjs notify-beta --dry-run` | 预览待发送的内测发版通知名单（默认自动去重，仅含前 100 名及白名单且尚未发过通知的用户） |
| **内测发版通知（发测试预览）** | `node .agents/skills/halo-admin/scripts/halo-admin.mjs notify-beta --test-email mail@evanlong.me` | 仅向指定测试邮箱发送 1 封 `[预览]` 邮件，不写入已发送去重表 |
| **内测发版通知（正式群发）** | `node .agents/skills/halo-admin/scripts/halo-admin.mjs notify-beta --send [--notes "..."]` | 向所有待通知内测用户发送双语发版通知邮件（附 `?beta=download` 直达链接）并记录到 `beta_invite_notifications` 去重；加 `--email <email>` 可单发，加 `--force` 可重发 |
| **开源与作废券通知（预览/发送）** | `node .agents/skills/halo-admin/scripts/halo-admin.mjs notify-open-source [--dry-run\|--send] [--test-email <email>] [--email <email>]` | 向全部活跃候补用户发送 MIT 开源公告与 50% 通用折扣券作废通知邮件（默认 `--dry-run`） |

> **群发安全规范**：执行 `notify-beta --send` 群发前，**必须**先运行 `notify-beta --dry-run` 向用户展示本次待发送人数与名单摘要，经用户明确确认后再执行 `--send`。

### 2. 线上版本与大盘数据查询（只读）

| 场景 | 命令 | 说明 |
| :--- | :--- | :--- |
| 线上安装包状态 | `node .agents/skills/halo-admin/scripts/halo-admin.mjs status` | 查看当前开放名额、最新 `.dmg` 版本、文件大小、SHA-256 及全球/中国线路状态 |
| 运营总览大盘 | `node .agents/skills/halo-admin/scripts/halo-admin.mjs stats` | 汇总远端 D1 的候补总数、白名单/撤销数、已绑定 Mac 数、总下载次数与待处理反馈数 |
| 候补与内测名单 | `node .agents/skills/halo-admin/scripts/halo-admin.mjs waitlist --limit 30 --offset 0` | 按真实排队位次 `#001..#100` 列出用户、资格与设备绑定状态 |
| 已绑定设备列表 | `node .agents/skills/halo-admin/scripts/halo-admin.mjs bindings --limit 30` | 查看已激活绑定 Mac 的账号、机型、系统版本、App 版本与最近心跳 |
| 安装包下载审计 | `node .agents/skills/halo-admin/scripts/halo-admin.mjs downloads --limit 30` | 查看最近下载记录（账号、版本、路线 `global`/`cn`、国家/地区、时间） |
| 用户反馈列表 | `node .agents/skills/halo-admin/scripts/halo-admin.mjs feedback --limit 20` | 查看桌面端提交的云端反馈工单（`ticket_id`、分类、标题、版本、状态） |

---

## 3. 内测扩容与国内加速镜像配置

### 扩容内测名额（例如 100 -> 200）

1. 编辑 `web/wrangler.jsonc` 中的 `vars.BETA_ELIGIBLE_LIMIT`（如改为 `"200"`）。
2. 在 `web/` 目录按标准 Web 交付流程校验、单独提交推送并部署：
   ```bash
   cd web && pnpm typecheck && pnpm test && pnpm lint && pnpm run deploy
   ```
3. 执行 `node .agents/skills/halo-admin/scripts/halo-admin.mjs status` 确认 `betaLimit` 已生效。

### 接入中国大陆下载加速镜像（阿里云 OSS/CDN、腾讯云 COS/EdgeOne 等）

1. 在 `web/wrangler.jsonc` 的 `vars` 中配置镜像根路径与鉴权模式：
   - `BETA_CN_MIRROR_BASE_URL`: 例如 `"https://cn-dl.yourdomain.com/halo"`（需包含镜像存放 `beta/Halo-...dmg` 的前缀）
   - `BETA_CN_SIGNING_MODE`: `"aliyun_cdn_type_a"` | `"tencent_cdn_type_a"` | `"query_hmac"` | `"none"`
2. 若启用 URL 鉴权，写入 Worker Secret（严禁写入代码库）：
   ```bash
   cd web && printf '%s' '<signing-secret>' | pnpm wrangler secret put BETA_CN_SIGNING_SECRET
   ```
3. 重新部署 `web/`（`pnpm run deploy`）后，中国大陆访客（`cf-ipcountry=CN`）将自动推荐并切换至中国大陆加速线路。
4. 后续执行桌面端全量发版时，传入 `HALO_CN_MIRROR_SYNC_CMD` 即可在上传 R2 的同时自动将 `$HALO_DMG_PATH` 同步到国内桶的 `$HALO_DMG_KEY` 路径。

---

## 4. 校验动作

任何管理写操作执行完成后，都应：
1. 检查返回 JSON 中 `"ok": true`；
2. 用简洁表格或要点向用户反馈最终状态（如目标邮箱、排位 `#xxx`、操作前后绑定/资格状态）。
