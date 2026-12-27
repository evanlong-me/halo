import { Window } from "nsh/desktop";
import { isVoiceInteractionMode, settings } from "../../../llm/providers";
import { Native } from "../../../native";
import { clearCursorActivity, CURSOR_PRIORITY, dispatchCursorCommand, retainSpatialCursorDwell, setCursorActivity, setCursorCircleHoldActive } from "../../cursor/status";
import { circleVirtualCursorAt, clearVirtualCursorAll, clearVirtualCursorCircleOnly, hideVirtualCursor, parseSketchStrokesDetailedArg, refreshVirtualCursorCircleHold, resolveScreenAnnotationStyle, resolveTargetCoords, scaleScreenPointToGlobal, setCursorStatus } from "../../cursor/coords";
import { realtimeLiveActive, realtimeLiveConnecting, realtimeLiveStatus } from "../../live/state";
import { isForbiddenGuiShellCommand } from "../action-guard";
import { stopRealtimeLiveCall } from "../realtime/session";
import { isLocalSpeechBusy, waitForLocalSpeechIdle } from "../../live/audio-telemetry";
import { readKnowledgeNote, saveKnowledgeNote, searchKnowledge } from "../../memory/knowledge";
import { forgetMemory, saveMemory, searchMemories, updateMemoryProfile, type MemoryCategory } from "../../memory";
import { loadSkillByName } from "../../tools/skills";
import { executeMcpTool, isMcpToolName } from "../../tools/mcp";
import { webFetch, webSearch } from "../../tools/web";
import { logEvent, queryLogs, type LogLevel, type LogModule } from "../../system/logger";
import { outcomeSpeaking, speakTextIfReady, waitForStandaloneSpeechIdle } from "../../voice";
import { playSfx } from "../../voice/sfx";
import { assessToolRisk, requestActionConfirmation } from "../action-guard";
import { cursorHintForTool, normalizePlanSteps, recordGuiTraceAsync, resolveEffectiveActionSpeed, type GuiActionTraceMeta } from "../prompt-builder";
import { unlockExecutionToolGroups } from "../tool-policy";
import { agentStatusText, controlInputGuard, HUMAN_TAKEOVER_GUARDED_TOOLS, HUMAN_TAKEOVER_THRESHOLD_PX, liveTaskPlan, runtimeState, sleepAbortable, type ToolExecOutcome } from "../state";

