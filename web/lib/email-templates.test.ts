import assert from "node:assert/strict";
import test from "node:test";
import {
  escapeHtml,
  renderAdminNewMemberEmail,
  renderOtpEmail,
  renderWelcomeEmail,
} from "./email-templates.ts";

test("escapeHtml escapes dangerous HTML characters", () => {
  assert.equal(
    escapeHtml(`<script>"a" & 'b'</script>`),
    "&lt;script&gt;&quot;a&quot; &amp; &#39;b&#39;&lt;/script&gt;",
  );
});

test("renderOtpEmail includes 6-digit code in bilingual outputs", () => {
  const zhMail = renderOtpEmail({ email: "a@b.com", code: "482913", locale: "zh" });
  assert.ok(zhMail.subject.includes("482913"));
  assert.ok(zhMail.html.includes("482913"));
  assert.ok(zhMail.text.includes("482913"));

  const enMail = renderOtpEmail({ email: "a@b.com", code: "194028", locale: "en" });
  assert.ok(enMail.subject.includes("194028"));
  assert.ok(enMail.html.includes("194028"));
});

test("renderWelcomeEmail formats queue number, Stripe promo code, and unsubscribe URL", () => {
  const mail = renderWelcomeEmail({
    email: "seed@example.com",
    position: 7,
    locale: "en",
    unsubscribeUrl: "https://halo.evanlong.me/api/waitlist/unsubscribe?token=xyz",
    promoCode: "HALO50-7K4M9P",
  });
  assert.ok(mail.subject.includes("#007"));
  assert.ok(mail.html.includes("#007"));
  assert.ok(mail.html.includes("HALO50-7K4M9P"));
  assert.ok(mail.text.includes("HALO50-7K4M9P"));
  assert.ok(mail.html.includes("unsubscribe?token=xyz"));
  assert.ok(mail.text.includes("unsubscribe?token=xyz"));
});

test("renderAdminNewMemberEmail summarizes new signup", () => {
  const mail = renderAdminNewMemberEmail({
    email: "builder@mac.dev",
    position: 12,
    locale: "zh",
    totalCount: 12,
    workflow: "dev",
    preferredProvider: "anthropic",
    nowSec: Math.floor(Date.UTC(2026, 11, 16, 16, 49, 0) / 1000),
    timeZone: "Asia/Shanghai",
  });
  assert.ok(mail.subject.includes("#012"));
  assert.ok(mail.html.includes("builder@mac.dev"));
  assert.ok(mail.text.includes("dev / anthropic"));
  assert.ok(mail.html.includes("2026年12月17日 00:49（北京时间）"));
  assert.ok(mail.text.includes("2026年12月17日 00:49（北京时间）"));
  assert.ok(!mail.html.includes("GMT+"));
});

test("email shell uses full-width adaptive light/dark botanical layout with concise header tagline", () => {
  const zhMail = renderWelcomeEmail({
    email: "meadow@example.com",
    position: 8,
    locale: "zh",
    unsubscribeUrl: "https://halo.evanlong.me/api/waitlist/unsubscribe?token=abc",
  });
  assert.ok(zhMail.html.includes('content="light dark"'));
  assert.ok(zhMail.html.includes("@media (prefers-color-scheme: dark)"));
  assert.ok(zhMail.html.includes("[data-ogsc]"));
  assert.ok(!zhMail.html.includes("max-width:560px"));
  assert.ok(zhMail.html.includes("/email-logo-dark.png"));
  assert.ok(zhMail.html.includes("/email-logo.png"));
  assert.ok(zhMail.html.includes("你的 Mac 桌面智能助手"));
  assert.ok(!zhMail.html.includes(">halo.evanlong.me<"));
  assert.ok(zhMail.html.includes("/visuals/email-hero-meadow.jpg"));
  assert.ok(zhMail.html.includes("/visuals/email-footer-meadow.jpg"));
  assert.ok(zhMail.html.includes("Zesto, LLC"));
  assert.ok(zhMail.html.includes("/zh/terms"));
  assert.ok(zhMail.html.includes("/zh/privacy"));
  // Guard against double-quoted font names breaking inline style="..." attributes
  assert.ok(!zhMail.html.includes('font-family:"'));
  assert.ok(!zhMail.html.includes('BlinkMacSystemFont,"'));

  const enMail = renderOtpEmail({ email: "meadow@example.com", code: "482913", locale: "en" });
  assert.ok(enMail.html.includes("Your native Mac assistant"));
});
