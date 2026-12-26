#!/usr/bin/env node
/**
 * Halo Skill Admin Console CLI (Project-level Skill Backend).
 * Replaces any web admin UI by talking directly to authenticated `/api/admin/beta`
 * and Cloudflare D1 (remote) via wrangler.
 *
 * Security: reads bearer secret from HALO_ADMIN_SECRET or ~/.halo-release-keys/webhook.secret
 * and NEVER prints or logs secrets.
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");
const WEB_DIR = path.join(REPO_ROOT, "web");
const BASE_URL = (process.env.HALO_API_BASE_URL || "https://halo.evanlong.me").replace(/\/+$/, "");
const D1_DB_NAME = process.env.HALO_D1_DB_NAME || "halo-evanlong-me";

function loadAdminSecret() {
  if (process.env.HALO_ADMIN_SECRET && process.env.HALO_ADMIN_SECRET.trim()) {
    return process.env.HALO_ADMIN_SECRET.trim();
  }
  const secretFile =
    process.env.HALO_ADMIN_SECRET_FILE ||
    path.join(os.homedir(), ".halo-release-keys", "webhook.secret");
  if (!fs.existsSync(secretFile)) {
    throw new Error(
      `Admin secret not found. Set HALO_ADMIN_SECRET or ensure ${secretFile} exists.`,
    );
  }
  const secret = fs.readFileSync(secretFile, "utf8").trim();
  if (!secret) {
    throw new Error(`Admin secret file is empty: ${secretFile}`);
  }
  return secret;
}

function parseFlags(args) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a.startsWith("--")) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = "true";
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function parseIntFlag(raw, fallback, min, max) {
  const n = Number.parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function formatTs(unixTs) {
  if (!unixTs) return "-";
  const n = Number(unixTs);
  if (!Number.isFinite(n) || n <= 0) return "-";
  // Waitlist/beta tables store unix seconds; halo_feedback stores unix milliseconds.
  const ms = n > 1e12 ? n : n * 1000;
  const d = new Date(ms);
  return d.toISOString().replace("T", " ").slice(0, 19) + "Z";
}

async function callAdminApi(payload) {
  const secret = loadAdminSecret();
  const res = await fetch(`${BASE_URL}/api/admin/beta`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  if (!res.ok || !json.ok) {
    throw new Error(`Admin API error (HTTP ${res.status}): ${JSON.stringify(json)}`);
  }
  return json;
}

function queryD1Remote(sql) {
  const out = execFileSync(
    "pnpm",
    ["wrangler", "d1", "execute", D1_DB_NAME, "--remote", "--json", "--command", sql],
    {
      cwd: WEB_DIR,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const parsed = JSON.parse(out);
  if (!Array.isArray(parsed) || !parsed[0]?.results) {
    return [];
  }
  return parsed[0].results;
}

function printUsage() {
  console.log(`Halo Skill Admin Console (Project-level Skill Backend)

Usage:
  node .agents/skills/halo-admin/scripts/halo-admin.mjs <command> [args]

Commands:
  status                              Check live beta cap, latest DMG installer, and routes
  stats                               Executive dashboard summary from remote D1
  inspect <email>                     Inspect member rank, beta eligibility, and bound Mac
  unbind <email>                      Reset 1:1 hardware device binding (换机解绑)
  whitelist <email>                   Force-enable beta eligibility (beta_override = 1)
  revoke <email>                      Revoke beta eligibility immediately (beta_override = -1)
  reset-override <email>              Reset override back to default top-N queue rule (0)
  waitlist [--limit 30] [--offset 0]  List waitlist queue in order with device binding state
  bindings [--limit 30]               List currently bound Mac devices
  downloads [--limit 30]              List recent beta installer downloads
  feedback [--limit 20]               List recent desktop feedback tickets
  notify-beta [--dry-run|--send] [--test-email <email>] [--email <email>] [--force] [--notes "<text>"]
                                      Preview or send beta launch invite emails (deduplicated in D1)
  notify-open-source [--dry-run|--send] [--test-email <email>] [--email <email>]
                                      Preview or send open-source release & voided voucher notice`);
}

async function main() {
  const [, , cmd, ...rest] = process.argv;
  if (!cmd || cmd === "-h" || cmd === "--help") {
    printUsage();
    return;
  }

  const { positional, flags } = parseFlags(rest);

  switch (cmd) {
    case "status": {
      const res = await fetch(`${BASE_URL}/api/beta/status`);
      const data = await res.json();
      console.log(JSON.stringify(data, null, 2));
      return;
    }

    case "inspect": {
      const email = positional[0];
      if (!email) throw new Error("Missing <email>");
      const data = await callAdminApi({ action: "inspect", email });
      console.log(JSON.stringify(data, null, 2));
      return;
    }

    case "unbind": {
      const email = positional[0];
      if (!email) throw new Error("Missing <email>");
      const data = await callAdminApi({ action: "unbind", email });
      console.log(JSON.stringify(data, null, 2));
      return;
    }

    case "whitelist": {
      const email = positional[0];
      if (!email) throw new Error("Missing <email>");
      const data = await callAdminApi({ action: "set_override", email, override: 1 });
      console.log(JSON.stringify(data, null, 2));
      return;
    }

    case "revoke": {
      const email = positional[0];
      if (!email) throw new Error("Missing <email>");
      const data = await callAdminApi({ action: "set_override", email, override: -1 });
      console.log(JSON.stringify(data, null, 2));
      return;
    }

    case "reset-override": {
      const email = positional[0];
      if (!email) throw new Error("Missing <email>");
      const data = await callAdminApi({ action: "set_override", email, override: 0 });
      console.log(JSON.stringify(data, null, 2));
      return;
    }

    case "stats": {
      const rows = queryD1Remote(`
        SELECT
          (SELECT COUNT(*) FROM waitlist_signups WHERE active = 1) AS active_waitlist,
          (SELECT COUNT(*) FROM waitlist_signups WHERE active = 1 AND beta_override = 1) AS whitelisted_count,
          (SELECT COUNT(*) FROM waitlist_signups WHERE beta_override = -1) AS revoked_count,
          (SELECT COUNT(*) FROM device_bindings WHERE revoked = 0) AS bound_devices,
          (SELECT COUNT(*) FROM beta_download_logs) AS total_downloads,
          (SELECT COUNT(DISTINCT member_id) FROM beta_download_logs) AS unique_downloaders,
          (SELECT COUNT(*) FROM halo_feedback WHERE status = 'open') AS open_feedback
      `);
      console.log(JSON.stringify({ ok: true, stats: rows[0] ?? {} }, null, 2));
      return;
    }

    case "waitlist": {
      const limit = parseIntFlag(flags.limit, 30, 1, 200);
      const offset = parseIntFlag(flags.offset, 0, 0, 100000);
      const rows = queryD1Remote(`
        SELECT
          ROW_NUMBER() OVER (ORDER BY w.id ASC) AS position,
          w.id,
          w.email,
          w.locale,
          w.workflow,
          w.preferred_provider,
          w.beta_override,
          w.created_at,
          d.device_name,
          d.app_version,
          d.bound_at,
          d.last_seen_at
        FROM waitlist_signups w
        LEFT JOIN device_bindings d ON d.member_id = w.id
        WHERE w.active = 1
        ORDER BY w.id ASC
        LIMIT ${limit} OFFSET ${offset}
      `);
      console.log(
        JSON.stringify(
          {
            ok: true,
            count: rows.length,
            offset,
            members: rows.map((r) => ({
              ...r,
              createdAtIso: formatTs(r.created_at),
              boundAtIso: formatTs(r.bound_at),
              lastSeenAtIso: formatTs(r.last_seen_at),
            })),
          },
          null,
          2,
        ),
      );
      return;
    }

    case "bindings": {
      const limit = parseIntFlag(flags.limit, 30, 1, 200);
      const rows = queryD1Remote(`
        SELECT
          d.member_id,
          w.email,
          d.device_name,
          d.os_version,
          d.arch,
          d.app_version,
          d.revoked,
          d.bound_at,
          d.last_seen_at
        FROM device_bindings d
        JOIN waitlist_signups w ON w.id = d.member_id
        ORDER BY d.last_seen_at DESC
        LIMIT ${limit}
      `);
      console.log(
        JSON.stringify(
          {
            ok: true,
            count: rows.length,
            bindings: rows.map((r) => ({
              ...r,
              boundAtIso: formatTs(r.bound_at),
              lastSeenAtIso: formatTs(r.last_seen_at),
            })),
          },
          null,
          2,
        ),
      );
      return;
    }

    case "downloads": {
      const limit = parseIntFlag(flags.limit, 30, 1, 200);
      const rows = queryD1Remote(`
        SELECT
          l.id,
          l.member_id,
          w.email,
          l.version,
          l.artifact_key,
          l.route,
          l.country,
          l.created_at
        FROM beta_download_logs l
        LEFT JOIN waitlist_signups w ON w.id = l.member_id
        ORDER BY l.created_at DESC
        LIMIT ${limit}
      `);
      console.log(
        JSON.stringify(
          {
            ok: true,
            count: rows.length,
            downloads: rows.map((r) => ({
              ...r,
              createdAtIso: formatTs(r.created_at),
            })),
          },
          null,
          2,
        ),
      );
      return;
    }

    case "feedback": {
      const limit = parseIntFlag(flags.limit, 20, 1, 100);
      const rows = queryD1Remote(`
        SELECT
          ticket_id,
          category,
          title,
          contact,
          app_version,
          os_version,
          status,
          created_at
        FROM halo_feedback
        ORDER BY created_at DESC
        LIMIT ${limit}
      `);
      console.log(
        JSON.stringify(
          {
            ok: true,
            count: rows.length,
            tickets: rows.map((r) => ({
              ...r,
              createdAtIso: formatTs(r.created_at),
            })),
          },
          null,
          2,
        ),
      );
      return;
    }

    case "notify-open-source": {
      const isSend = flags.send === "true";
      const payload = {
        action: "notify_open_source",
        dryRun: !isSend,
        ...(flags["test-email"] ? { testEmail: flags["test-email"] } : {}),
        ...(flags.email ? { email: flags.email } : {}),
        ...(flags.locale ? { locale: flags.locale } : {}),
      };
      const data = await callAdminApi(payload);
      console.log(JSON.stringify(data, null, 2));
      return;
    }

    case "notify-beta": {
      const isSend = flags.send === "true";
      const isForce = flags.force === "true";
      const payload = {
        action: "notify_beta_launch",
        dryRun: !isSend,
        ...(isForce ? { force: true } : {}),
        ...(flags["test-email"] ? { testEmail: flags["test-email"] } : {}),
        ...(flags.email ? { email: flags.email } : {}),
        ...(flags.version ? { version: flags.version } : {}),
        ...(flags.notes ? { notes: flags.notes } : {}),
        ...(flags.locale ? { locale: flags.locale } : {}),
        ...(flags.limit ? { limit: parseIntFlag(flags.limit, 100, 1, 200) } : {}),
      };
      const data = await callAdminApi(payload);
      console.log(JSON.stringify(data, null, 2));
      return;
    }

    default:
      throw new Error(`Unknown command: ${cmd}. Run with --help to see available commands.`);
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
