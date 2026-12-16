import { formatLocaleDateTime, localePath, SITE_URL, type Locale } from "./i18n.ts";
import type { PreferredProvider, WaitlistWorkflow } from "./waitlist-db.ts";

const LOGO_URL = `${SITE_URL}/email-logo-dark.png`;
const HERO_MEADOW_URL = `${SITE_URL}/visuals/email-hero-meadow.jpg`;
const FOOTER_MEADOW_URL = `${SITE_URL}/visuals/email-footer-meadow.jpg`;

const SANS_STACK =
  "-apple-system,BlinkMacSystemFont,'Inter','PingFang SC','Hiragino Sans GB','Microsoft YaHei','Segoe UI',system-ui,sans-serif";
const MONO_STACK = "'JetBrains Mono','SF Mono',ui-monospace,Menlo,Monaco,Consolas,monospace";

// Always-daylight botanical palette — sunlit cotton paper, alpine meadow sage & pine ink
const DAY = {
  pageBg: "#FCFBF8",
  surfaceBg: "#FCFBF8",
  meadowTint: "#F3F6F0",
  meadowBorder: "#E2E8DC",
  divider: "#E8ECE4",
  footerBg: "#F6F7F2",
  ink: "#171C19",
  secondary: "#4D5750",
  muted: "#7D8780",
  sage: "#2D6A4F",
  ctaBg: "#1B2A23",
  ctaText: "#FCFBF8",
  link: "#435047",
} as const;

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function buildEmailStyles(): string {
  return `<style>
    :root {
      color-scheme: light only;
      supported-color-schemes: light only;
    }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      width: 100% !important;
      min-width: 100% !important;
      background-color: ${DAY.pageBg} !important;
      color: ${DAY.ink} !important;
    }
    img {
      border: 0;
      outline: none;
      text-decoration: none;
      -ms-interpolation-mode: bicubic;
    }
    @media only screen and (max-width: 600px) {
      .halo-pad-x {
        padding-left: 22px !important;
        padding-right: 22px !important;
      }
      .halo-header-cell {
        padding: 24px 22px 20px !important;
      }
      .halo-body-cell {
        padding: 32px 22px 34px !important;
      }
      .halo-h1 {
        font-size: 22px !important;
        line-height: 30px !important;
      }
      .halo-otp-code {
        font-size: 30px !important;
        letter-spacing: 0.2em !important;
      }
      .halo-hide-sm {
        display: none !important;
      }
    }
  </style>`;
}

