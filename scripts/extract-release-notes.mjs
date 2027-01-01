#!/usr/bin/env node
/**
 * Extract structured GitHub Release notes (and optional concise OTA notes)
 * from CHANGELOG.md, with a Conventional-Commits git-log fallback so a
 * release can never publish an empty "Full Changelog" stub.
 *
 * Usage:
 *   node scripts/extract-release-notes.mjs \
 *     --version 0.1.72 \
 *     --tag v0.1.72 \
 *     --dmg Halo-0.1.72-macos-arm64.dmg \
 *     --out /tmp/github-release-notes.md \
 *     [--ota-out /tmp/release-notes.md] \
 *     [--changelog CHANGELOG.md] \
 *     [--repo evanlong-me/halo]
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function parseArgs(argv) {
  const args = {};
  for (let i = 2; i < argv.length; i += 1) {
    const key = argv[i];
    if (!key.startsWith("--")) continue;
    const val = argv[i + 1];
    if (val === undefined || val.startsWith("--")) {
      args[key.slice(2)] = "true";
    } else {
      args[key.slice(2)] = val;
      i += 1;
    }
  }
  return args;
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractFromChangelog(changelogPath, version) {
  if (!fs.existsSync(changelogPath)) return "";
  const content = fs.readFileSync(changelogPath, "utf8");
  const lines = content.split(/\r?\n/);
  const bare = version.replace(/^v/, "");
  const headerRe = new RegExp(`^##\\s+\\[?v?${escapeRegExp(bare)}\\]?(?:\\s|$|-)`, "i");

  let collecting = false;
  const collected = [];
  for (const line of lines) {
    if (headerRe.test(line)) {
      collecting = true;
      continue;
    }
    if (collecting && /^##\s+/.test(line)) {
      break;
    }
    if (collecting) {
      collected.push(line);
    }
  }
  return collected.join("\n").trim();
}

function gitSafe(args) {
  try {
    return execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "";
  }
}

function findPreviousTag(tag) {
  if (!tag) return "";
  const prev = gitSafe(["describe", "--tags", "--abbrev=0", `${tag}^`]);
  if (prev && prev !== tag) return prev;
  return "";
}

function synthesizeFromGitLog(tag, prevTag) {
  const range = prevTag ? `${prevTag}..${tag}` : tag;
  const logOut = gitSafe(["log", "--no-merges", "--pretty=format:%s", range]);
  if (!logOut) return "";

  const subjects = logOut
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
    .filter((s) => !/^chore\(release\):/i.test(s))
    .filter((s) => !/^[a-z]+\(web\):/i.test(s));

  if (subjects.length === 0) return "";

  const groups = {
    feat: [],
    fix: [],
    perfRefactor: [],
    other: [],
  };

  for (const subj of subjects) {
    if (/^feat(?:\([^)]+\))?!?:/i.test(subj)) groups.feat.push(subj);
    else if (/^fix(?:\([^)]+\))?!?:/i.test(subj)) groups.fix.push(subj);
    else if (/^(?:perf|refactor)(?:\([^)]+\))?!?:/i.test(subj)) groups.perfRefactor.push(subj);
    else groups.other.push(subj);
  }

  const sections = [];
  if (groups.feat.length > 0) {
    sections.push(`### 新增功能 / Added\n${groups.feat.map((s) => `- ${s}`).join("\n")}`);
  }
  if (groups.fix.length > 0) {
    sections.push(`### 问题修复 / Fixed\n${groups.fix.map((s) => `- ${s}`).join("\n")}`);
  }
  if (groups.perfRefactor.length > 0) {
    sections.push(
      `### 优化与重构 / Improved\n${groups.perfRefactor.map((s) => `- ${s}`).join("\n")}`,
    );
  }
  if (groups.other.length > 0) {
    sections.push(`### 其他变更 / Other\n${groups.other.map((s) => `- ${s}`).join("\n")}`);
  }

  return sections.join("\n\n");
}

function buildOtaSummary(bodyMarkdown) {
  const bullets = bodyMarkdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("- "));
  if (bullets.length > 0) {
    return bullets.slice(0, 6).join("\n");
  }
  return bodyMarkdown.split(/\r?\n/).slice(0, 6).join("\n").trim();
}

function main() {
  const args = parseArgs(process.argv);
  const version = (args.version || "").replace(/^v/, "").trim();
  const tag = (args.tag || (version ? `v${version}` : "HEAD")).trim();
  const dmgName = (args.dmg || (version ? `Halo-${version}-macos-arm64.dmg` : "")).trim();
  const outPath = args.out ? path.resolve(args.out) : "";
  const otaOutPath = args["ota-out"] ? path.resolve(args["ota-out"]) : "";
  const changelogPath = path.resolve(args.changelog || "CHANGELOG.md");
  const repo = (args.repo || "evanlong-me/halo").trim();

  if (!version || !outPath) {
    console.error("Usage: extract-release-notes.mjs --version <ver> --out <file> [--tag <tag>] [--dmg <name>] [--ota-out <file>]");
    process.exit(1);
  }

  const prevTag = findPreviousTag(tag);
  let body = extractFromChangelog(changelogPath, version);
  const source = body ? "changelog" : "git-log";

  if (!body) {
    body = synthesizeFromGitLog(tag, prevTag);
  }
  if (!body) {
    body = `- Maintenance release \`${tag}\`.`;
  }

  const parts = [`## 更新内容 / What's Changed\n\n${body}`];

  if (dmgName) {
    parts.push(
      [
        "### macOS 安装说明（Apple Silicon · macOS 14+）",
        "",
        `1. 下载 \`${dmgName}\`，打开后将 \`Halo.app\` 拖入 \`/Applications\`。`,
        "2. 校验完整性（可选）：",
        "   ```sh",
        "   shasum -a 256 -c SHA256SUMS.txt",
        "   ```",
        "3. 如首次启动遇到 Gatekeeper 拦截（开源本地签名，未经 Apple 公证），请执行：",
        "   ```sh",
        "   xattr -cr /Applications/Halo.app",
        "   ```",
      ].join("\n"),
    );
  }

  if (prevTag && /^v\d+\.\d+\.\d+/.test(tag)) {
    parts.push(`**完整对比 / Full Changelog**: https://github.com/${repo}/compare/${prevTag}...${tag}`);
  }

  const finalNotes = `${parts.join("\n\n")}\n`;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, finalNotes, "utf8");

  if (otaOutPath) {
    fs.mkdirSync(path.dirname(otaOutPath), { recursive: true });
    fs.writeFileSync(otaOutPath, `${buildOtaSummary(body)}\n`, "utf8");
  }

  console.log(`Generated release notes for ${tag} (source=${source}, prev=${prevTag || "none"}) -> ${outPath}`);
}

main();
