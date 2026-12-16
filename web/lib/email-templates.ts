import { formatLocaleDateTime, localePath, SITE_URL, type Locale } from "./i18n.ts";
import type { PreferredProvider, WaitlistWorkflow } from "./waitlist-db.ts";

const LOGO_URL = `${SITE_URL}/email-logo.png`;
const HERO_MEADOW_URL = `${SITE_URL}/visuals/email-hero-meadow.jpg`;
const FOOTER_MEADOW_URL = `${SITE_URL}/visuals/email-footer-meadow.jpg`;

const SANS_STACK =
  "-apple-system,BlinkMacSystemFont,'Inter','PingFang SC','Hiragino Sans GB','Microsoft YaHei','Segoe UI',system-ui,sans-serif";
const MONO_STACK = "'JetBrains Mono','SF Mono',ui-monospace,Menlo,Monaco,Consolas,monospace";

// Daylight palette — aligned with halo.evanlong.me sunlit sky & wildflower meadow
const LIGHT = {
  pageBg: "#F7F9FC",
  surfaceBg: "#FFFFFF",
  panelBg: "#F3F7FB",
  panelBorder: "#DCE6F0",
  divider: "#E6EDF4",
  footerBg: "#F2F6FA",
  ink: "#111318",
  secondary: "#475061",
  muted: "#6B7588",
  eyebrow: "#2563A8",
  emerald: "#047857",
  ctaBg: "#111318",
  ctaText: "#FFFFFF",
  link: "#374151",
} as const;

