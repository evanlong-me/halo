import assert from "node:assert/strict";
import test from "node:test";
import {
  hasLocale,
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