function wrapHaloEmailShell(opts: {
  locale: Locale;
  preheader: string;
  bodyHtml: string;
  unsubscribeUrl?: string;
}): string {
  const isEn = opts.locale === "en";
  const siteHomeUrl = `${SITE_URL}${localePath(opts.locale)}`;
  const termsUrl = `${SITE_URL}${localePath(opts.locale, "terms")}`;
  const privacyUrl = `${SITE_URL}${localePath(opts.locale, "privacy")}`;
  const safePreheader = escapeHtml(opts.preheader);
  const productTagline = isEn
    ? "Your native Mac desktop assistant — fast, token-light, and effortless."
    : "你的 Mac 桌面智能助手 · 极速省 Token，一句话替你操控桌面。";
  const unsubHtml = opts.unsubscribeUrl
    ? ` &middot; <a href="${escapeHtml(opts.unsubscribeUrl)}" style="color:${DAY.link};text-decoration:underline;">${isEn ? "Leave waitlist" : "退出候补"}</a>`
    : "";

  return `<!doctype html>
<html lang="${isEn ? "en" : "zh-CN"}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="color-scheme" content="light only" />
  <meta name="supported-color-schemes" content="light only" />
  <title>Halo</title>
  ${buildEmailStyles()}
</head>
<body style="margin:0;padding:0;width:100%;background-color:${DAY.pageBg};color:${DAY.ink};font-family:${SANS_STACK};-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all;">${safePreheader}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;margin:0;padding:0;background-color:${DAY.surfaceBg};border-collapse:collapse;">
    <tr>
      <td class="halo-header-cell" style="padding:28px 44px 22px;background-color:${DAY.surfaceBg};">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;border-collapse:collapse;">
          <tr>
            <td align="left" valign="top">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;">
                <tr>
                  <td valign="middle" style="padding-right:8px;line-height:0;">
                    <a href="${siteHomeUrl}" target="_blank" style="display:inline-block;text-decoration:none;line-height:0;">
                      <img src="${LOGO_URL}" width="22" height="22" alt="Halo" style="display:block;width:22px;height:22px;border:0;" />
                    </a>
                  </td>
                  <td valign="middle" style="font-size:16px;line-height:22px;color:${DAY.ink};font-weight:600;letter-spacing:-0.025em;">
                    <a href="${siteHomeUrl}" target="_blank" style="color:${DAY.ink};text-decoration:none;">Halo</a>
                  </td>
                </tr>
              </table>
              <p style="margin:7px 0 0;font-size:13.5px;line-height:20px;color:${DAY.secondary};letter-spacing:-0.005em;">
                ${productTagline}
              </p>
            </td>
            <td align="right" valign="top" class="halo-hide-sm" style="padding-top:3px;font-family:${MONO_STACK};font-size:12px;line-height:18px;color:${DAY.muted};white-space:nowrap;">
              <a href="${siteHomeUrl}" target="_blank" style="color:${DAY.muted};text-decoration:none;">halo.evanlong.me</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:0;line-height:0;font-size:0;background-color:#93BFE3;">
        <a href="${siteHomeUrl}" target="_blank" style="display:block;text-decoration:none;">
          <img src="${HERO_MEADOW_URL}" alt="${isEn ? "Halo sunlit alpine sky and wildflower meadow" : "Halo 晴空与野花草地"}" style="display:block;width:100%;height:auto;max-height:248px;object-fit:cover;object-position:center bottom;border:0;" />
        </a>
      </td>
    </tr>
    ${opts.bodyHtml}
    <tr>
      <td style="padding:0;line-height:0;font-size:0;background-color:#D8E8F2;">
        <img src="${FOOTER_MEADOW_URL}" alt="" style="display:block;width:100%;height:auto;max-height:118px;object-fit:cover;object-position:center;border:0;" />
      </td>
    </tr>
    <tr>
      <td class="halo-pad-x" style="padding:20px 44px 24px;background-color:${DAY.footerBg};border-top:1px solid ${DAY.divider};font-size:12px;line-height:19px;color:${DAY.muted};">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;border-collapse:collapse;">
          <tr>
            <td align="left" valign="middle" style="font-size:12px;line-height:19px;color:${DAY.muted};">
              &copy; 2026 Zesto, LLC &middot; <a href="${termsUrl}" style="color:${DAY.link};text-decoration:none;">${isEn ? "Terms" : "服务条款"}</a> &middot; <a href="${privacyUrl}" style="color:${DAY.link};text-decoration:none;">${isEn ? "Privacy" : "隐私政策"}</a>${unsubHtml}
            </td>
            <td align="right" valign="middle" class="halo-hide-sm" style="font-family:${MONO_STACK};font-size:11.5px;line-height:19px;color:${DAY.muted};white-space:nowrap;">
              ${isEn ? "macOS 14+" : "专为 macOS 14+ 打造"}
            </td>
          </tr>
        </table>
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
      <td class="halo-body-cell" style="padding:42px 44px 40px;background-color:${DAY.surfaceBg};">
        <p style="margin:0 0 10px;font-family:${MONO_STACK};font-size:11.5px;line-height:16px;font-weight:500;letter-spacing:0.08em;text-transform:uppercase;color:${DAY.sage};">
          ${isEn ? "Email Verification" : "候补邮箱验证"}
        </p>
        <h1 class="halo-h1" style="margin:0 0 12px;font-size:26px;line-height:34px;font-weight:600;letter-spacing:-0.03em;color:${DAY.ink};">
          ${isEn ? "Confirm your place on the waitlist" : "验证邮箱，锁定首批内测席位"}
        </h1>
        <p style="margin:0 0 28px;font-size:15px;line-height:25px;color:${DAY.secondary};">
          ${
            isEn
              ? "Enter this 6-digit code in your browser to confirm your spot. It stays valid for 10 minutes."
              : "请在页面中输入下方 6 位验证码完成候补确认，验证码 10 分钟内有效。"
          }
        </p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;margin:0 0 28px;border-collapse:separate;background-color:${DAY.meadowTint};border:1px solid ${DAY.meadowBorder};border-radius:16px;">
          <tr>
            <td align="center" style="padding:28px 20px 26px;">
              <div class="halo-otp-code" style="padding-left:0.26em;font-family:${MONO_STACK};font-size:38px;line-height:44px;font-weight:600;letter-spacing:0.26em;color:${DAY.ink};">
                ${safeCode}
              </div>
              <div style="margin-top:8px;font-size:12.5px;line-height:18px;color:${DAY.muted};">
                ${isEn ? "Expires in 10 minutes" : "10 分钟内有效"}
              </div>
            </td>
          </tr>
        </table>
        <p style="margin:0;font-size:13px;line-height:20px;color:${DAY.muted};">
          ${
            isEn
              ? "If you did not request this code, you can simply ignore this message."
              : "如果这不是你本人的操作，可以直接忽略此邮件。"
          }
        </p>
      </td>
    </tr>`;

  const html = wrapHaloEmailShell({
    locale: input.locale,
    preheader: isEn
      ? `Your Halo verification code is ${input.code}`
      : `你的 Halo 验证码是 ${input.code}`,
    bodyHtml,
  });

  const text = isEn
    ? [
        "Halo · Native Mac Desktop Assistant",
        "",
        `Verification code: ${input.code}`,
        "This code expires in 10 minutes.",
        "",
        "If you did not request this, you can ignore this email.",
      ].join("\n")
    : [
        "Halo · 你的 Mac 桌面智能助手",
        "",
        `内测候补验证码：${input.code}`,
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
    ? `You're ${queueTag} on the Halo early-access waitlist`
    : `你已加入 Halo 首批内测候补（第 ${queueTag} 位）`;

  const isEarlyBird = input.position <= 100;
  const perkRow = isEarlyBird
    ? `<tr>
            <td style="padding:14px 0;font-size:14px;line-height:20px;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">
              ${isEn ? "Early-bird perk" : "早鸟权益"}
            </td>
            <td align="right" style="padding:14px 0;font-size:14px;line-height:20px;font-weight:600;color:${DAY.sage};border-bottom:1px solid ${DAY.divider};">
              ${isEn ? "50% off first purchase" : "正式版首次 50% 优惠"}
            </td>
          </tr>`
    : "";

  const bodyHtml = `
    <tr>
      <td class="halo-body-cell" style="padding:42px 44px 40px;background-color:${DAY.surfaceBg};">
        <p style="margin:0 0 10px;font-family:${MONO_STACK};font-size:11.5px;line-height:16px;font-weight:500;letter-spacing:0.08em;text-transform:uppercase;color:${DAY.sage};">
          ${isEn ? `Early Access · ${escapeHtml(queueTag)}` : `首批内测席位 · ${escapeHtml(queueTag)}`}
        </p>
        <h1 class="halo-h1" style="margin:0 0 14px;font-size:26px;line-height:34px;font-weight:600;letter-spacing:-0.03em;color:${DAY.ink};">
          ${isEn ? "You're on the Halo private beta list." : "已为你锁定 Halo 首批内测席位。"}
        </h1>
        <p style="margin:0 0 30px;font-size:15px;line-height:25px;color:${DAY.secondary};">
          ${
            isEn
              ? "We are inviting early macOS users in small waves as we polish fast, token-light screen actions, fluid live viewing, natural voice control, and direct model connections. When your wave opens, we will send the macOS build straight to this inbox."
              : "我们正在分批邀请首批 macOS 内测用户，共同打磨极速免截图响应、流畅实时看屏、自然语音交互与自带密钥直连体验。轮到你的批次时，我们会直接把签名好的 macOS 安装包发到这个邮箱。"
          }
        </p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;margin:0 0 32px;border-collapse:collapse;border-top:1px solid ${DAY.divider};">
          <tr>
            <td style="padding:14px 0;font-size:14px;line-height:20px;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">
              ${isEn ? "Queue position" : "当前排位"}
            </td>
            <td align="right" style="padding:14px 0;font-family:${MONO_STACK};font-size:15px;line-height:20px;font-weight:600;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">
              ${escapeHtml(queueTag)}
            </td>
          </tr>
          ${perkRow}
          <tr>
            <td style="padding:14px 0;font-size:14px;line-height:20px;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">
              ${isEn ? "Platform" : "支持环境"}
            </td>
            <td align="right" style="padding:14px 0;font-size:14px;line-height:20px;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">
              macOS 14+ (Apple Silicon / Intel)
            </td>
          </tr>
        </table>
        <a href="${siteHomeUrl}" target="_blank" style="display:inline-block;padding:12px 26px;border-radius:999px;background-color:${DAY.ctaBg};color:${DAY.ctaText};font-size:14px;line-height:20px;font-weight:500;letter-spacing:-0.005em;text-decoration:none;">
          ${isEn ? "Visit Halo" : "返回 Halo 页面"}
        </a>
      </td>
    </tr>`;

  const html = wrapHaloEmailShell({
    locale: input.locale,
    preheader: isEn
      ? `Confirmed: you are ${queueTag} on the Halo early-access waitlist.`
      : `已确认：你是 Halo 第 ${queueTag} 位首批内测候补用户。`,
    bodyHtml,
    unsubscribeUrl: input.unsubscribeUrl,
  });

  const text = isEn
    ? [
        `Halo · Native Mac Desktop Assistant (${queueTag})`,
        "",
        "You're on the private beta list for Halo on macOS.",
        "We send early-access invites in small waves and will deliver your macOS build straight to this email.",
        "",
        `Visit Halo: ${siteHomeUrl}`,
        `Leave waitlist: ${input.unsubscribeUrl}`,
      ].join("\n")
    : [
        `Halo · 你的 Mac 桌面智能助手（${queueTag}）`,
        "",
        "你已成功加入 Halo macOS 首批内测候补名单。",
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
  const subject = `[Halo Waitlist] 新候补用户 ${queueTag}：${input.email}`;

  const bodyHtml = `
    <tr>
      <td class="halo-body-cell" style="padding:38px 44px 36px;background-color:${DAY.surfaceBg};">
        <p style="margin:0 0 10px;font-family:${MONO_STACK};font-size:11.5px;line-height:16px;font-weight:500;letter-spacing:0.08em;text-transform:uppercase;color:${DAY.sage};">
          NEW WAITLIST USER &middot; ${escapeHtml(queueTag)}
        </p>
        <h1 class="halo-h1" style="margin:0 0 24px;font-size:22px;line-height:30px;font-weight:600;letter-spacing:-0.02em;color:${DAY.ink};">
          ${escapeHtml(input.email)}
        </h1>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;border-collapse:collapse;border-top:1px solid ${DAY.divider};font-size:14px;">
          <tr>
            <td style="padding:13px 0;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">当前总人数</td>
            <td align="right" style="padding:13px 0;color:${DAY.ink};font-family:${MONO_STACK};font-weight:600;border-bottom:1px solid ${DAY.divider};">${input.totalCount}</td>
          </tr>
          <tr>
            <td style="padding:13px 0;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">语言偏好</td>
            <td align="right" style="padding:13px 0;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">${input.locale}</td>
          </tr>
          <tr>
            <td style="padding:13px 0;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">场景 / 模型</td>
            <td align="right" style="padding:13px 0;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">${escapeHtml(input.workflow)} / ${escapeHtml(input.preferredProvider)}</td>
          </tr>
          <tr>
            <td style="padding:13px 0;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">验证时间</td>
            <td align="right" style="padding:13px 0;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">${escapeHtml(timeText)}</td>
          </tr>
        </table>
      </td>
    </tr>`;

  const html = wrapHaloEmailShell({
    locale: "zh",
    preheader: `Halo 新候补用户 ${queueTag}: ${input.email}`,
    bodyHtml,
  });

  const text = [
    `Halo 新候补用户 ${queueTag}`,
    `邮箱：${input.email}`,
    `当前总人数：${input.totalCount}`,
    `语言：${input.locale}`,
    `场景 / 模型：${input.workflow} / ${input.preferredProvider}`,
    `时间：${timeText}`,
  ].join("\n");

  return { subject, text, html };
}
