import { formatLocaleDateTime, localePath, SITE_URL, type Locale } from "./i18n.ts";
import type { PreferredProvider, WaitlistWorkflow } from "./waitlist-db.ts";

const LOGO_DARK_URL = `${SITE_URL}/email-logo-dark.png`;
const LOGO_LIGHT_URL = `${SITE_URL}/email-logo.png`;
const HERO_MEADOW_URL = `${SITE_URL}/visuals/email-hero-meadow.jpg`;
const FOOTER_MEADOW_URL = `${SITE_URL}/visuals/email-footer-meadow.jpg`;

const SANS_STACK =
  "-apple-system,BlinkMacSystemFont,'Inter','PingFang SC','Hiragino Sans GB','Microsoft YaHei','Segoe UI',system-ui,sans-serif";
const MONO_STACK = "'JetBrains Mono','SF Mono',ui-monospace,Menlo,Monaco,Consolas,monospace";

// Daylight botanical palette — sunlit cotton paper, alpine meadow sage & pine ink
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

// Nocturnal botanical palette — deep pine night, moss mist & moonlit ivory for Dark Mode mail clients
const NIGHT = {
  pageBg: "#0F1412",
  surfaceBg: "#0F1412",
  meadowTint: "#161E1B",
  meadowBorder: "#24312B",
  divider: "#1E2823",
  footerBg: "#0C100E",
  ink: "#F2F4EF",
  secondary: "#A6B3AA",
  muted: "#75847A",
  sage: "#52B788",
  ctaBg: "#EDF2EB",
  ctaText: "#0F1412",
  link: "#B9C8BE",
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
      color-scheme: light dark;
      supported-color-schemes: light dark;
    }
    html, body {
      margin: 0 !important;
      padding: 0 !important;
      width: 100% !important;
      min-width: 100% !important;
      background-color: ${DAY.pageBg};
      color: ${DAY.ink};
    }
    img {
      border: 0;
      outline: none;
      text-decoration: none;
      -ms-interpolation-mode: bicubic;
    }
    .halo-logo-dark {
      display: none !important;
    }
    @media only screen and (max-width: 600px) {
      .halo-pad-x {
        padding-left: 22px !important;
        padding-right: 22px !important;
      }
      .halo-header-cell {
        padding: 20px 22px 18px !important;
      }
      .halo-body-cell {
        padding: 32px 22px 34px !important;
      }
      .halo-h1 {
        font-size: 22px !important;
        line-height: 30px !important;
      }
      .halo-tagline {
        font-size: 12px !important;
      }
      .halo-otp-code {
        font-size: 30px !important;
        letter-spacing: 0.2em !important;
        padding-left: 0.2em !important;
      }
      .halo-hide-sm {
        display: none !important;
      }
    }
    @media (prefers-color-scheme: dark) {
      html, body, .halo-page, .halo-surface {
        background-color: ${NIGHT.pageBg} !important;
        color: ${NIGHT.ink} !important;
      }
      .halo-panel {
        background-color: ${NIGHT.meadowTint} !important;
        border-color: ${NIGHT.meadowBorder} !important;
      }
      .halo-divider {
        border-color: ${NIGHT.divider} !important;
      }
      .halo-ink {
        color: ${NIGHT.ink} !important;
      }
      .halo-secondary {
        color: ${NIGHT.secondary} !important;
      }
      .halo-muted {
        color: ${NIGHT.muted} !important;
      }
      .halo-sage {
        color: ${NIGHT.sage} !important;
      }
      .halo-cta {
        background-color: ${NIGHT.ctaBg} !important;
        color: ${NIGHT.ctaText} !important;
      }
      .halo-footer {
        background-color: ${NIGHT.footerBg} !important;
        color: ${NIGHT.muted} !important;
      }
      .halo-link {
        color: ${NIGHT.link} !important;
      }
      .halo-logo-light {
        display: none !important;
      }
      .halo-logo-dark {
        display: block !important;
      }
      .halo-botanical-img {
        filter: brightness(0.82) saturate(0.9) !important;
      }
    }
    /* Outlook.com / Office 365 Dark Mode overrides */
    [data-ogsb] .halo-page,
    [data-ogsb] .halo-surface { background-color: ${NIGHT.pageBg} !important; }
    [data-ogsb] .halo-panel { background-color: ${NIGHT.meadowTint} !important; border-color: ${NIGHT.meadowBorder} !important; }
    [data-ogsb] .halo-footer { background-color: ${NIGHT.footerBg} !important; }
    [data-ogsc] .halo-ink { color: ${NIGHT.ink} !important; }
    [data-ogsc] .halo-secondary { color: ${NIGHT.secondary} !important; }
    [data-ogsc] .halo-muted { color: ${NIGHT.muted} !important; }
    [data-ogsc] .halo-sage { color: ${NIGHT.sage} !important; }
    [data-ogsb] .halo-cta { background-color: ${NIGHT.ctaBg} !important; }
    [data-ogsc] .halo-cta { color: ${NIGHT.ctaText} !important; }
    [data-ogsc] .halo-link { color: ${NIGHT.link} !important; }
    [data-ogsb] .halo-logo-light { display: none !important; }
    [data-ogsb] .halo-logo-dark { display: block !important; }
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
  const productTagline = isEn ? "Your native Mac assistant" : "你的 Mac 桌面智能助手";
  const unsubHtml = opts.unsubscribeUrl
    ? ` &middot; <a href="${escapeHtml(opts.unsubscribeUrl)}" class="halo-link" style="color:${DAY.link};text-decoration:underline;">${isEn ? "Leave waitlist" : "退出候补"}</a>`
    : "";

  return `<!doctype html>
<html lang="${isEn ? "en" : "zh-CN"}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="color-scheme" content="light dark" />
  <meta name="supported-color-schemes" content="light dark" />
  <title>Halo</title>
  ${buildEmailStyles()}
</head>
<body class="halo-page" style="margin:0;padding:0;width:100%;background-color:${DAY.pageBg};color:${DAY.ink};font-family:${SANS_STACK};-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all;">${safePreheader}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="halo-surface" style="width:100%;margin:0;padding:0;background-color:${DAY.surfaceBg};border-collapse:collapse;">
    <tr>
      <td class="halo-header-cell halo-surface" style="padding:22px 44px 20px;background-color:${DAY.surfaceBg};">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;border-collapse:collapse;">
          <tr>
            <td align="left" valign="middle">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;">
                <tr>
                  <td valign="middle" style="padding-right:8px;line-height:0;">
                    <a href="${siteHomeUrl}" target="_blank" style="display:inline-block;text-decoration:none;line-height:0;">
                      <img src="${LOGO_DARK_URL}" width="20" height="20" alt="Halo" class="halo-logo-light" style="display:block;width:20px;height:20px;border:0;" />
                      <img src="${LOGO_LIGHT_URL}" width="20" height="20" alt="Halo" class="halo-logo-dark" style="display:none;width:20px;height:20px;border:0;" />
                    </a>
                  </td>
                  <td valign="middle" class="halo-ink" style="font-size:16px;line-height:20px;color:${DAY.ink};font-weight:600;letter-spacing:-0.025em;">
                    <a href="${siteHomeUrl}" target="_blank" class="halo-ink" style="color:${DAY.ink};text-decoration:none;">Halo</a>
                  </td>
                </tr>
              </table>
            </td>
            <td align="right" valign="middle" class="halo-tagline halo-muted" style="font-size:13px;line-height:20px;color:${DAY.muted};white-space:nowrap;">
              <a href="${siteHomeUrl}" target="_blank" class="halo-muted" style="color:${DAY.muted};text-decoration:none;">${productTagline}</a>
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:0;line-height:0;font-size:0;background-color:#93BFE3;">
        <a href="${siteHomeUrl}" target="_blank" style="display:block;text-decoration:none;">
          <img src="${HERO_MEADOW_URL}" alt="${isEn ? "Halo sunlit alpine sky and wildflower meadow" : "Halo 晴空与野花草地"}" class="halo-botanical-img" style="display:block;width:100%;height:auto;max-height:248px;object-fit:cover;object-position:center bottom;border:0;" />
        </a>
      </td>
    </tr>
    ${opts.bodyHtml}
    <tr>
      <td style="padding:0;line-height:0;font-size:0;background-color:#D8E8F2;">
        <img src="${FOOTER_MEADOW_URL}" alt="" class="halo-botanical-img" style="display:block;width:100%;height:auto;max-height:118px;object-fit:cover;object-position:center;border:0;" />
      </td>
    </tr>
    <tr>
      <td class="halo-footer halo-pad-x" style="padding:20px 44px 24px;background-color:${DAY.footerBg};font-size:12px;line-height:19px;color:${DAY.muted};">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;border-collapse:collapse;">
          <tr>
            <td align="left" valign="middle" class="halo-muted" style="font-size:12px;line-height:19px;color:${DAY.muted};">
              &copy; 2026 Zesto, LLC &middot; <a href="${termsUrl}" class="halo-link" style="color:${DAY.link};text-decoration:none;">${isEn ? "Terms" : "服务条款"}</a> &middot; <a href="${privacyUrl}" class="halo-link" style="color:${DAY.link};text-decoration:none;">${isEn ? "Privacy" : "隐私政策"}</a>${unsubHtml}
            </td>
            <td align="right" valign="middle" class="halo-hide-sm halo-muted" style="font-family:${MONO_STACK};font-size:11.5px;line-height:19px;color:${DAY.muted};white-space:nowrap;">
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
    ? `Your Halo verification code: ${input.code}`
    : `Halo 邮箱验证码：${input.code}`;

  const safeCode = escapeHtml(input.code);
  const bodyHtml = `
    <tr>
      <td class="halo-body-cell halo-surface" style="padding:42px 44px 40px;background-color:${DAY.surfaceBg};">
        <p class="halo-sage" style="margin:0 0 10px;font-family:${MONO_STACK};font-size:11.5px;line-height:16px;font-weight:500;letter-spacing:0.08em;text-transform:uppercase;color:${DAY.sage};">
          ${isEn ? "Email Verification" : "候补邮箱验证"}
        </p>
        <h1 class="halo-h1 halo-ink" style="margin:0 0 12px;font-size:26px;line-height:34px;font-weight:600;letter-spacing:-0.03em;color:${DAY.ink};">
          ${isEn ? "Confirm your place on the waitlist" : "验证邮箱，锁定首批内测席位"}
        </h1>
        <p class="halo-secondary" style="margin:0 0 28px;font-size:15px;line-height:25px;color:${DAY.secondary};">
          ${
            isEn
              ? "Enter this 6-digit code in your browser to confirm your spot. It stays valid for 10 minutes."
              : "请在页面中输入下方 6 位验证码完成候补确认，验证码 10 分钟内有效。"
          }
        </p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="halo-panel" style="width:100%;margin:0 0 28px;border-collapse:separate;background-color:${DAY.meadowTint};border:1px solid ${DAY.meadowBorder};border-radius:16px;">
          <tr>
            <td align="center" style="padding:28px 20px 26px;">
              <div class="halo-otp-code halo-ink" style="padding-left:0.26em;font-family:${MONO_STACK};font-size:38px;line-height:44px;font-weight:600;letter-spacing:0.26em;color:${DAY.ink};">
                ${safeCode}
              </div>
              <div class="halo-muted" style="margin-top:8px;font-size:12.5px;line-height:18px;color:${DAY.muted};">
                ${isEn ? "Expires in 10 minutes" : "10 分钟内有效"}
              </div>
            </td>
          </tr>
        </table>
        <p class="halo-muted" style="margin:0;font-size:13px;line-height:20px;color:${DAY.muted};">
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
        "Halo · Your native Mac assistant",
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
  promoCode?: string | null;
  timeZone?: string | null;
}): { subject: string; text: string; html: string } {
  const isEn = input.locale === "en";
  const siteHomeUrl = `${SITE_URL}${localePath(input.locale)}`;
  const queueTag = `#${String(input.position).padStart(3, "0")}`;
  const cleanPromoCode =
    typeof input.promoCode === "string" && input.promoCode.trim()
      ? input.promoCode.trim()
      : null;

  const subject = isEn
    ? `Welcome to the Halo waitlist (${queueTag})`
    : `欢迎加入 Halo 内测候补（${queueTag}）`;

  const isEarlyBird = input.position <= 100;
  const promoBlock = cleanPromoCode
    ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="halo-panel" style="width:100%;margin:0 0 28px;border-collapse:separate;background-color:${DAY.meadowTint};border:1px solid ${DAY.meadowBorder};border-radius:16px;">
          <tr>
            <td align="center" style="padding:24px 20px 22px;">
              <div class="halo-sage" style="font-family:${MONO_STACK};font-size:11.5px;line-height:16px;font-weight:500;letter-spacing:0.08em;text-transform:uppercase;color:${DAY.sage};">
                ${isEn ? "50% Universal Voucher · Never Expires" : "50% 通用折扣券 · 永不过期"}
              </div>
              <div class="halo-ink" style="margin-top:10px;padding-left:0.12em;font-family:${MONO_STACK};font-size:26px;line-height:34px;font-weight:600;letter-spacing:0.12em;color:${DAY.ink};">
                ${escapeHtml(cleanPromoCode)}
              </div>
              <div class="halo-muted" style="margin-top:8px;font-size:12.5px;line-height:18px;color:${DAY.muted};">
                ${isEn ? "Enter this Stripe code at checkout · Single-use, never expires" : "结账时填入此 Stripe 通用折扣券即可 · 一次性有效，永不过期"}
              </div>
            </td>
          </tr>
        </table>`
    : "";

  const perkRow = isEarlyBird
    ? `<tr>
            <td class="halo-muted halo-divider" style="padding:14px 0;font-size:14px;line-height:20px;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">
              ${isEn ? "50% universal voucher" : "50% 通用折扣券"}
            </td>
            <td align="right" class="halo-sage halo-divider" style="padding:14px 0;font-size:14px;line-height:20px;font-weight:600;color:${DAY.sage};border-bottom:1px solid ${DAY.divider};">
              ${cleanPromoCode ? escapeHtml(cleanPromoCode) : isEn ? "Single-use · Never expires" : "一次性有效 · 永不过期"}
            </td>
          </tr>`
    : "";

  const bodyHtml = `
    <tr>
      <td class="halo-body-cell halo-surface" style="padding:42px 44px 40px;background-color:${DAY.surfaceBg};">
        <p class="halo-sage" style="margin:0 0 10px;font-family:${MONO_STACK};font-size:11.5px;line-height:16px;font-weight:500;letter-spacing:0.08em;text-transform:uppercase;color:${DAY.sage};">
          ${isEn ? `Priority Beta Access · ${escapeHtml(queueTag)}` : `优先内测资格 · ${escapeHtml(queueTag)}`}
        </p>
        <h1 class="halo-h1 halo-ink" style="margin:0 0 14px;font-size:26px;line-height:34px;font-weight:600;letter-spacing:-0.03em;color:${DAY.ink};">
          ${isEn ? "Your priority beta spot is reserved." : "已为你锁定 Halo 优先内测资格。"}
        </h1>
        <p class="halo-secondary" style="margin:0 0 28px;font-size:15px;line-height:25px;color:${DAY.secondary};">
          ${
            isEn
              ? "We roll out macOS beta invites by queue priority and will send the signed build directly to this inbox."
              : "我们将按候补顺序优先发放 macOS 内测版，轮到你时会直接把签名好的安装包发到这个邮箱。"
          }
        </p>
        ${promoBlock}
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="halo-divider" style="width:100%;margin:0 0 32px;border-collapse:collapse;border-top:1px solid ${DAY.divider};">
          <tr>
            <td class="halo-muted halo-divider" style="padding:14px 0;font-size:14px;line-height:20px;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">
              ${isEn ? "Beta queue" : "优先内测排位"}
            </td>
            <td align="right" class="halo-ink halo-divider" style="padding:14px 0;font-family:${MONO_STACK};font-size:15px;line-height:20px;font-weight:600;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">
              ${escapeHtml(queueTag)}
            </td>
          </tr>
          ${perkRow}
          <tr>
            <td class="halo-muted halo-divider" style="padding:14px 0;font-size:14px;line-height:20px;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">
              ${isEn ? "Platform" : "支持环境"}
            </td>
            <td align="right" class="halo-ink halo-divider" style="padding:14px 0;font-size:14px;line-height:20px;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">
              macOS 14+
            </td>
          </tr>
        </table>
        <a href="${siteHomeUrl}" target="_blank" class="halo-cta" style="display:inline-block;padding:12px 26px;border-radius:999px;background-color:${DAY.ctaBg};color:${DAY.ctaText};font-size:14px;line-height:20px;font-weight:500;letter-spacing:-0.005em;text-decoration:none;">
          ${isEn ? "Visit Halo" : "返回 Halo 页面"}
        </a>
      </td>
    </tr>`;

  const html = wrapHaloEmailShell({
    locale: input.locale,
    preheader: isEn
      ? cleanPromoCode
        ? `Priority beta ${queueTag} confirmed — your 50% universal voucher: ${cleanPromoCode}`
        : `Priority beta ${queueTag} confirmed on the Halo waitlist.`
      : cleanPromoCode
        ? `优先内测 ${queueTag} 已确认，50% 通用折扣券：${cleanPromoCode}`
        : `已确认：你是 Halo 第 ${queueTag} 位优先内测候补用户。`,
    bodyHtml,
    unsubscribeUrl: input.unsubscribeUrl,
  });

  const text = isEn
    ? [
        `Halo · Your native Mac assistant (${queueTag})`,
        "",
        "Your priority beta spot for Halo on macOS is reserved.",
        "We send early beta invites in waves and will deliver your signed macOS build straight to this email.",
        ...(cleanPromoCode
          ? [
              "",
              `Your 50% universal Stripe voucher (single-use, never expires): ${cleanPromoCode}`,
            ]
          : []),
        "",
        `Visit Halo: ${siteHomeUrl}`,
        `Leave waitlist: ${input.unsubscribeUrl}`,
      ].join("\n")
    : [
        `Halo · 你的 Mac 桌面智能助手（${queueTag}）`,
        "",
        "你已锁定 Halo macOS 优先内测资格。",
        "我们将按候补顺序分批发放内测安装包，轮到你时会直接发送至该邮箱。",
        ...(cleanPromoCode
          ? [
              "",
              `你的 50% Stripe 通用折扣券（一次性有效，永不过期）：${cleanPromoCode}`,
            ]
          : []),
        "",
        `访问 Halo：${siteHomeUrl}`,
        `退出候补：${input.unsubscribeUrl}`,
      ].join("\n");

  return { subject, text, html };
}

export function renderBetaLaunchEmail(input: {
  email: string;
  position: number;
  locale: Locale;
  version: string;
  downloadUrl: string;
  unsubscribeUrl?: string;
  releaseNotes?: string | null;
}): { subject: string; text: string; html: string } {
  const isEn = input.locale === "en";
  const queueTag = `#${String(input.position).padStart(3, "0")}`;
  const cleanVersion = input.version.trim().replace(/^v/i, "") || "0.1.0";
  const versionLabel = `v${cleanVersion}`;
  const cleanNotes =
    typeof input.releaseNotes === "string" && input.releaseNotes.trim()
      ? input.releaseNotes.trim().slice(0, 260)
      : null;

  const subject = isEn
    ? `Halo macOS Closed Beta (${versionLabel}) is live — download ready (${queueTag})`
    : `Halo macOS 内测版（${versionLabel}）现已开放下载，立即体验（${queueTag}）`;

  const safeDownloadUrl = escapeHtml(input.downloadUrl);
  const notesRow = cleanNotes
    ? `<tr>
            <td class="halo-muted halo-divider" style="padding:14px 0;font-size:14px;line-height:20px;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};vertical-align:top;">
              ${isEn ? "Highlights" : "本次说明"}
            </td>
            <td align="right" class="halo-ink halo-divider" style="padding:14px 0 14px 16px;font-size:14px;line-height:21px;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">
              ${escapeHtml(cleanNotes)}
            </td>
          </tr>`
    : "";

  const bodyHtml = `
    <tr>
      <td class="halo-body-cell halo-surface" style="padding:42px 44px 40px;background-color:${DAY.surfaceBg};">
        <p class="halo-sage" style="margin:0 0 10px;font-family:${MONO_STACK};font-size:11.5px;line-height:16px;font-weight:500;letter-spacing:0.08em;text-transform:uppercase;color:${DAY.sage};">
          ${isEn ? `Closed Beta Live · ${escapeHtml(queueTag)}` : `内测版现已开放 · ${escapeHtml(queueTag)}`}
        </p>
        <h1 class="halo-h1 halo-ink" style="margin:0 0 14px;font-size:26px;line-height:34px;font-weight:600;letter-spacing:-0.03em;color:${DAY.ink};">
          ${isEn ? "Halo macOS Beta is ready for you." : "Halo macOS 内测版已发版，现在可以下载体验了。"}
        </h1>
        <p class="halo-secondary" style="margin:0 0 26px;font-size:15px;line-height:25px;color:${DAY.secondary};">
          ${
            isEn
              ? `Thank you for waiting! As one of our priority beta members (${escapeHtml(queueTag)}), your download and activation access is now unlocked. Visit the website to run a quick macOS pre-flight check and download the installer.`
              : `久等了！作为 Halo 首批优先内测成员（${escapeHtml(queueTag)}），你的下载与客户端激活资格现已正式开通。点击下方按钮前往官网完成 macOS 环境检测，即可直接下载安装包体验。`
          }
        </p>

        <div style="margin:0 0 28px;">
          <a href="${safeDownloadUrl}" target="_blank" class="halo-cta" style="display:inline-block;padding:13px 28px;border-radius:999px;background-color:${DAY.ctaBg};color:${DAY.ctaText};font-size:14.5px;line-height:20px;font-weight:600;letter-spacing:-0.005em;text-decoration:none;">
            ${isEn ? "Download Halo Beta for Mac →" : "前往下载 Halo 内测版 →"}
          </a>
        </div>

        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="halo-divider" style="width:100%;margin:0 0 26px;border-collapse:collapse;border-top:1px solid ${DAY.divider};">
          <tr>
            <td class="halo-muted halo-divider" style="padding:14px 0;font-size:14px;line-height:20px;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">
              ${isEn ? "Beta spot" : "你的内测席位"}
            </td>
            <td align="right" class="halo-ink halo-divider" style="padding:14px 0;font-family:${MONO_STACK};font-size:15px;line-height:20px;font-weight:600;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">
              ${escapeHtml(queueTag)}
            </td>
          </tr>
          <tr>
            <td class="halo-muted halo-divider" style="padding:14px 0;font-size:14px;line-height:20px;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">
              ${isEn ? "Release" : "内测版本"}
            </td>
            <td align="right" class="halo-sage halo-divider" style="padding:14px 0;font-family:${MONO_STACK};font-size:14px;line-height:20px;font-weight:600;color:${DAY.sage};border-bottom:1px solid ${DAY.divider};">
              ${escapeHtml(versionLabel)}
            </td>
          </tr>
          <tr>
            <td class="halo-muted halo-divider" style="padding:14px 0;font-size:14px;line-height:20px;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">
              ${isEn ? "Requirements" : "系统要求"}
            </td>
            <td align="right" class="halo-ink halo-divider" style="padding:14px 0;font-size:14px;line-height:20px;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">
              Apple Silicon (M1–M4) &middot; macOS 14.0+
            </td>
          </tr>
          <tr>
            <td class="halo-muted halo-divider" style="padding:14px 0;font-size:14px;line-height:20px;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">
              ${isEn ? "Device policy" : "绑定规则"}
            </td>
            <td align="right" class="halo-ink halo-divider" style="padding:14px 0;font-size:14px;line-height:20px;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">
              ${isEn ? "1 account binds 1 Mac" : "1 个账号严格绑定 1 台 Mac"}
            </td>
          </tr>
          ${notesRow}
        </table>

        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="halo-panel" style="width:100%;margin:0 0 22px;border-collapse:separate;background-color:${DAY.meadowTint};border:1px solid ${DAY.meadowBorder};border-radius:16px;">
          <tr>
            <td style="padding:20px 22px;">
              <div class="halo-ink" style="font-size:13.5px;line-height:20px;font-weight:600;color:${DAY.ink};margin-bottom:8px;">
                ${isEn ? "Quick start in 3 steps" : "3 步快速开始体验"}
              </div>
              <div class="halo-secondary" style="font-size:13.5px;line-height:22px;color:${DAY.secondary};">
                ${
                  isEn
                    ? "1. Click the download button above and verify this email to run the macOS check and grab the .dmg installer.<br />2. Drag Halo.app into Applications and open it (follow the first-open tip on the download page if macOS prompts).<br />3. Sign in inside Halo with this same email &amp; 6-digit code — your first sign-in locks this account to your Mac."
                    : "1. 点击上方按钮前往官网，使用当前邮箱验证后完成 macOS 环境检测，即可选择全球/中国加速线路下载 .dmg 安装包。<br />2. 双击将 Halo.app 拖入「应用程序」文件夹（若首次打开遇到系统安全提示，按下载页指引一键放行即可）。<br />3. 打开 Halo 后输入本邮箱接收 6 位验证码即可登录激活（首次登录将自动锁定当前 Mac 硬件）。"
                }
              </div>
            </td>
          </tr>
        </table>

        <p class="halo-muted" style="margin:0;font-size:13px;line-height:20px;color:${DAY.muted};">
          ${
            isEn
              ? "Need to switch Macs later or have beta feedback? Just reply to this email or submit feedback right inside Halo."
              : "体验中有任何建议，或后续遇到换机解绑需求，直接回复此邮件或在 Halo 应用内提交反馈即可。"
          }
        </p>
      </td>
    </tr>`;

  const html = wrapHaloEmailShell({
    locale: input.locale,
    preheader: isEn
      ? `Halo macOS Closed Beta (${versionLabel}) is now live — your spot ${queueTag} is ready to download.`
      : `Halo macOS 内测版（${versionLabel}）已发版，你的席位 ${queueTag} 现已开放下载体验。`,
    bodyHtml,
    unsubscribeUrl: input.unsubscribeUrl,
  });

  const text = isEn
    ? [
        `Halo macOS Closed Beta (${versionLabel}) is now live!`,
        "",
        `Your priority beta spot: ${queueTag}`,
        `Download now: ${input.downloadUrl}`,
        "",
        "Quick start:",
        "1. Open the link above and verify this email to run the macOS check and download the .dmg.",
        "2. Drag Halo.app into Applications.",
        "3. Sign in inside Halo with this email and a 6-digit verification code (1 account binds 1 Mac).",
        "",
        "Requirements: Apple Silicon (M1-M4), macOS 14.0+.",
        ...(cleanNotes ? ["", `Release note: ${cleanNotes}`] : []),
        ...(input.unsubscribeUrl ? ["", `Leave waitlist: ${input.unsubscribeUrl}`] : []),
      ].join("\n")
    : [
        `Halo macOS 内测版（${versionLabel}）现已开放下载！`,
        "",
        `你的优先内测席位：${queueTag}`,
        `立即下载体验：${input.downloadUrl}`,
        "",
        "快速开始：",
        "1. 打开上方链接并用本邮箱验证，完成 macOS 环境检测后即可下载 .dmg 安装包。",
        "2. 将 Halo.app 拖入「应用程序」文件夹（首次打开如遇系统提示，按下载页引导放行即可）。",
        "3. 在 Halo 内使用本邮箱接收 6 位验证码登录激活（内测期间 1 账号严格绑定 1 台 Mac）。",
        "",
        "系统要求：Apple Silicon（M1–M4）芯片，macOS 14.0 及以上。",
        ...(cleanNotes ? ["", `本次说明：${cleanNotes}`] : []),
        ...(input.unsubscribeUrl ? ["", `退出候补：${input.unsubscribeUrl}`] : []),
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
  promoCode?: string | null;
  nowSec?: number;
  timeZone?: string | null;
}): { subject: string; text: string; html: string } {
  const queueTag = `#${String(input.position).padStart(3, "0")}`;
  const cleanPromoCode =
    typeof input.promoCode === "string" && input.promoCode.trim()
      ? input.promoCode.trim()
      : null;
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

  const promoRow = cleanPromoCode
    ? `<tr>
            <td class="halo-muted halo-divider" style="padding:13px 0;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">50% 通用折扣券</td>
            <td align="right" class="halo-sage halo-divider" style="padding:13px 0;color:${DAY.sage};font-family:${MONO_STACK};font-weight:600;border-bottom:1px solid ${DAY.divider};">${escapeHtml(cleanPromoCode)}</td>
          </tr>`
    : "";

  const bodyHtml = `
    <tr>
      <td class="halo-body-cell halo-surface" style="padding:38px 44px 36px;background-color:${DAY.surfaceBg};">
        <p class="halo-sage" style="margin:0 0 10px;font-family:${MONO_STACK};font-size:11.5px;line-height:16px;font-weight:500;letter-spacing:0.08em;text-transform:uppercase;color:${DAY.sage};">
          NEW WAITLIST USER &middot; ${escapeHtml(queueTag)}
        </p>
        <h1 class="halo-h1 halo-ink" style="margin:0 0 24px;font-size:22px;line-height:30px;font-weight:600;letter-spacing:-0.02em;color:${DAY.ink};">
          ${escapeHtml(input.email)}
        </h1>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="halo-divider" style="width:100%;border-collapse:collapse;border-top:1px solid ${DAY.divider};font-size:14px;">
          <tr>
            <td class="halo-muted halo-divider" style="padding:13px 0;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">当前总人数</td>
            <td align="right" class="halo-ink halo-divider" style="padding:13px 0;color:${DAY.ink};font-family:${MONO_STACK};font-weight:600;border-bottom:1px solid ${DAY.divider};">${input.totalCount}</td>
          </tr>
          ${promoRow}
          <tr>
            <td class="halo-muted halo-divider" style="padding:13px 0;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">语言偏好</td>
            <td align="right" class="halo-ink halo-divider" style="padding:13px 0;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">${input.locale}</td>
          </tr>
          <tr>
            <td class="halo-muted halo-divider" style="padding:13px 0;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">场景 / 模型</td>
            <td align="right" class="halo-ink halo-divider" style="padding:13px 0;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">${escapeHtml(input.workflow)} / ${escapeHtml(input.preferredProvider)}</td>
          </tr>
          <tr>
            <td class="halo-muted halo-divider" style="padding:13px 0;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">验证时间</td>
            <td align="right" class="halo-ink halo-divider" style="padding:13px 0;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">${escapeHtml(timeText)}</td>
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
    ...(cleanPromoCode ? [`50% 通用折扣券：${cleanPromoCode}`] : []),
    `语言：${input.locale}`,
    `场景 / 模型：${input.workflow} / ${input.preferredProvider}`,
    `时间：${timeText}`,
  ].join("\n");

  return { subject, text, html };
}

const FEEDBACK_CATEGORY_LABELS: Record<string, string> = {
  bug: "功能异常",
  gui_accuracy: "点击/识别",
  voice: "语音/ASR",
  model: "模型回复",
  performance: "卡顿耗时",
  other: "其他",
};

export function renderAdminFeedbackEmail(input: {
  ticketId: string;
  category: string;
  source: string;
  title: string;
  description: string;
  contact?: string;
  appVersion?: string;
  appBuild?: number | null;
  packageBuild?: number | null;
  osVersion?: string;
  arch?: string;
  controlProvider?: string;
  controlModel?: string;
  controlThinkingLevel?: string;
  logCount: number;
  nowSec?: number;
  timeZone?: string | null;
}): { subject: string; text: string; html: string } {
  const categoryLabel = FEEDBACK_CATEGORY_LABELS[input.category] ?? input.category;
  const sourceLabel = input.source === "agent_prefilled" ? "Halo 对话预填" : "用户手动提交";
  const timeText = formatLocaleDateTime(
    input.nowSec ?? Math.floor(Date.now() / 1000),
    "zh",
    {
      includeYear: true,
      includeTimeZone: true,
      timeZone: input.timeZone ?? "Asia/Shanghai",
    },
  );
  const cleanTitle = input.title.trim() || "问题反馈";
  const cleanDesc = input.description.trim() || "（未填写详细描述）";
  const cleanContact = input.contact?.trim() || "";
  const buildParts = [
    input.appVersion ? `v${input.appVersion}` : "",
    input.appBuild ? `build ${input.appBuild}` : "",
    input.packageBuild && input.packageBuild !== input.appBuild
      ? `hot ${input.packageBuild}`
      : "",
  ].filter(Boolean);
  const envSummary = [
    buildParts.join(" · "),
    input.osVersion ? `macOS ${input.osVersion}` : "",
    input.arch || "",
  ]
    .filter(Boolean)
    .join(" / ") || "-";
  const modelSummary = [
    input.controlProvider && input.controlModel
      ? `${input.controlProvider} / ${input.controlModel}`
      : input.controlModel || input.controlProvider || "",
    input.controlThinkingLevel ? `thinking: ${input.controlThinkingLevel}` : "",
  ]
    .filter(Boolean)
    .join(" · ") || "-";

  const subject = `[Halo Feedback] [${categoryLabel}] ${cleanTitle} (${input.ticketId})`;

  const contactRow = cleanContact
    ? `<tr>
            <td class="halo-muted halo-divider" style="padding:12px 0;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">联系方式</td>
            <td align="right" class="halo-ink halo-divider" style="padding:12px 0;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">${escapeHtml(cleanContact)}</td>
          </tr>`
    : "";

  const descHtml = escapeHtml(cleanDesc).replace(/\r?\n/g, "<br />");

  const bodyHtml = `
    <tr>
      <td class="halo-body-cell halo-surface" style="padding:38px 44px 36px;background-color:${DAY.surfaceBg};">
        <p class="halo-sage" style="margin:0 0 10px;font-family:${MONO_STACK};font-size:11.5px;line-height:16px;font-weight:500;letter-spacing:0.08em;text-transform:uppercase;color:${DAY.sage};">
          NEW FEEDBACK &middot; ${escapeHtml(input.ticketId)} &middot; ${escapeHtml(categoryLabel)}
        </p>
        <h1 class="halo-h1 halo-ink" style="margin:0 0 18px;font-size:21px;line-height:29px;font-weight:600;letter-spacing:-0.02em;color:${DAY.ink};">
          ${escapeHtml(cleanTitle)}
        </h1>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="halo-panel" style="width:100%;margin:0 0 24px;border-collapse:separate;background-color:${DAY.meadowTint};border:1px solid ${DAY.meadowBorder};border-radius:14px;">
          <tr>
            <td class="halo-secondary" style="padding:18px 20px;font-size:14px;line-height:23px;color:${DAY.secondary};">
              ${descHtml}
            </td>
          </tr>
        </table>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="halo-divider" style="width:100%;border-collapse:collapse;border-top:1px solid ${DAY.divider};font-size:13.5px;">
          <tr>
            <td class="halo-muted halo-divider" style="padding:12px 0;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">工单编号</td>
            <td align="right" class="halo-sage halo-divider" style="padding:12px 0;color:${DAY.sage};font-family:${MONO_STACK};font-weight:600;border-bottom:1px solid ${DAY.divider};">${escapeHtml(input.ticketId)}</td>
          </tr>
          <tr>
            <td class="halo-muted halo-divider" style="padding:12px 0;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">分类 / 来源</td>
            <td align="right" class="halo-ink halo-divider" style="padding:12px 0;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">${escapeHtml(categoryLabel)} / ${escapeHtml(sourceLabel)}</td>
          </tr>
          ${contactRow}
          <tr>
            <td class="halo-muted halo-divider" style="padding:12px 0;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">版本环境</td>
            <td align="right" class="halo-ink halo-divider" style="padding:12px 0;color:${DAY.ink};font-family:${MONO_STACK};font-size:12.5px;border-bottom:1px solid ${DAY.divider};">${escapeHtml(envSummary)}</td>
          </tr>
          <tr>
            <td class="halo-muted halo-divider" style="padding:12px 0;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">模型配置</td>
            <td align="right" class="halo-ink halo-divider" style="padding:12px 0;color:${DAY.ink};font-family:${MONO_STACK};font-size:12.5px;border-bottom:1px solid ${DAY.divider};">${escapeHtml(modelSummary)}</td>
          </tr>
          <tr>
            <td class="halo-muted halo-divider" style="padding:12px 0;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">附带日志</td>
            <td align="right" class="halo-ink halo-divider" style="padding:12px 0;color:${DAY.ink};font-family:${MONO_STACK};border-bottom:1px solid ${DAY.divider};">${input.logCount} 条脱敏日志</td>
          </tr>
          <tr>
            <td class="halo-muted halo-divider" style="padding:12px 0;color:${DAY.muted};border-bottom:1px solid ${DAY.divider};">提交时间</td>
            <td align="right" class="halo-ink halo-divider" style="padding:12px 0;color:${DAY.ink};border-bottom:1px solid ${DAY.divider};">${escapeHtml(timeText)}</td>
          </tr>
        </table>
      </td>
    </tr>`;

  const html = wrapHaloEmailShell({
    locale: "zh",
    preheader: `[${categoryLabel}] ${cleanTitle} (${input.ticketId})`,
    bodyHtml,
  });

  const text = [
    `Halo 收到新问题反馈：${input.ticketId}`,
    `分类：${categoryLabel}（${sourceLabel}）`,
    `标题：${cleanTitle}`,
    "",
    "详细描述：",
    cleanDesc,
    "",
    ...(cleanContact ? [`联系方式：${cleanContact}`] : []),
    `版本环境：${envSummary}`,
    `模型配置：${modelSummary}`,
    `附带日志：${input.logCount} 条脱敏日志`,
    `提交时间：${timeText}`,
  ].join("\n");

  return { subject, text, html };
}

export function renderOpenSourceNoticeEmail(input: {
  email: string;
  position: number;
  locale: Locale;
  repoUrl: string;
  unsubscribeUrl?: string;
}): { subject: string; text: string; html: string } {
  const isEn = input.locale === "en";
  const safeRepoUrl = escapeHtml(input.repoUrl);
  const queueTag = `#${String(input.position).padStart(3, "0")}`;

  const subject = isEn
    ? "Halo is now open source (MIT) — update on waitlist & 50% voucher"
    : "Halo 现已开源（MIT 协议）· 原内测与 50% 通用折扣券变更通知";

  const bodyHtml = `
    <tr>
      <td class="halo-body-cell halo-surface" style="padding:42px 44px 40px;background-color:${DAY.surfaceBg};">
        <p class="halo-sage" style="margin:0 0 10px;font-family:${MONO_STACK};font-size:11.5px;line-height:16px;font-weight:500;letter-spacing:0.08em;text-transform:uppercase;color:${DAY.sage};">
          ${isEn ? `Open Source Release · ${escapeHtml(queueTag)}` : `开源公告 · ${escapeHtml(queueTag)}`}
        </p>
        <h1 class="halo-h1 halo-ink" style="margin:0 0 14px;font-size:26px;line-height:34px;font-weight:600;letter-spacing:-0.03em;color:${DAY.ink};">
          ${isEn ? "Halo is now open source under MIT." : "Halo 已正式以 MIT 协议开源。"}
        </h1>
        <p class="halo-secondary" style="margin:0 0 22px;font-size:15px;line-height:25px;color:${DAY.secondary};">
          ${
            isEn
              ? "Thank you for your early interest in Halo. Because Halo started as a personal tool for daily Mac use and will not be operated as a commercial product, we have decided to open source the full repository on GitHub under the MIT License."
              : "感谢你早期关注并加入 Halo 候补名单。Halo 最初是为了作者个人日常使用而打磨的 macOS 助手，我们决定不再将其作为商业产品运营，现已将完整源码以 MIT 协议开源至 GitHub。"
          }
        </p>

        <div style="margin:0 0 28px;">
          <a href="${safeRepoUrl}" target="_blank" class="halo-cta" style="display:inline-block;padding:13px 28px;border-radius:999px;background-color:${DAY.ctaBg};color:${DAY.ctaText};font-size:14.5px;line-height:20px;font-weight:600;letter-spacing:-0.005em;text-decoration:none;">
            ${isEn ? "View Halo on GitHub →" : "前往 GitHub 仓库 →"}
          </a>
        </div>

        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="halo-panel" style="width:100%;margin:0 0 24px;border-collapse:separate;background-color:${DAY.meadowTint};border:1px solid ${DAY.meadowBorder};border-radius:16px;">
          <tr>
            <td style="padding:20px 22px;">
              <div class="halo-ink" style="font-size:14px;line-height:20px;font-weight:600;color:${DAY.ink};margin-bottom:10px;">
                ${isEn ? "Key updates" : "本次变更说明"}
              </div>
              <div class="halo-secondary" style="font-size:13.5px;line-height:23px;color:${DAY.secondary};">
                ${
                  isEn
                    ? `1. <strong>Free &amp; unlocked</strong>: The closed-beta sign-in gate and 1:1 Mac device lock have been removed in the latest update (v0.1.59 build 113). You can use Halo freely or build it yourself from source.<br />2. <strong>50% vouchers voided</strong>: Since Halo is now free and open source with no paid tier planned, all previously issued <strong>50% Stripe universal vouchers</strong> have been deactivated and voided.<br />3. <strong>Waitlist &amp; group closed</strong>: The waitlist signup, beta download gate, and user group links on the website have been retired.`
                    : `1. <strong>免费开源、取消门禁</strong>：桌面端最新热更（v0.1.59 build 113）已移除内测登录与单机设备绑定限制，已安装用户重启更新即可免登录使用，也欢迎从 GitHub 拉取源码自由构建定制。<br />2. <strong>50% 通用折扣券已统一作废</strong>：因 Halo 转为免费开源项目、不再推出商业收费版本，此前随候补邮件发放的 Stripe <strong>50% 通用折扣券已全部停用并作废失效</strong>。<br />3. <strong>下线候补与用户群</strong>：官网原内测候补、网页内测下载及微信用户群入口已同步移除。`
                }
              </div>
            </td>
          </tr>
        </table>

        <p class="halo-muted" style="margin:0;font-size:13px;line-height:20px;color:${DAY.muted};">
          ${
            isEn
              ? `Repository: ${safeRepoUrl}. Thank you again for following Halo from the start.`
              : `GitHub 仓库：${safeRepoUrl}。再次感谢大家从最初开始的关注与支持。`
          }
        </p>
      </td>
    </tr>`;

  const html = wrapHaloEmailShell({
    locale: input.locale,
    preheader: isEn
      ? "Halo is now open source under MIT; previously issued 50% Stripe vouchers have been voided."
      : "Halo 现已以 MIT 协议开源，此前发放的 50% 通用折扣券已统一作废。",
    bodyHtml,
    unsubscribeUrl: input.unsubscribeUrl,
  });

  const text = isEn
    ? [
        `Halo is now open source under the MIT License (${queueTag})`,
        "",
        "Thank you for your early interest in Halo. We decided not to operate Halo as a commercial product and have open sourced the full repository on GitHub.",
        "",
        `GitHub repository: ${input.repoUrl}`,
        "",
        "What changed:",
        "1. Free & unlocked: The closed-beta login gate and 1:1 Mac device lock have been removed in v0.1.59 (build 113). Feel free to use or build Halo from source.",
        "2. 50% vouchers voided: Because Halo is now free and open source with no paid tier planned, all previously issued 50% Stripe universal vouchers have been deactivated and voided.",
        "3. Waitlist & group closed: The waitlist, beta download gate, and user group links on the website have been retired.",
        "",
        "Thank you again for your early support.",
        ...(input.unsubscribeUrl ? ["", `Remove historical email record: ${input.unsubscribeUrl}`] : []),
      ].join("\n")
    : [
        `Halo 现已以 MIT 协议正式开源（${queueTag}）`,
        "",
        "感谢你早期关注并加入 Halo 候补名单。Halo 最初是为作者个人日常使用而打磨的 macOS 助手，我们决定不再将其作为商业产品运营，现已将完整源码以 MIT 协议开源至 GitHub。",
        "",
        `GitHub 仓库：${input.repoUrl}`,
        "",
        "本次变更说明：",
        "1. 免费开源、取消门禁：桌面端最新热更（v0.1.59 build 113）已移除内测登录与单机设备绑定限制，已安装用户更新后即可免登录使用，也欢迎从源码自由构建定制。",
        "2. 50% 通用折扣券已统一作废：因 Halo 转为免费开源项目、不再推出商业收费版本，此前随候补邮件发放的 Stripe 50% 通用折扣券已全部停用并作废失效。",
        "3. 下线候补与用户群：官网原内测候补、网页内测下载及微信用户群入口已同步移除。",
        "",
        "再次感谢大家从最初开始的关注与支持。",
        ...(input.unsubscribeUrl ? ["", `删除历史登记邮箱：${input.unsubscribeUrl}`] : []),
      ].join("\n");

  return { subject, text, html };
}
