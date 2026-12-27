import "../helpers/test-utils";
import { expect, test } from "nsh/test";
import { resetOpenRouterCatalogForTest } from "../../src/llm/providers";
import { PROVIDERS, getMergedCatalogForProvider, inferModelReleaseTimestamp, setFetchedProviderModels, sortCatalogByReleaseDate } from "../../src/llm/providers";
import { DARK_THEME } from "../../src/ui/theme";

test("model catalog strips redundant notes/recommendations and sorts newest-first by release date", () => {
  resetOpenRouterCatalogForTest();
  // 1. Built-in catalogs carry no redundant recommendation flags or notes
  for (const provider of PROVIDERS) {
    for (const model of provider.catalogModels) {
      expect(model.note).toBeUndefined();
      expect(model.recommended).toBeUndefined();
      expect((model.releasedAt ?? 0) > 0).toBe(true);
    }
  }

  // 2. Built-in OpenAI catalog sorts newest -> oldest (6.3 > 6.2 > 6.1 > 6 > 4.1)
  const openaiIds = getMergedCatalogForProvider("openai").map((m) => m.id);
  expect(openaiIds.slice(0, 6)).toEqual([
    "gpt-6.3-astra",
    "gpt-6.2-sol",
    "gpt-6.1-sol",
    "gpt-6.1-terra",
    "gpt-6-luna",
    "gpt-4.1-mini",
  ]);

  // 3. API timestamps & explicit dates sort accurately when fetched models merge in
  expect(inferModelReleaseTimestamp("custom-a", 1_760_000_000)).toBe(1_760_000_000_000);
  expect(inferModelReleaseTimestamp("claude-x", "2026-11-20T00:00:00Z")).toBe(
    Date.UTC(2026, 10, 20),
  );
  expect(inferModelReleaseTimestamp("gpt-5-2026-12-01")).toBe(Date.UTC(2026, 11, 1));

  try {
    setFetchedProviderModels("openai", [
      {
        id: "gpt-7-preview-2026-12-15",
        releasedAt: inferModelReleaseTimestamp("gpt-7-preview-2026-12-15"),
        capabilities: { vision: true, tools: true, background: true },
        source: "fetched",
      },
      {
        id: "gpt-4o-2024-05-13",
        releasedAt: inferModelReleaseTimestamp("gpt-4o-2024-05-13"),
        capabilities: { vision: true, tools: true, background: true },
        source: "fetched",
      },
    ]);
    const merged = getMergedCatalogForProvider("openai").map((m) => m.id);
    expect(merged[0]).toBe("gpt-7-preview-2026-12-15");
    expect(merged[1]).toBe("gpt-6.3-astra");
    expect(merged[merged.length - 1]).toBe("gpt-4o-2024-05-13");
  } finally {
    setFetchedProviderModels("openai", []);
  }

  // 4. Direct helper sort check & monochrome dark progress bar fill
  const sorted = sortCatalogByReleaseDate([
    { id: "older", releasedAt: Date.UTC(2025, 0, 1) },
    { id: "newest", releasedAt: Date.UTC(2026, 11, 1) },
    { id: "middle", releasedAt: Date.UTC(2026, 5, 1) },
  ]);
  expect(sorted.map((x) => x.id)).toEqual(["newest", "middle", "older"]);
  expect(DARK_THEME.progressFill).toBe("#FFFFFF");
});
