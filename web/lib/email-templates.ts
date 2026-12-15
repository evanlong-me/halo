import { formatLocaleDateTime, localePath, SITE_URL, type Locale } from "./i18n.ts";
import type { PreferredProvider, WaitlistWorkflow } from "./waitlist-db.ts";

const LOGO_URL = `${SITE_URL}/email-logo.png`;
const SANS_STACK =
  '-apple-system,BlinkMacSystemFont,"Inter","PingFang SC","Hiragino Sans GB","Microsoft YaHei","Segoe UI",system-ui,sans-serif';
const MONO_STACK = '"JetBrains Mono","SF Mono",ui-monospace,Menlo,Monaco,Consolas,monospace';
const ACCENT_SILVER = "#F5F5F7";
const ACCENT_EMERALD = "#34D399";

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function wrapHaloEmailShell(opts: {
  locale: Locale;
  preheader: string;
  bodyHtml: string;
  unsubscribeUrl?: string;
}): string {
  const isEn = opts.locale === "en";
  const siteHomeUrl = `${SITE_URL}${localePath(opts.locale)}`;
  const safePreheader = escapeHtml(opts.preheader);
  const unsubHtml = opts.unsubscribeUrl
    ? ` &middot; <a href="${escapeHtml(opts.unsubscribeUrl)}" style="color:#9A9AA6;text-decoration:underline;">${isEn ? "Leave waitlist" : "退出候补"}</a>`
    : "";

  return `<!doctype html>
<html lang="${isEn ? "en" : "zh-CN"}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="color-scheme" content="dark" />
  <title>Halo</title>
</head>
<body style="margin:0;padding:28px 14px;background-color:#070709;color:#F5F5F7;font-family:${SANS_STACK};-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all;">${safePreheader}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;margin:0 auto;background-color:#0E0E12;border:1px solid #24242C;border-radius:16px;overflow:hidden;border-collapse:separate;">
    <tr>
      <td style="padding:18px 24px;border-bottom:1px solid #1E1E26;background-color:#111116;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;">
          <tr>
            <td align="left" valign="middle">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;">
                <tr>
                  <td valign="middle" style="padding-right:10px;">
                    <a href="${siteHomeUrl}" target="_blank" style="display:block;text-decoration:none;">
                      <img src="${LOGO_URL}" width="24" height="24" alt="Halo" style="display:block;width:24px;height:24px;border-radius:6px;" />
                    </a>
                  </td>
                  <td valign="middle" style="font-size:15px;line-height:20px;color:#F5F5F7;font-weight:600;letter-spacing:-0.02em;">
                    <a href="${siteHomeUrl}" target="_blank" style="color:#F5F5F7;text-decoration:none;">Halo</a>
                  </td>
                </tr>
              </table>
            </td>
            <td align="right" valign="middle" style="font-family:${MONO_STACK};font-size:11px;color:#9A9AA6;">
              halo.evanlong.me
            </td>
          </tr>
        </table>
      </td>
    </tr>
    ${opts.bodyHtml}
    <tr>
      <td style="padding:16px 24px;border-top:1px solid #1E1E26;background-color:#0B0B0F;font-size:12px;line-height:18px;color:#6E6E7A;">
        ${isEn ? "Halo for macOS" : "Halo for macOS"} &middot; <a href="${siteHomeUrl}" style="color:#9A9AA6;text-decoration:none;">halo.evanlong.me</a>${unsubHtml}
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function renderOtpEmail(input: {
  email: string;
  code: string;
  locale: Locale;
  timeZone?: string | null;
}): { subject: string; text: string; html: string } {
  const isEn = input.locale === "en";
  const subject = isEn
    ? `${input.code} is your Halo waitlist verification code`
    : `你的 Halo 内测候补验证码：${input.code}`;

  const safeCode = escapeHtml(input.code);
  const bodyHtml = `
    <tr>
      <td style="padding:28px 24px 24px;">
        <h1 style="margin:0 0 10px;font-size:20px;line-height:28px;font-weight:600;letter-spacing:-0.02em;color:#F5F5F7;">
          ${isEn ? "Verify your spot on the Halo waitlist" : "验证邮箱，锁定 Halo 种子用户席位"}
        </h1>
        <p style="margin:0 0 22px;font-size:14px;line-height:22px;color:#9A9AA6;">
          ${
            isEn
              ? "Enter this 6-digit code in your browser to confirm your email. It expires in 10 minutes."
              : "请在页面中输入以下 6 位验证码完成候补确认，验证码 10 分钟内有效。"
          }
        </p>
        <div style="margin:0 0 22px;padding:18px 20px;border-radius:12px;background-color:#15151B;border:1px solid #2A2A34;text-align:center;font-family:${MONO_STACK};font-size:32px;line-height:38px;font-weight:600;letter-spacing:0.22em;color:#FFFFFF;">
          ${safeCode}
        </div>
        <p style="margin:0;font-size:12px;line-height:19px;color:#6E6E7A;">
          ${
            isEn
              ? "If you did not request this code, you can safely ignore this message."
              : "如果这不是你本人的操作，可以直接忽略此邮件。"
          }
        </p>
      </td>
    </tr>`;

  const html = wrapHaloEmailShell({
    locale: input.locale,
    preheader: isEn
      ? `Your verification code is ${input.code}`
      : `你的 Halo 验证码是 ${input.code}`,
    bodyHtml,
  });

  const text = isEn
    ? [
        "Halo Waitlist Verification",
        "",
        `Verification code: ${input.code}`,
        "This code expires in 10 minutes.",
        "",
        "If you did not request this, you can ignore this email.",
      ].join("\n")
    : [
        "Halo 种子用户候补验证",
        "",
        `验证码：${input.code}`,
        "该验证码 10 分钟内有效。",
        "",
        "如果不是你本人操作，请忽略此邮件。",
      ].join("\n");

  return { subject, text, html };
}

export function renderWelcomeEmail(input: {
  email: string;
  position: number;
  locale: Locale;
  unsubscribeUrl: string;
  timeZone?: string | null;
}): { subject: string; text: string; html: string } {
  const isEn = input.locale === "en";
  const siteHomeUrl = `${SITE_URL}${localePath(input.locale)}`;
  const queueTag = `#${String(input.position).padStart(3, "0")}`;

  const subject = isEn
    ? `You're ${queueTag} on the Halo seed waitlist`
    : `你已加入 Halo 种子用户候补（第 ${queueTag} 位）`;

  const isEarlyBird = input.position <= 100;
  const perkRow = isEarlyBird
    ? `<tr>
            <td style="padding:14px 16px;font-size:13px;color:#9A9AA6;border-bottom:1px solid #1E1E26;">
              ${isEn ? "Early-bird perk" : "种子专属权益"}
            </td>
            <td align="right" style="padding:14px 16px;font-size:13px;font-weight:600;color:${ACCENT_EMERALD};border-bottom:1px solid #1E1E26;">
              ${isEn ? "50% off first purchase" : "正式版首次 50% 优惠"}
            </td>
          </tr>`
    : "";

  const bodyHtml = `
    <tr>
      <td style="padding:28px 24px 24px;">
        <p style="margin:0 0 8px;font-family:${MONO_STACK};font-size:13px;font-weight:600;color:${ACCENT_SILVER};">
          ${isEn ? `Seed pass ${queueTag}` : `种子席位 ${queueTag}`}
        </p>
        <h1 style="margin:0 0 12px;font-size:22px;line-height:30px;font-weight:600;letter-spacing:-0.025em;color:#F5F5F7;">
          ${isEn ? "You're on the Halo private beta list." : "已为你锁定 Halo 首批内测席位。"}
        </h1>
        <p style="margin:0 0 20px;font-size:14px;line-height:22px;color:#9A9AA6;">
          ${
            isEn
              ? "We are inviting early macOS users in small waves as we polish native control mode, visual screen guidance, and BYOK model routing. When your invite is ready, we will send the macOS build directly to this address."
              : "我们正在分批邀请首批 macOS 种子用户，共同打磨原生接管模式、全屏视觉引导层与 BYOK 多模型路由。轮到你的批次时，我们会直接把签名好的 macOS 安装包发到这个邮箱。"
          }
        </p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin:0 0 24px;border-collapse:collapse;background-color:#15151B;border:1px solid #24242E;border-radius:12px;">
          <tr>
            <td style="padding:14px 16px;font-size:13px;color:#9A9AA6;border-bottom:1px solid #1E1E26;">
              ${isEn ? "Queue position" : "当前排位"}
            </td>
            <td align="right" style="padding:14px 16px;font-family:${MONO_STACK};font-size:14px;font-weight:600;color:#F5F5F7;border-bottom:1px solid #1E1E26;">
              ${escapeHtml(queueTag)}
            </td>
          </tr>
          ${perkRow}
          <tr>
            <td style="padding:14px 16px;font-size:13px;color:#9A9AA6;">
              ${isEn ? "Requirement" : "运行环境"}
            </td>
            <td align="right" style="padding:14px 16px;font-size:13px;color:#F5F5F7;">
              macOS 14+ (Apple Silicon / Intel)
            </td>
          </tr>
        </table>
        <a href="${siteHomeUrl}" target="_blank" style="display:inline-block;padding:11px 18px;border-radius:10px;background-color:#F5F5F7;color:#09090B;font-size:14px;font-weight:600;text-decoration:none;">
          ${isEn ? "Return to Halo" : "返回 Halo 页面"}
        </a>
      </td>
    </tr>`;

  const html = wrapHaloEmailShell({
    locale: input.locale,
    preheader: isEn
      ? `Confirmed: you are ${queueTag} on the Halo seed waitlist.`
      : `已确认：你是 Halo 第 ${queueTag} 位种子候补用户。`,
    bodyHtml,
    unsubscribeUrl: input.unsubscribeUrl,
  });

  const text = isEn
    ? [
        `Halo Seed Waitlist (${queueTag})`,
        "",
        "You're on the private beta list for Halo on macOS.",
        "We invite seed users in small waves and will send your macOS build directly to this email.",
        "",
        `Visit Halo: ${siteHomeUrl}`,
        `Leave waitlist: ${input.unsubscribeUrl}`,
      ].join("\n")
    : [
        `Halo 种子用户候补确认（${queueTag}）`,
        "",
        "你已成功加入 Halo macOS 首批种子用户候补名单。",
        "我们将按批次发放内测安装包，轮到你时会直接发送至该邮箱。",
        "",
        `访问 Halo：${siteHomeUrl}`,
        `退出候补：${input.unsubscribeUrl}`,
      ].join("\n");

  return { subject, text, html };
}

