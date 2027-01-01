
import { setLoggerDiskPersistenceEnabled } from "../../src/agent/system/logger";
import { setMemoryDiskIoEnabledForTests } from "../../src/agent/memory";
import { setKnowledgeDiskIoEnabledForTests } from "../../src/agent/memory/knowledge";
import { setEvolutionDiskIoEnabledForTests } from "../../src/agent/memory/evolution";
import { setOAuthVaultIoEnabledForTests } from "../../src/llm/auth/oauth";
import { syncAppLanguageSignal } from "../../src/i18n";
import { setInteractionMode, settings } from "../../src/llm/providers";

// Strictly isolate all unit tests from real ~/.halo/ user data on disk.
export function isolateTestEnvironment(): void {
  setLoggerDiskPersistenceEnabled(false);
  setMemoryDiskIoEnabledForTests(false);
  setKnowledgeDiskIoEnabledForTests(false);
  setEvolutionDiskIoEnabledForTests(false);
  setOAuthVaultIoEnabledForTests(false);
  syncAppLanguageSignal("zh-CN");
  if (settings().language !== "zh-CN") {
    settings.set({ ...settings(), language: "zh-CN" });
  }
}
isolateTestEnvironment();

export async function withVoiceMode(fn: () => Promise<void> | void): Promise<void> {
  const prev = settings().interactionMode;
  setInteractionMode("voice");
  try {
    await fn();
  } finally {
    setInteractionMode(prev);
  }
}
