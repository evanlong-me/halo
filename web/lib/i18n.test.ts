import assert from "node:assert/strict";
import test from "node:test";
import {
  formatLocaleDateTime,
  hasLocale,
  hreflangLanguages,
  isStableLocaleCrawler,
  isValidTimeZone,
  localeFromCountryCode,
  localePath,
  negotiateLocale,
  timezoneFromCountryCode,
} from "./i18n.ts";

test("hasLocale and localePath", () => {
  assert.equal(hasLocale("zh"), true);
  assert.equal(hasLocale("en"), true);
  assert.equal(hasLocale("fr"), false);
  assert.equal(localePath("zh"), "/zh");
  assert.equal(localePath("en", "/demo"), "/en/demo");
});

test("localeFromCountryCode and negotiateLocale", () => {
  assert.equal(localeFromCountryCode("CN"), "zh");
  assert.equal(localeFromCountryCode("TW"), "zh");
  assert.equal(localeFromCountryCode("US"), "en");
  assert.equal(localeFromCountryCode("XX"), null);

  assert.equal(negotiateLocale("en-US,en;q=0.9,zh-CN;q=0.8"), "en");
  assert.equal(negotiateLocale("zh-CN,zh;q=0.9,en;q=0.8"), "zh");
  assert.equal(negotiateLocale(null), "zh");
});

test("timezone helpers", () => {
  assert.equal(isValidTimeZone("Asia/Shanghai"), "Asia/Shanghai");
  assert.equal(isValidTimeZone("Not/A_Zone"), null);
  assert.equal(timezoneFromCountryCode("CN"), "Asia/Shanghai");
  assert.equal(timezoneFromCountryCode("US"), "America/Los_Angeles");
});

test("formatLocaleDateTime outputs human-readable date, time, and timezone suffix", () => {
  // 2026-12-16T16:49:05Z -> 2026-12-17 00:49:05 Asia/Shanghai
  const ts = Math.floor(Date.UTC(2026, 11, 16, 16, 49, 5) / 1000);

  assert.equal(
    formatLocaleDateTime(ts, "zh", {
      includeYear: true,
      includeTimeZone: true,
      timeZone: "Asia/Shanghai",
    }),
    "2026年12月17日 00:49（北京时间）",
  );
  assert.equal(
    formatLocaleDateTime(ts, "zh", {
      includeYear: true,
      includeSeconds: true,
      includeTimeZone: true,
      timeZone: "America/Los_Angeles",
    }),
    "2026年12月16日 08:49:05（UTC-8）",
  );
  assert.equal(
    formatLocaleDateTime(ts, "en", {
      includeYear: true,
      includeTimeZone: true,
      timeZone: "UTC",
    }),
    "Dec 16, 2026, 16:49 (UTC)",
  );
});

test("isStableLocaleCrawler and hreflangLanguages align x-default with /en", () => {
  assert.equal(isStableLocaleCrawler("Mozilla/5.0 (compatible; Googlebot/2.1)"), true);
  assert.equal(isStableLocaleCrawler("Mozilla/5.0 AppleWebKit/537.36 Chrome/131.0"), false);
  assert.deepEqual(hreflangLanguages("terms"), {
    zh: "https://halo.evanlong.me/zh/terms",
    en: "https://halo.evanlong.me/en/terms",
    "x-default": "https://halo.evanlong.me/en/terms",
  });
});