export function renderAdminNewMemberEmail(input: {
  email: string;
  position: number;
  locale: Locale;
  totalCount: number;
  workflow: WaitlistWorkflow;
  preferredProvider: PreferredProvider;
  nowSec?: number;
  timeZone?: string | null;
}): { subject: string; text: string; html: string } {
  const queueTag = `#${String(input.position).padStart(3, "0")}`;
  const timeText = formatLocaleDateTime(
    input.nowSec ?? Math.floor(Date.now() / 1000),
    "zh",
    {
      includeYear: true,
      includeTimeZone: true,
      timeZone: input.timeZone ?? "Asia/Shanghai",
    },
  );
  const subject = `[Halo Waitlist] 新种子用户 ${queueTag}：${input.email}`;

  const bodyHtml = `
    <tr>
      <td style="padding:24px;">
        <p style="margin:0 0 8px;font-family:${MONO_STACK};font-size:12px;color:${ACCENT_SILVER};">
          NEW SEED USER ${escapeHtml(queueTag)}
        </p>
        <h1 style="margin:0 0 16px;font-size:18px;font-weight:600;color:#F5F5F7;">
          ${escapeHtml(input.email)}
        </h1>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;background-color:#15151B;border:1px solid #24242E;border-radius:10px;font-size:13px;">
          <tr>
            <td style="padding:10px 14px;color:#9A9AA6;border-bottom:1px solid #1E1E26;">当前总人数</td>
            <td align="right" style="padding:10px 14px;color:#F5F5F7;font-family:${MONO_STACK};border-bottom:1px solid #1E1E26;">${input.totalCount}</td>
          </tr>
          <tr>
            <td style="padding:10px 14px;color:#9A9AA6;border-bottom:1px solid #1E1E26;">语言偏好</td>
            <td align="right" style="padding:10px 14px;color:#F5F5F7;border-bottom:1px solid #1E1E26;">${input.locale}</td>
          </tr>
          <tr>
            <td style="padding:10px 14px;color:#9A9AA6;border-bottom:1px solid #1E1E26;">场景 / 模型</td>
            <td align="right" style="padding:10px 14px;color:#F5F5F7;border-bottom:1px solid #1E1E26;">${escapeHtml(input.workflow)} / ${escapeHtml(input.preferredProvider)}</td>
          </tr>
          <tr>
            <td style="padding:10px 14px;color:#9A9AA6;">验证时间</td>
            <td align="right" style="padding:10px 14px;color:#F5F5F7;">${escapeHtml(timeText)}</td>
          </tr>
        </table>
      </td>
    </tr>`;

  const html = wrapHaloEmailShell({
    locale: "zh",
    preheader: `Halo 新种子用户 ${queueTag}: ${input.email}`,
    bodyHtml,
  });

  const text = [
    `Halo 新种子用户 ${queueTag}`,
    `邮箱：${input.email}`,
    `当前总人数：${input.totalCount}`,
    `语言：${input.locale}`,
    `场景 / 模型：${input.workflow} / ${input.preferredProvider}`,
    `时间：${timeText}`,
  ].join("\n");

  return { subject, text, html };
}
