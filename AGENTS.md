# Halo 仓库开发、更新与发布规则

本仓库同时包含 **macOS 桌面端应用**（根目录 `App.tsx`、`src/`、`ext/halo-native/`、`nsh.json`）与 **Web 官网**（`web/` 目录，含 `/updates/` R2 自动更新分发路由）。两者必须严格分离提交与推送，所有测试、OTA 更新、DMG 发版与 Web 部署均由 GitHub Actions CI/CD 统一执行。

> **安全红线**：NSH 自动更新签名私钥及 Webhook 密钥统一存放在 GitHub Actions Secrets（本机 `~/.halo-release-keys/` 仅作离线备份），**严禁**复制到仓库内、回显明文或提交至 Git。

## 1. 桌面端（Halo.app）标准交付流程

1. **校验与测试（CI 为权威门禁）**
   - 推送 `main` 或手动触发后，[`.github/workflows/ci.yml`](.github/workflows/ci.yml) 会自动在本地 Apple Silicon 自托管 runner（`[self-hosted, macOS, ARM64, halo-mac]`，仅响应 `push` / tag / `workflow_dispatch`，不对外部 PR 开放）上执行 `nsh check`、`tsc -p tsconfig.json --noEmit`、`nsh test App.test.tsx`、`cargo check --manifest-path ext/halo-cursor/Cargo.toml` 与 `cargo test --manifest-path ext/halo-native/Cargo.toml`；Web 校验与 Cloudflare Workers 部署继续在 `ubuntu-latest` 上运行。
   - 本地开发如需快速预检，可按需运行上述单条命令（注意不要用无参 `nsh test`，它会误扫 `web/lib/*.test.ts`）。
2. **提交并推送**
   - 仅 `git add` 桌面端相关文件与根目录配置，确认无 `web/` 改动混入后直接 `git commit` 并 `git push origin main`。
   - **禁止**在计划打 tag 发版的 commit message 中写入 `[skip ci]`（否则 GitHub Actions 会跳过该 tag 触发的 Release workflow）。
3. **发版与 OTA 更新（全在 GitHub Actions）**
   - **全量发版（公开 DMG + R2 全量壳 OTA + Webhook）**：递增 `nsh.json` 的 `version` 与 `build`，并在 [`CHANGELOG.md`](CHANGELOG.md) 中新增 `## [v<version>] - YYYY-MM-DD` 具体更新条目（禁止只留空 compare 链接），提交并推送 `main`，等 `CI` 跑完（避免与 `Release` 在同一台 self-hosted runner 上排队），再打并推送 `v<version>` tag；[`.github/workflows/release.yml`](.github/workflows/release.yml) 会通过 [`scripts/extract-release-notes.mjs`](scripts/extract-release-notes.mjs) 自动提取结构化更新日志（若 `CHANGELOG.md` 暂未补充则按 Conventional Commits 自动兜底汇总）、完成校验打包签名、发布 `Halo-<version>-macos-arm64.dmg` 与 `SHA256SUMS.txt` 至 GitHub Releases、上传 `.tar.gz` 与签名 `latest.json` 至 Cloudflare R2 并触发客户端实时推送 Webhook。
   - **热更新 OTA（仅改动 TS/TSX，不改 Rust 原生桥）**：递增 `nsh.json` 的 `build` 并推送 `main` 后，执行 `gh workflow run release.yml -f mode=hot -f notes "<简短中文更新说明>"`（或在 GitHub Actions UI 手动触发 `Release` 选择 `hot`），自动打包签名 `.nshpkg` 与 `latest.json` 上传至 R2 并触发 Webhook。

## 2. Web 端（`web/`）标准交付流程（与桌面端分开提交与推送）

1. **校验与测试**
   - 本地可按需在 `web/` 下运行 `pnpm typecheck && pnpm test && pnpm lint`；推送后 [`.github/workflows/ci.yml`](.github/workflows/ci.yml) 会自动执行完整校验。
2. **自动单独提交并推送**
   - **严格分开提交与推送**：桌面端改动与 `web/` 改动**不要混在同一个 commit 中提交或一起推送**。
   - `web/` 相关 commit 统一使用 `(web)` scope（如 `feat(web): ...`、`fix(web): ...`、`style(web): ...`）。
   - 确认仅含 `web/` 改动后直接 `git add web/`、`git commit` 并 `git push origin main`。