export async function executeSystemTool(
  name: string,
  args: Record<string, unknown>,
  signalRef?: AbortSignal,
  opts?: { skipCursorHint?: boolean },
): Promise<ToolExecOutcome | null> {
  const s = settings();
  switch (name) {
    case "run_applescript": {
      return {
        ok: false,
        summary: "已禁用脚本操控界面，请改用鼠标与键盘",
        content: JSON.stringify({
          error:
            "GUI scripting via AppleScript is disabled. Use mouse_move, mouse_click, mouse_drag, mouse_scroll, keyboard_type, and keyboard_hotkey instead.",
        }),
      };
    }

    case "run_shell": {
      const command = String(args.command ?? "");
      if (isForbiddenGuiShellCommand(command)) {
        return {
          ok: false,
          summary: "禁止使用脚本模拟鼠标/窗口操作",
          content: JSON.stringify({
            error:
              "Using shell scripts (osascript/cliclick/System Events/CGEvent) to move/click/drag/resize/zoom UI is forbidden. Perform GUI operations directly with mouse_move, mouse_click, mouse_drag, mouse_scroll, keyboard_type, and keyboard_hotkey.",
          }),
        };
      }
      const risk = assessToolRisk("run_shell", args);
      if (risk.requiresConfirmation) {
        if (realtimeLiveActive() && settings().autoSpeakOutcome) {
          const promptText = `这步涉及高风险命令，我已经弹出确认窗了。同意的话直接跟我说一声，或者点弹窗允许。`;
          if (runtimeState.activeLiveTurnSpeakHook) {
            runtimeState.activeLiveTurnSpeakHook(promptText);
          } else {
            void speakTextIfReady(promptText, false);
          }
        }
        const approved = await requestActionConfirmation(
          "run_shell",
          risk.title,
          risk.detail,
          signalRef,
        );
        if (!approved) {
          return {
            ok: false,
            summary: "用户已取消高风险命令",
            content: JSON.stringify({
              cancelled: true,
              note: "User declined confirmation for this high-risk shell command. Do not retry it without explicit instruction.",
            }),
          };
        }
        if (!opts?.skipCursorHint) {
          setCursorStatus("执行命令…");
        }
      }
      if (signalRef?.aborted) {
        return {
          ok: false,
          summary: "命令已中止",
          content: JSON.stringify({ cancelled: true }),
        };
      }
      const cwd = typeof args.cwd === "string" ? args.cwd : undefined;
      const rawTimeout = typeof args.timeout_ms === "number" ? args.timeout_ms : 30_000;
      const timeoutMs = Math.max(5_000, Math.min(300_000, Math.round(rawTimeout)));
      const onShellAbort = () => {
        void Native.cancelActiveExecution().catch(() => undefined);
      };
      signalRef?.addEventListener("abort", onShellAbort, { once: true });
      let res;
      try {
        res = await Native.runShell(command, cwd, timeoutMs);
      } finally {
        signalRef?.removeEventListener("abort", onShellAbort);
      }
      const summary = `$ ${command.slice(0, 32)}${command.length > 32 ? "…" : ""}`;
      return {
        ok: res.exitCode === 0 && !res.timedOut,
        summary,
        content: JSON.stringify(res),
      };
    }

    case "open_app": {
      const appName = String(args.name ?? "").trim();
      await Native.openTarget({ app: appName });
      // Wait briefly for the target app to come to the front so the next step doesn't click prematurely
      let frontmostApp = "";
      let frontmostWindow = "";
      const targetLower = appName.toLowerCase();
      for (let attempt = 0; attempt < 6; attempt++) {
        await sleepAbortable(45, signalRef);
        if (signalRef?.aborted) break;
        const info = await Native.getFrontmostInfo().catch(() => null);
        if (info) {
          frontmostApp = info.appName;
          frontmostWindow = info.windowTitle;
          if (frontmostApp) runtimeState.lastFrontmostApp = frontmostApp;
          if (
            frontmostApp &&
            (frontmostApp.toLowerCase().includes(targetLower) ||
              targetLower.includes(frontmostApp.toLowerCase()))
          ) {
            break;
          }
        }
      }
      return {
        ok: true,
        summary: `打开应用 ${appName}`,
        content: JSON.stringify({
          ok: true,
          app: appName,
          frontmostApp: frontmostApp || undefined,
          frontmostWindow: frontmostWindow || undefined,
        }),
        recordedStep: {
          kind: "open",
          label: `打开应用 ${appName}`,
          tool: "open_app",
          args: { name: appName },
          app: appName,
        },
      };
    }

    case "open_url": {
      const url = String(args.url ?? "").trim();
      await Native.openTarget({ url });
      await sleepAbortable(70, signalRef);
      const info = await Native.getFrontmostInfo().catch(() => null);
      if (info?.appName) runtimeState.lastFrontmostApp = info.appName;
      return {
        ok: true,
        summary: `打开链接 ${url.slice(0, 32)}`,
        content: JSON.stringify({
          ok: true,
          url,
          frontmostApp: info?.appName || undefined,
          frontmostWindow: info?.windowTitle || undefined,
        }),
        recordedStep: {
          kind: "open",
          label: `打开链接 ${url.slice(0, 36)}`,
          tool: "open_url",
          args: { url },
        },
      };
    }

    case "clipboard_read": {
      const res = await Native.clipboardRead();
      return {
        ok: true,
        summary: "读取剪贴板",
        content: JSON.stringify(res),
      };
    }

    case "clipboard_write": {
      const imagePath = typeof args.image_path === "string" ? args.image_path.trim() : "";
      const filePaths = Array.isArray(args.file_paths)
        ? args.file_paths.map((p) => String(p).trim()).filter(Boolean)
        : [];
      const text =
        typeof args.text === "string"
          ? args.text
          : typeof args.content === "string"
            ? args.content
            : "";
      if (imagePath) {
        const res = await Native.clipboardWrite({ imagePath });
        return {
          ok: true,
          summary: "已复制图片到剪贴板",
          content: JSON.stringify({
            ok: true,
            verified: res.verified ?? true,
            kind: "image",
            imagePath,
          }),
        };
      }
      if (filePaths.length > 0) {
        const res = await Native.clipboardWrite({ filePaths });
        return {
          ok: true,
          summary: `已复制 ${filePaths.length} 个文件到剪贴板`,
          content: JSON.stringify({
            ok: true,
            verified: res.verified ?? true,
            kind: "files",
            count: filePaths.length,
          }),
        };
      }
      if (!text) {
        return {
          ok: false,
          summary: "剪贴板写入内容为空",
          content: JSON.stringify({
            ok: false,
            error: "Provide non-empty text, image_path, or file_paths",
          }),
        };
      }
      const res = await Native.clipboardWrite(text);
      return {
        ok: true,
        summary: "写入剪贴板",
        content: JSON.stringify({
          ok: true,
          verified: res.verified ?? true,
          kind: "text",
          length: res.length ?? text.length,
        }),
        recordedStep: {
          kind: "clipboard",
          label: "写入剪贴板",
          tool: "clipboard_write",
          args: { text },
        },
      };
    }

    case "wait": {
      const ms = Math.min(Math.max(Number(args.ms ?? 400), 50), 6000);
      const wantVisualSettle = args.until_settled !== false && ms >= 350;
      const startedAt = Date.now();
      let settled = false;
      let screenUpdated = false;
      if (wantVisualSettle) {
        const baseline = await Native.screenStreamPulse().catch(() => null);
        if (baseline?.running) {
          const startSeq = baseline.seq;
          const startApp = baseline.frontmostApp;
          const deadline = startedAt + ms;
          while (Date.now() < deadline && !signalRef?.aborted) {
            const slice = Math.min(140, Math.max(40, deadline - Date.now()));
            await sleepAbortable(slice, signalRef);
            if (signalRef?.aborted) break;
            const pulse = await Native.screenStreamPulse().catch(() => null);
            if (!pulse?.running) break;
            const changed =
              pulse.seq > startSeq &&
              (pulse.lastChangeRatio >= 0.015 ||
                pulse.driftRatio >= 0.02 ||
                pulse.frontmostChangedSinceBaseline ||
                (Boolean(startApp) && Boolean(pulse.frontmostApp) && pulse.frontmostApp !== startApp));
            if (changed) {
              screenUpdated = true;
            }
            const elapsed = Date.now() - startedAt;
            if (screenUpdated && !pulse.motionActive && pulse.quietMs >= 260 && elapsed >= 280) {
              settled = true;
              break;
            }
          }
        } else {
          await sleepAbortable(ms, signalRef);
        }
      } else {
        await sleepAbortable(ms, signalRef);
      }
      const waitedMs = Math.max(1, Date.now() - startedAt);
      return {
        ok: true,
        summary: settled ? `画面已落稳 (${waitedMs}ms)` : `等待 ${waitedMs}ms`,
        content: JSON.stringify({
          waitedMs,
          settled,
          screenUpdated,
        }),
        recordedStep: {
          kind: "wait",
          label: `等待 ${waitedMs}ms`,
          tool: "wait",
          args: { ms: waitedMs },
        },
      };
    }

    case "wait_for_speech": {
      const maxMs = Math.min(Math.max(Number(args.max_ms ?? 120_000), 500), 180_000);
      const t0 = Date.now();
      const finished = realtimeLiveActive()
        ? await waitForLocalSpeechIdle(maxMs, signalRef, { minGraceMs: 180, settleQuietMs: 240 })
        : await waitForStandaloneSpeechIdle(maxMs, signalRef);
      const waitedMs = Date.now() - t0;
      return {
        ok: true,
        summary: finished ? `播报说完 (${waitedMs}ms)` : `等待播报 (${waitedMs}ms)`,
        content: JSON.stringify({ finished, waitedMs }),
      };
    }

    case "end_voice_session": {
      // Wait for Halo's farewell sentence to finish speaking naturally before closing the session
      // (260ms grace & quiet settle ensure CoreAudio/TTS finish cleanly before hangup).
      // If the user interrupts mid-goodbye (`signalRef.aborted`), keep the live call open!
      await waitForLocalSpeechIdle(60_000, signalRef, { minGraceMs: 260, settleQuietMs: 260 });
      if (signalRef?.aborted) {
        return {
          ok: true,
          summary: "用户打断道别，继续对话",
          content: JSON.stringify({ ended: false, interruptedByUser: true }),
        };
      }
      if (realtimeLiveActive() || realtimeLiveConnecting()) {
        // Trigger and await the exact same end-session flow as pressing the live-toggle end shortcut.
        await stopRealtimeLiveCall();
      }
      return {
        ok: true,
        summary: "已结束实时语音会话",
        content: JSON.stringify({ ended: true }),
      };
    }

    default:
      return null;
  }
}
