import "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { formatFriendlyHttpError, isNonRetryableQuotaError, resolveAdaptiveFirstByteTimeoutMs } from "../../src/llm/protocol";
import { buildThinkingPatch } from "../../src/llm/protocol";

test("resolveAdaptiveFirstByteTimeoutMs enforces crisp TTFT watchdogs in live voice and relaxes for local/heavy thinking", () => {
  expect(resolveAdaptiveFirstByteTimeoutMs({ liveVoiceMode: true, thinkingLevel: "minimal" })).toBe(12_000);
  expect(resolveAdaptiveFirstByteTimeoutMs({ liveVoiceMode: true, thinkingLevel: "low" })).toBe(12_000);
  expect(resolveAdaptiveFirstByteTimeoutMs({ liveVoiceMode: true, thinkingLevel: "medium" })).toBe(45_000);
  expect(resolveAdaptiveFirstByteTimeoutMs({ liveVoiceMode: true, thinkingLevel: "high" })).toBe(75_000);
  expect(resolveAdaptiveFirstByteTimeoutMs({ liveVoiceMode: false, thinkingLevel: "minimal" })).toBe(22_000);
  expect(resolveAdaptiveFirstByteTimeoutMs({ liveVoiceMode: false, thinkingLevel: "medium" })).toBe(60_000);
  expect(resolveAdaptiveFirstByteTimeoutMs({ liveVoiceMode: false, thinkingLevel: "high" })).toBe(90_000);
  expect(
    resolveAdaptiveFirstByteTimeoutMs({ liveVoiceMode: true, thinkingLevel: "minimal", isLocal: true }),
  ).toBeUndefined();
});




test("Gemini streaming thought heartbeat and non-retryable spending-cap quota detection", () => {
  const patchMed = buildThinkingPatch({
    protocol: "gemini",
    providerId: "gemini",
    model: "gemini-4-helium",
    level: "medium",
    includeThoughts: true,
  }) as { generationConfig: { thinkingConfig: Record<string, unknown> } };
  expect(patchMed.generationConfig.thinkingConfig.thinkingLevel).toBe("MEDIUM");
  expect(patchMed.generationConfig.thinkingConfig.includeThoughts).toBe(true);

  const patchMin = buildThinkingPatch({
    protocol: "gemini",
    providerId: "gemini",
    model: "gemini-4-helium",
    level: "minimal",
    includeThoughts: true,
  }) as { generationConfig: { thinkingConfig: Record<string, unknown> } };
  expect(patchMin.generationConfig.thinkingConfig.thinkingLevel).toBe("MINIMAL");
  expect(patchMin.generationConfig.thinkingConfig.includeThoughts).toBeUndefined();

  expect(
    isNonRetryableQuotaError(429, {
      error: {
        message:
          "Your project is temporarily rate-limited to prevent exceeding its monthly spending cap.",
      },
    }),
  ).toBe(true);
  expect(
    isNonRetryableQuotaError(429, { error: { message: "Too many requests, please slow down." } }),
  ).toBe(false);
  expect(
    formatFriendlyHttpError(
      429,
      "Your project is temporarily rate-limited to prevent exceeding its monthly spending cap.",
    ),
  ).toContain("消费上限或额度限流");
});
