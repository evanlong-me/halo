import "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { checkForHaloUpdates, handlePushReleaseEvent, resetUpdaterStateForTests, setUpdaterAdaptersForTests, updatePromptOpen, updateState } from "../../src/agent/system/updater";
import { saveSettings, settings } from "../../src/llm/providers";

test("updater push bypasses cooldown after recent startup check, retries manifest lag, and surfaces prompt on silent download failure", async () => {
  resetUpdaterStateForTests();
  const memStore = new Map<string, string>();
  let nowMs = 5_000_000;
  let pkgCheckCalls = 0;

  try {
    setUpdaterAdaptersForTests({
      shellInfo: () => ({ version: "0.1.15", build: 36, nshVersion: "0.9.0", packages: true }),
      runningPackage: () => ({ version: "0.1.15", build: 36 }),
      checkForUpdate: async () => null,
      checkForPackage: async () => {
        pkgCheckCalls += 1;
        // Call 1: startup check finds nothing.
        // Call 2: push arrives 1s later (within 15s cooldown), first manifest read lags -> null.
        // Call 3: automatic push retry sees build 37!
        if (pkgCheckCalls <= 2) return null;
        return { version: "0.1.15", build: 37, notes: "推送版本 37", size: 200_000 };
      },
      downloadPackage: async () => {
        throw new Error("transient network error");
      },
      showNotification: async () => {},
      storageGet: async (k) => memStore.get(k) ?? null,
      storageSet: async (k, v) => {
        memStore.set(k, v);
      },
      now: () => nowMs,
      eventCooldownMs: 15_000,
      pushManifestRetryDelayMs: 10,
    });

    await saveSettings({ ...settings(), autoUpdateEnabled: true });

    // Startup check runs at t=0 -> finds nothing, sets lastEventCheckAt
    await checkForHaloUpdates({ quiet: true, reason: "startup" });
    expect(pkgCheckCalls).toBe(1);

    // 1 second later (WELL inside 15s cooldown!), a brand-new push arrives:
    // MUST bypass cooldown, retry once past CDN lag, and STILL open prompt even if silent download fails!
    nowMs += 1_000;
    await handlePushReleaseEvent({
      type: "release",
      releaseKey: "package:0.1.15:37",
      track: "package",
      version: "0.1.15",
      build: 37,
      notes: "推送版本 37",
    });
    expect(pkgCheckCalls).toBe(3);
    expect(updateState().status).toBe("available");
    expect(updatePromptOpen()).toBe(true);
  } finally {
    resetUpdaterStateForTests();
  }
});
