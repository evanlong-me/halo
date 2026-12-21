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

## 3. 「眼-手-嘴合一」实时视频流、语音与行动同步架构原则（通用「人感」红线，禁止后续优化回退）

Halo 在 Live 实时语音、按住说话（PTT）与文本控制模式下，**眼睛（5fps 实时视频流）、嘴（流式语音）与手（桌面行动）必须共享同一套统一节拍，保持真人般的自然对齐、语气稳定、声学连贯与视觉实时感**。后续任何重构或性能优化都必须严格遵守以下红线：

1. **一套通用模型覆盖所有工具，禁止重引小语言模型或按工具拆补丁**
   - 记事本/输入框打字（`keyboard_type`）、屏幕写字画图（`annotate_screen`）、点击、滚动、切应用等所有可见桌面动作（`isVisibleDesktopActionTool`）统一复用 [`LiveSpeechBeatScheduler`](src/agent/local-live.ts) 与 [`LiveVisualSyncController`](src/agent/visual-sync.ts) 的统一节拍模型，禁止再为单个工具单独打时序补丁。
   - 禁止为解决“声画不同步 / 边说边写漂移”重新引入独立本地小语言模型（如已移除的 `Qwen3-0.6B` / System One）。
2. **双槽位浅缓冲 + 预判接力喂句（严禁退化回全量 FIFO 预灌）**
   - **槽位 A（In-Flight）**：当前正在 Qwen3-TTS 合成或 CoreAudio 播放的 1 个短句。
   - **槽位 B（Pending Queue）**：留在调度器内存里的待播短句（携带 `beatId` 与 `droppable` 标记）。
   - 仅在 `!ttsInFlight` 且 CoreAudio 剩余缓冲降入预判水位（过场句约 `1050ms`、必达句约 `1450ms`）时才按需喂下一句；既确保 ~500ms TTFA 无缝接力零空白卡顿，也**严禁**把多步过场话一次性全灌进 TTS/CoreAudio 或跨 `beatId` 贪婪合并成大块音频。
3. **句末自然软抢占（Soft Supersede）：不半字硬掐，也不卡手死等**
   - 只有真实用户开口打断（barge-in）、用户手动接管鼠标或会话终止时，才允许硬打断（`cancelAll` + `voiceStopSpeak`）。
   - Halo 自身推进到新步骤（新一步开口或执行可见桌面动作）或实时视频流发生外部场景突变时，必须调用 `supersedeOlderBeats(newBeatId)`：**槽位 A 正在说的短句顺着自然落音，槽位 B 中旧步骤尚未说出口的 `droppable` 过场句静默取消**；若新一步有话则紧贴槽位 A 尾音无缝接出，若新一步专心干活则说完眼前这半句自然收口，彻底杜绝“写到后面了，说还在前面”或“画面早切走了，嘴还在念旧页面”。
4. **必达内容保护与「耳听 / 界面 / 记忆」三端一致**
   - 最终收尾回复（无工具调用）、向用户提问/求确认/报错提醒（`isCriticalMidActionSpeech`）及清屏/挂断前的话必须标记为必达（`droppable: false`），**严禁被静默丢弃**；纯问答与最终回复允许同语气最多 ~68 字连贯合并以提升韵律。
   - 当旧步骤的未播尾句被自然收口时，必须同步将**实际已说出口的文本**回写至时间线与 `liveConversation`，避免界面显示或模型记忆中出现用户从未听过的“幽灵台词”。
5. **气口、语气与连贯性保护**
   - [`StreamingSpeechChunker`](src/agent/voice.ts) 必须保留 `isHangingClauseFragment` 防悬挂连接词/介词切分，并保持 26 字以内完整短句不被强行切碎。
   - 必须通过 `resolveBeatClauseInstruct` 与 `buildContinuityVoiceInstruct` 保持**同节拍锁定底色语气、遇情绪转折（提问/报错/完成）自然变调、自然收口后跨步顺畅衔接**，禁止退回逐句孤立推断 `instruct` 造成句中突兀跳调。
6. **实时视频流零截屏联动（眼管嘴 + 眼管手 + 动态落稳）**
   - 画面感知**必须基于持久化 5fps `SCStream` 实时视频流**，严禁退化回按次离散截屏或放宽 `maxFrameAgeMs` 到数秒级陈旧缓存（实时取帧上限保持 `<= 400ms`）。
   - 通过原生零编码视觉脉搏 [`halo_capture_stream_pulse_json`](ext/halo-native/helper/halo_bridge.m)（`<0.1ms`、零 JPEG 编码，输出 `seq / motionActive / quietMs / driftRatio / frontmostChangedSinceBaseline`）驱动 [`LiveVisualSyncController`](src/agent/visual-sync.ts)：
     - **眼管嘴 & 清旧标注**：非自身动作窗口内发生外部场景突变（窗口切换或 `driftRatio >= 0.26`）时，立刻软收口过期旧话并自动清除不再匹配当前页面的 `annotate_screen` 标注；
     - **眼管手（Pre-Action Visual Guard）**：执行坐标/焦点敏感操作（点击、拖拽、打字、屏幕标注）前零延迟校验实时流基线，发现思考期或连招中途意外切窗/画面剧变时自动刹停并同步最新视频流帧，绝不盲点盲敲；
     - **动态落稳（Motion-Aware Settling）**：页面仍在加载/动画重绘时顺势多跟一小拍（`copyFreshImageAfterActionWithBudgetMs` 配合 `motionActive`），并将 `video_stream=settled/animating` 态势注入模型上下文，避免对着半渲染画面抢话或误判。
   - 每次涉及实时视频流、语音切句或行动循环的改动，必须保留并通过 `App.test.tsx` 中 `StreamingSpeechChunker`、`LiveSpeechBeatScheduler` 与 `LiveVisualSyncController` 的回归测试以及 `cargo test --manifest-path ext/halo-native/Cargo.toml`。
