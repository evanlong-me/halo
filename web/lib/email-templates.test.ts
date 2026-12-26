import assert from "node:assert/strict";
import test from "node:test";
import {
  escapeHtml,
  renderAdminFeedbackEmail,
  renderAdminNewMemberEmail,
  renderBetaLaunchEmail,
  renderOpenSourceNoticeEmail,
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

test("renderBetaLaunchEmail renders bilingual download link, version, spot, and device-binding notice", () => {
  const zhMail = renderBetaLaunchEmail({
    email: "beta@example.com",
    position: 3,
    locale: "zh",
    version: "0.1.31",
    downloadUrl: "https://halo.evanlong.me/zh?beta=download",
    unsubscribeUrl: "https://halo.evanlong.me/api/waitlist/unsubscribe?token=t1",
    releaseNotes: "支持 Apple Silicon 与实时语音操控",
  });
  assert.ok(zhMail.subject.includes("v0.1.31"));
  assert.ok(zhMail.subject.includes("#003"));
  assert.ok(zhMail.html.includes("https://halo.evanlong.me/zh?beta=download"));
  assert.ok(zhMail.html.includes("1 个账号严格绑定 1 台 Mac"));
  assert.ok(zhMail.html.includes("支持 Apple Silicon 与实时语音操控"));
  assert.ok(zhMail.text.includes("https://halo.evanlong.me/zh?beta=download"));

  const enMail = renderBetaLaunchEmail({
    email: "en@example.com",
    position: 18,
    locale: "en",
    version: "0.1.31",
    downloadUrl: "https://halo.evanlong.me/en?beta=download",
  });
  assert.ok(enMail.subject.includes("#018"));
  assert.ok(enMail.html.includes("Download Halo Beta for Mac"));
  assert.ok(enMail.text.includes("1 account binds 1 Mac"));
});

test("renderAdminFeedbackEmail formats ticket details, environment, and escapes HTML", () => {
  const mail = renderAdminFeedbackEmail({
    ticketId: "FB-20261220-R737",
    category: "bug",
    source: "agent_prefilled",
    title: "鼠标接管暂停状态缺失 <script>",
    description: "第一行现象\n第二行复现步骤",
    contact: "user@example.com",
    appVersion: "0.1.42",
    appBuild: 74,
    osVersion: "27.2.1",
    arch: "arm64",
    controlProvider: "gemini-helium",
    controlModel: "gemini-helium",
    controlThinkingLevel: "medium",
    logCount: 62,
    nowSec: Math.floor(Date.UTC(2026, 11, 20, 14, 31, 59) / 1000),
    timeZone: "Asia/Shanghai",
  });
  assert.ok(mail.subject.includes("FB-20261220-R737"));
  assert.ok(mail.subject.includes("功能异常"));
  assert.ok(mail.html.includes("FB-20261220-R737"));
  assert.ok(mail.html.includes("&lt;script&gt;"));
  assert.ok(mail.html.includes("第一行现象<br />第二行复现步骤"));
  assert.ok(mail.html.includes("62 条脱敏日志"));
  assert.ok(mail.html.includes("user@example.com"));
  assert.ok(mail.text.includes("v0.1.42 · build 74"));
  assert.ok(mail.text.includes("2026年12月20日 22:31（北京时间）"));
});

test("renderOpenSourceNoticeEmail includes GitHub URL, voided voucher notice, and unsubscribe link", () => {
  const zhMail = renderOpenSourceNoticeEmail({
    email: "early@example.com",
    position: 5,
    locale: "zh",
    repoUrl: "https://github.com/evanlong-me/halo",
    unsubscribeUrl: "https://halo.evanlong.me/api/waitlist/unsubscribe?token=u5",
  });
  assert.ok(zhMail.subject.includes("开源"));
  assert.ok(zhMail.subject.includes("50%"));
  assert.ok(zhMail.html.includes("https://github.com/evanlong-me/halo"));
  assert.ok(zhMail.html.includes("已全部停用并作废失效"));
  assert.ok(zhMail.html.includes("unsubscribe?token=u5"));
  assert.ok(zhMail.text.includes("https://github.com/evanlong-me/halo"));
  assert.ok(!zhMail.html.includes('font-family:"'));

  const enMail = renderOpenSourceNoticeEmail({
    email: "early-en@example.com",
    position: 17,
    locale: "en",
    repoUrl: "https://github.com/evanlong-me/halo",
    unsubscribeUrl: "https://halo.evanlong.me/api/waitlist/unsubscribe?token=u17",
  });
  assert.ok(enMail.subject.includes("open source"));
  assert.ok(enMail.html.includes("View Halo on GitHub"));
  assert.ok(enMail.text.includes("deactivated and voided"));
  assert.ok(enMail.html.includes("unsubscribe?token=u17"));
  assert.ok(!enMail.html.includes('font-family:"'));
});