3. **自动部署到 Cloudflare Workers**
   - `web/` 改动推送至 `main` 且 `Web (typecheck, test, lint)` 绿灯后，CI 的 `deploy-web` job 会自动执行 `pnpm run deploy` 上线 Cloudflare Workers（需要配置 `CLOUDFLARE_API_TOKEN` 与 `CLOUDFLARE_ACCOUNT_ID` Secrets）。

## 3. 「眼-手-嘴合一」实时视频流、语音与行动同步架构原则（通用「人感」红线，禁止后续优化回退）

Halo 在 Live 实时语音、按住说话（PTT）与文本控制模式下，**眼睛（5fps 实时视频流）、嘴（流式语音）与手（桌面行动）必须共享同一套统一节拍，保持真人般的自然对齐、语气稳定、声学连贯与视觉实时感**。后续任何重构或性能优化都必须严格遵守以下红线：

1. **一套通用模型覆盖所有工具，禁止重引小语言模型或按工具拆补丁**
   - 记事本/输入框打字（`keyboard_type`）、屏幕写字画图（`annotate_screen`）、点击、滚动、切应用等所有可见桌面动作（`isVisibleDesktopActionTool`）统一复用 [`LiveSpeechBeatScheduler`](src/agent/live/beat-scheduler.ts) 与 [`LiveVisualSyncController`](src/agent/live/visual-sync.ts) 的统一节拍模型，禁止再为单个工具单独打时序补丁。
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
   - [`StreamingSpeechChunker`](src/agent/voice/chunker.ts) 必须保留 `isHangingClauseFragment` 防悬挂连接词/介词切分，并保持 26 字以内完整短句不被强行切碎。
   - 必须通过 `resolveBeatClauseInstruct` 与 `buildContinuityVoiceInstruct` 保持**同节拍锁定底色语气、遇情绪转折（提问/报错/完成）自然变调、自然收口后跨步顺畅衔接**，禁止退回逐句孤立推断 `instruct` 造成句中突兀跳调。
6. **实时视频流零截屏联动（眼管嘴 + 眼管手 + 动态落稳）**
   - 画面感知**必须基于持久化 5fps `SCStream` 实时视频流**，严禁退化回按次离散截屏或放宽 `maxFrameAgeMs` 到数秒级陈旧缓存（实时取帧上限保持 `<= 400ms`）。
   - 通过原生零编码视觉脉搏 [`capture_stream_pulse_json`](ext/halo-native/src/macos_capture/stream.rs)（`<0.1ms`、零 JPEG 编码，输出 `seq / motionActive / quietMs / driftRatio / frontmostChangedSinceBaseline`）驱动 [`LiveVisualSyncController`](src/agent/live/visual-sync.ts)：
     - **眼管嘴 & 清旧标注**：非自身动作窗口内发生外部场景突变（窗口切换或 `driftRatio >= 0.26`）时，立刻软收口过期旧话并自动清除不再匹配当前页面的 `annotate_screen` 标注；
     - **眼管手（Pre-Action Visual Guard）**：执行坐标/焦点敏感操作（点击、拖拽、打字、屏幕标注）前零延迟校验实时流基线，发现思考期或连招中途意外切窗/画面剧变时自动刹停并同步最新视频流帧，绝不盲点盲敲；
     - **动态落稳（Motion-Aware Settling）**：页面仍在加载/动画重绘时顺势多跟一小拍（`copyFreshImageAfterActionWithBudgetMs` 配合 `motionActive`），并将 `video_stream=settled/animating` 态势注入模型上下文，避免对着半渲染画面抢话或误判。
   - 每次涉及实时视频流、语音切句或行动循环的改动，必须保留并通过 `tests/`（由 `App.test.tsx` 聚合执行）中 `StreamingSpeechChunker`、`LiveSpeechBeatScheduler` 与 `LiveVisualSyncController` 的回归测试以及 `cargo test --manifest-path ext/halo-native/Cargo.toml`。