// Nocturnal palette — alpine twilight slate harmonized for Dark Mode mail clients
const DARK = {
  pageBg: "#0B0E14",
  surfaceBg: "#10151E",
  panelBg: "#161D2A",
  panelBorder: "#263245",
  divider: "#202A3A",
  footerBg: "#0D1119",
  ink: "#F3F6FA",
  secondary: "#A8B3C5",
  muted: "#7F8CA3",
  eyebrow: "#7CC4FA",
  emerald: "#34D399",
  ctaBg: "#F3F6FA",
  ctaText: "#0B0E14",
  link: "#C5D0E0",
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
    }
    img {
      border: 0;
      outline: none;
      text-decoration: none;
      -ms-interpolation-mode: bicubic;
    }
    @media only screen and (max-width: 600px) {
      .halo-pad-x {
        padding-left: 20px !important;
        padding-right: 20px !important;
      }
      .halo-body-cell {
        padding: 28px 20px 28px !important;
      }
      .halo-h1 {
        font-size: 21px !important;
        line-height: 29px !important;
      }
      .halo-otp-code {
        font-size: 30px !important;
        letter-spacing: 0.2em !important;
      }
    }
    @media (prefers-color-scheme: dark) {
      html, body, .halo-page {
        background-color: ${DARK.pageBg} !important;
        color: ${DARK.ink} !important;
      }
      .halo-surface {
        background-color: ${DARK.surfaceBg} !important;
      }
      .halo-header {
        background-color: ${DARK.surfaceBg} !important;
        border-bottom-color: ${DARK.divider} !important;
      }
      .halo-panel {
        background-color: ${DARK.panelBg} !important;
        border-color: ${DARK.panelBorder} !important;
      }
      .halo-divider {
        border-color: ${DARK.divider} !important;
      }
      .halo-ink {
        color: ${DARK.ink} !important;
      }
      .halo-secondary {
        color: ${DARK.secondary} !important;
      }
      .halo-muted {
        color: ${DARK.muted} !important;
      }
      .halo-eyebrow {
        color: ${DARK.eyebrow} !important;
      }
      .halo-emerald {
        color: ${DARK.emerald} !important;
      }
      .halo-cta {
        background-color: ${DARK.ctaBg} !important;
        color: ${DARK.ctaText} !important;
      }
      .halo-footer {
        background-color: ${DARK.footerBg} !important;
        border-top-color: ${DARK.divider} !important;
        color: ${DARK.muted} !important;
      }
      .halo-link {
        color: ${DARK.link} !important;
      }
      .halo-logo-badge {
        background-color: #18202D !important;
        border-color: rgba(255, 255, 255, 0.18) !important;
      }
      .halo-botanical-img {
        filter: brightness(0.84) saturate(0.92) !important;
      }
    }
    /* Outlook.com / Office 365 Dark Mode overrides */
    [data-ogsb] .halo-page { background-color: ${DARK.pageBg} !important; }
    [data-ogsb] .halo-surface,
    [data-ogsb] .halo-header { background-color: ${DARK.surfaceBg} !important; }
    [data-ogsb] .halo-panel { background-color: ${DARK.panelBg} !important; border-color: ${DARK.panelBorder} !important; }
    [data-ogsb] .halo-footer { background-color: ${DARK.footerBg} !important; }
    [data-ogsc] .halo-ink { color: ${DARK.ink} !important; }
    [data-ogsc] .halo-secondary { color: ${DARK.secondary} !important; }
    [data-ogsc] .halo-muted { color: ${DARK.muted} !important; }
    [data-ogsc] .halo-eyebrow { color: ${DARK.eyebrow} !important; }
    [data-ogsc] .halo-emerald { color: ${DARK.emerald} !important; }
    [data-ogsb] .halo-cta { background-color: ${DARK.ctaBg} !important; }
    [data-ogsc] .halo-cta { color: ${DARK.ctaText} !important; }
    [data-ogsb] .halo-logo-badge { background-color: #18202D !important; border-color: rgba(255, 255, 255, 0.18) !important; }
    [data-ogsc] .halo-link { color: ${DARK.link} !important; }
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
  const unsubHtml = opts.unsubscribeUrl
    ? ` &middot; <a href="${escapeHtml(opts.unsubscribeUrl)}" class="halo-link" style="color:${LIGHT.link};text-decoration:underline;">${isEn ? "Leave waitlist" : "退出候补"}</a>`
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
<body class="halo-page" style="margin:0;padding:0;width:100%;background-color:${LIGHT.pageBg};color:${LIGHT.ink};font-family:${SANS_STACK};-webkit-font-smoothing:antialiased;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;mso-hide:all;">${safePreheader}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="halo-surface" style="width:100%;margin:0;padding:0;background-color:${LIGHT.surfaceBg};border-collapse:collapse;">
    <tr>
      <td class="halo-header halo-pad-x" style="padding:18px 40px;background-color:${LIGHT.surfaceBg};border-bottom:1px solid ${LIGHT.divider};">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;border-collapse:collapse;">
          <tr>
            <td align="left" valign="middle">
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="border-collapse:collapse;">
                <tr>
                  <td valign="middle" style="padding-right:10px;">
                    <a href="${siteHomeUrl}" target="_blank" class="halo-logo-badge" style="display:inline-block;padding:3px;border-radius:7px;background-color:#111318;border:1px solid rgba(17,19,24,0.12);text-decoration:none;line-height:0;">
                      <img src="${LOGO_URL}" width="20" height="20" alt="Halo" style="display:block;width:20px;height:20px;border:0;" />
                    </a>
                  </td>
                  <td valign="middle" class="halo-ink" style="font-size:15px;line-height:20px;color:${LIGHT.ink};font-weight:600;letter-spacing:-0.02em;">
                    <a href="${siteHomeUrl}" target="_blank" class="halo-ink" style="color:${LIGHT.ink};text-decoration:none;">Halo</a>
                  </td>
                </tr>
              </table>
            </td>
            <td align="right" valign="middle" class="halo-muted" style="font-family:${MONO_STACK};font-size:12px;color:${LIGHT.muted};">
              halo.evanlong.me
            </td>
          </tr>
        </table>
      </td>
    </tr>
    <tr>
      <td style="padding:0;line-height:0;font-size:0;background-color:#7EB2DE;">
        <a href="${siteHomeUrl}" target="_blank" style="display:block;text-decoration:none;">
          <img src="${HERO_MEADOW_URL}" alt="${isEn ? "Halo sunlit sky and wildflower meadow" : "Halo 晴空与野花草地"}" class="halo-botanical-img" style="display:block;width:100%;height:auto;max-height:240px;object-fit:cover;object-position:center bottom;border:0;" />
        </a>
      </td>
    </tr>
    ${opts.bodyHtml}
    <tr>
      <td style="padding:0;line-height:0;font-size:0;background-color:#CBE2F3;">
        <img src="${FOOTER_MEADOW_URL}" alt="" class="halo-botanical-img" style="display:block;width:100%;height:auto;max-height:112px;object-fit:cover;object-position:center;border:0;" />
      </td>
    </tr>
    <tr>
      <td class="halo-footer halo-pad-x" style="padding:18px 40px;border-top:1px solid ${LIGHT.divider};background-color:${LIGHT.footerBg};font-size:12px;line-height:18px;color:${LIGHT.muted};">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%;border-collapse:collapse;">
          <tr>
            <td align="left" valign="middle" class="halo-muted" style="font-size:12px;line-height:18px;color:${LIGHT.muted};">
              &copy; 2026 Zesto, LLC &middot; <a href="${termsUrl}" class="halo-link" style="color:${LIGHT.link};text-decoration:none;">${isEn ? "Terms" : "服务条款"}</a> &middot; <a href="${privacyUrl}" class="halo-link" style="color:${LIGHT.link};text-decoration:none;">${isEn ? "Privacy" : "隐私政策"}</a>${unsubHtml}
            </td>
            <td align="right" valign="middle" class="halo-muted" style="font-family:${MONO_STACK};font-size:11px;line-height:18px;color:${LIGHT.muted};">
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
      <td class="halo-body-cell halo-surface" style="padding:36px 40px 36px;background-color:${LIGHT.surfaceBg};">
        <p class="halo-eyebrow" style="margin:0 0 8px;font-family:${MONO_STACK};font-size:12px;line-height:18px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:${LIGHT.eyebrow};">
          ${isEn ? "WAITLIST VERIFICATION" : "候补邮箱验证"}
        </p>
        <h1 class="halo-h1 halo-ink" style="margin:0 0 12px;font-size:24px;line-height:32px;font-weight:600;letter-spacing:-0.025em;color:${LIGHT.ink};">
          ${isEn ? "Verify your spot on the Halo waitlist" : "验证邮箱，锁定 Halo 首批内测席位"}
        </h1>
        <p class="halo-secondary" style="margin:0 0 26px;font-size:15px;line-height:24px;color:${LIGHT.secondary};">
          ${
            isEn
              ? "Enter this 6-digit code in your browser to confirm your email. It expires in 10 minutes."
              : "请在页面中输入以下 6 位验证码完成候补确认，验证码 10 分钟内有效。"
          }
        </p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="halo-panel" style="width:100%;margin:0 0 26px;border-collapse:separate;background-color:${LIGHT.panelBg};border:1px solid ${LIGHT.panelBorder};border-radius:14px;">
          <tr>
            <td align="center" class="halo-otp-code halo-ink" style="padding:24px 20px;font-family:${MONO_STACK};font-size:36px;line-height:42px;font-weight:600;letter-spacing:0.24em;color:${LIGHT.ink};">
              ${safeCode}
            </td>
          </tr>
        </table>
        <p class="halo-muted" style="margin:0;font-size:13px;line-height:20px;color:${LIGHT.muted};">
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
        "Halo 内测候补验证",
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
    ? `You're ${queueTag} on the Halo early-access waitlist`
    : `你已加入 Halo 首批内测候补（第 ${queueTag} 位）`;

  const isEarlyBird = input.position <= 100;
  const perkRow = isEarlyBird
    ? `<tr>
            <td class="halo-secondary halo-divider" style="padding:15px 20px;font-size:14px;color:${LIGHT.secondary};border-bottom:1px solid ${LIGHT.divider};">
              ${isEn ? "Early-bird perk" : "早鸟专属权益"}
            </td>
            <td align="right" class="halo-emerald halo-divider" style="padding:15px 20px;font-size:14px;font-weight:600;color:${LIGHT.emerald};border-bottom:1px solid ${LIGHT.divider};">
              ${isEn ? "50% off first purchase" : "正式版首次 50% 优惠"}
            </td>
          </tr>`
    : "";

  const bodyHtml = `
    <tr>
      <td class="halo-body-cell halo-surface" style="padding:36px 40px 36px;background-color:${LIGHT.surfaceBg};">
        <p class="halo-eyebrow" style="margin:0 0 8px;font-family:${MONO_STACK};font-size:12px;line-height:18px;font-weight:600;letter-spacing:0.06em;text-transform:uppercase;color:${LIGHT.eyebrow};">
          ${isEn ? `EARLY ACCESS ${escapeHtml(queueTag)}` : `首批内测席位 ${escapeHtml(queueTag)}`}
        </p>
        <h1 class="halo-h1 halo-ink" style="margin:0 0 14px;font-size:24px;line-height:32px;font-weight:600;letter-spacing:-0.025em;color:${LIGHT.ink};">
          ${isEn ? "You're on the Halo private beta list." : "已为你锁定 Halo 首批内测席位。"}
        </h1>
        <p class="halo-secondary" style="margin:0 0 24px;font-size:15px;line-height:24px;color:${LIGHT.secondary};">
          ${
            isEn
              ? "We are inviting early macOS users in small waves as we polish live 1 FPS frame streaming, strictly zero-pixel UI tree actions, full-duplex realtime voice, and BYOK model routing. When your invite is ready, we will send the macOS build directly to this address."
              : "我们正在分批邀请首批 macOS 内测用户，共同打磨无感视频帧流、严格零像素真不采图、全双工实时语音与 BYOK 多模型直连。轮到你的批次时，我们会直接把签名好的 macOS 安装包发到这个邮箱。"
          }
        </p>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="halo-panel" style="width:100%;margin:0 0 28px;border-collapse:separate;background-color:${LIGHT.panelBg};border:1px solid ${LIGHT.panelBorder};border-radius:14px;">
          <tr>
            <td class="halo-secondary halo-divider" style="padding:15px 20px;font-size:14px;color:${LIGHT.secondary};border-bottom:1px solid ${LIGHT.divider};">
              ${isEn ? "Queue position" : "当前排位"}
            </td>
            <td align="right" class="halo-ink halo-divider" style="padding:15px 20px;font-family:${MONO_STACK};font-size:15px;font-weight:600;color:${LIGHT.ink};border-bottom:1px solid ${LIGHT.divider};">
              ${escapeHtml(queueTag)}
            </td>
          </tr>
          ${perkRow}
          <tr>
            <td class="halo-secondary" style="padding:15px 20px;font-size:14px;color:${LIGHT.secondary};">
              ${isEn ? "Requirement" : "运行环境"}
            </td>
            <td align="right" class="halo-ink" style="padding:15px 20px;font-size:14px;color:${LIGHT.ink};">
              macOS 14+ (Apple Silicon / Intel)
            </td>
          </tr>
        </table>
        <a href="${siteHomeUrl}" target="_blank" class="halo-cta" style="display:inline-block;padding:12px 22px;border-radius:11px;background-color:${LIGHT.ctaBg};color:${LIGHT.ctaText};font-size:14px;font-weight:600;text-decoration:none;">
          ${isEn ? "Return to Halo" : "返回 Halo 页面"}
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
        `Halo Early-Access Waitlist (${queueTag})`,
        "",
        "You're on the private beta list for Halo on macOS.",
        "We send early-access invites in small waves and will send your macOS build directly to this email.",
        "",
        `Visit Halo: ${siteHomeUrl}`,
        `Leave waitlist: ${input.unsubscribeUrl}`,
      ].join("\n")
    : [
        `Halo 首批内测候补确认（${queueTag}）`,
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
      <td class="halo-body-cell halo-surface" style="padding:32px 40px 32px;background-color:${LIGHT.surfaceBg};">
        <p class="halo-eyebrow" style="margin:0 0 8px;font-family:${MONO_STACK};font-size:12px;line-height:18px;font-weight:600;letter-spacing:0.06em;color:${LIGHT.eyebrow};">
          NEW WAITLIST USER ${escapeHtml(queueTag)}
        </p>
        <h1 class="halo-h1 halo-ink" style="margin:0 0 20px;font-size:21px;line-height:28px;font-weight:600;color:${LIGHT.ink};">
          ${escapeHtml(input.email)}
        </h1>
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" class="halo-panel" style="width:100%;border-collapse:separate;background-color:${LIGHT.panelBg};border:1px solid ${LIGHT.panelBorder};border-radius:14px;font-size:14px;">
          <tr>
            <td class="halo-secondary halo-divider" style="padding:13px 18px;color:${LIGHT.secondary};border-bottom:1px solid ${LIGHT.divider};">当前总人数</td>
            <td align="right" class="halo-ink halo-divider" style="padding:13px 18px;color:${LIGHT.ink};font-family:${MONO_STACK};font-weight:600;border-bottom:1px solid ${LIGHT.divider};">${input.totalCount}</td>
          </tr>
          <tr>
            <td class="halo-secondary halo-divider" style="padding:13px 18px;color:${LIGHT.secondary};border-bottom:1px solid ${LIGHT.divider};">语言偏好</td>
            <td align="right" class="halo-ink halo-divider" style="padding:13px 18px;color:${LIGHT.ink};border-bottom:1px solid ${LIGHT.divider};">${input.locale}</td>
          </tr>
          <tr>
            <td class="halo-secondary halo-divider" style="padding:13px 18px;color:${LIGHT.secondary};border-bottom:1px solid ${LIGHT.divider};">场景 / 模型</td>
            <td align="right" class="halo-ink halo-divider" style="padding:13px 18px;color:${LIGHT.ink};border-bottom:1px solid ${LIGHT.divider};">${escapeHtml(input.workflow)} / ${escapeHtml(input.preferredProvider)}</td>
          </tr>
          <tr>
            <td class="halo-secondary" style="padding:13px 18px;color:${LIGHT.secondary};">验证时间</td>
            <td align="right" class="halo-ink" style="padding:13px 18px;color:${LIGHT.ink};">${escapeHtml(timeText)}</td>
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
