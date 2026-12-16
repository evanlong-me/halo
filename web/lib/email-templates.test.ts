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

test("renderWelcomeEmail formats queue number and unsubscribe URL", () => {
  const mail = renderWelcomeEmail({
    email: "seed@example.com",
    position: 7,
    locale: "en",
    unsubscribeUrl: "https://halo.evanlong.me/api/waitlist/unsubscribe?token=xyz",
  });
  assert.ok(mail.subject.includes("#007"));
  assert.ok(mail.html.includes("#007"));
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
  });
  assert.ok(mail.subject.includes("#012"));
  assert.ok(mail.html.includes("builder@mac.dev"));
  assert.ok(mail.text.includes("dev / anthropic"));
});

test("email shell uses full-width layout, light/dark color-scheme, and botanical visuals", () => {
  const mail = renderWelcomeEmail({
    email: "meadow@example.com",
    position: 8,
    locale: "zh",
    unsubscribeUrl: "https://halo.evanlong.me/api/waitlist/unsubscribe?token=abc",
  });
  assert.ok(mail.html.includes('content="light dark"'));
  assert.ok(mail.html.includes("@media (prefers-color-scheme: dark)"));
  assert.ok(mail.html.includes("[data-ogsc]"));
  assert.ok(!mail.html.includes("max-width:560px"));
  assert.ok(mail.html.includes("/visuals/email-hero-meadow.jpg"));
  assert.ok(mail.html.includes("/visuals/email-footer-meadow.jpg"));
  assert.ok(mail.html.includes("Zesto, LLC"));
  assert.ok(mail.html.includes("/zh/terms"));
  assert.ok(mail.html.includes("/zh/privacy"));
  // Guard against double-quoted font names breaking inline style="..." attributes
  assert.ok(!mail.html.includes('font-family:"'));
  assert.ok(!mail.html.includes('BlinkMacSystemFont,"'));
});
