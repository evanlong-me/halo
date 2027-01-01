#!/usr/bin/env node
/**
 * Automatically generate 100% English GitHub Release notes (and optional concise
 * OTA notes) directly from Git commits between the previous release tag and the
 * target tag/ref.
 *
 * Usage:
 *   node scripts/extract-release-notes.mjs \
 *     --version 0.1.72 \
 *     --tag v0.1.72 \
 *     --dmg Halo-0.1.72-macos-arm64.dmg \
 *     --out /tmp/github-release-notes.md \
 *     [--ota-out /tmp/release-notes.md] \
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

function capitalize(str) {
  if (!str) return "";
  return str[0].toUpperCase() + str.slice(1);
}

function parseConventionalCommit(subject) {
  const m = subject.match(/^([a-z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/i);
  if (!m) {
    return {
      type: "other",
      scope: "",
      breaking: false,
      description: capitalize(subject.trim()),
    };
  }
  const type = m[1].toLowerCase();
  const scope = (m[2] || "").trim();
  const breaking = Boolean(m[3]);
  const description = capitalize(m[4].trim());
  return { type, scope, breaking, description };
}

function collectCommits(tag, prevTag) {
  const logArgs = prevTag
    ? ["log", "--no-merges", "--pretty=format:%h%x09%s", `${prevTag}..${tag}`]
    : ["log", "--no-merges", "-n", "15", "--pretty=format:%h%x09%s", tag];

  const logOut = gitSafe(logArgs);
  if (!logOut) return [];

  const all = logOut
    .split(/\r?\n/)
    .map((line) => {
      const tabIdx = line.indexOf("\t");
      if (tabIdx === -1) return null;
      const sha = line.slice(0, tabIdx).trim();
      const subject = line.slice(tabIdx + 1).trim();
      if (!sha || !subject) return null;
      return { sha, subject };
    })
    .filter(Boolean);

  const nonBump = all.filter(
    (c) => !/^(?:chore|release)(?:\([^)]+\))?:\s*bump version/i.test(c.subject),
  );
  const desktopOnly = nonBump.filter((c) => !/^[a-z]+\(web\)(?:!)?:/i.test(c.subject));

  if (desktopOnly.length > 0) return desktopOnly;
  if (nonBump.length > 0) return nonBump;
  return all;
}

function formatGithubBullet(commit, repo) {
  const { scope, breaking, description } = parseConventionalCommit(commit.subject);
  const breakingPrefix = breaking ? "**Breaking:** " : "";
  const link = `([\`${commit.sha}\`](https://github.com/${repo}/commit/${commit.sha}))`;
  if (scope) {
    return `- **${scope}**: ${breakingPrefix}${description} ${link}`;
  }
  return `- ${breakingPrefix}${description} ${link}`;
}

function formatOtaBullet(commit) {
  const { scope, breaking, description } = parseConventionalCommit(commit.subject);
  const breakingPrefix = breaking ? "Breaking: " : "";
  if (scope) {
    return `- ${scope}: ${breakingPrefix}${description}`;
  }
  return `- ${breakingPrefix}${description}`;
}

function buildChangelogSections(commits, repo) {
  if (commits.length === 0) return "";

  const groups = {
    feat: [],
    fix: [],
    perfRefactor: [],
    other: [],
  };

  for (const commit of commits) {
    const { type } = parseConventionalCommit(commit.subject);
    if (type === "feat") groups.feat.push(commit);
    else if (type === "fix") groups.fix.push(commit);
    else if (type === "perf" || type === "refactor") groups.perfRefactor.push(commit);
    else groups.other.push(commit);
  }

  const sections = [];
  if (groups.feat.length > 0) {
    sections.push(`### Features\n${groups.feat.map((c) => formatGithubBullet(c, repo)).join("\n")}`);
  }
  if (groups.fix.length > 0) {
    sections.push(`### Bug Fixes\n${groups.fix.map((c) => formatGithubBullet(c, repo)).join("\n")}`);
  }
  if (groups.perfRefactor.length > 0) {
    sections.push(
      `### Performance & Refactoring\n${groups.perfRefactor.map((c) => formatGithubBullet(c, repo)).join("\n")}`,
    );
  }
  if (groups.other.length > 0) {
    sections.push(
      `### Maintenance & CI\n${groups.other.map((c) => formatGithubBullet(c, repo)).join("\n")}`,
    );
  }

  return sections.join("\n\n");
}

function main() {
  const args = parseArgs(process.argv);
  const version = (args.version || "").replace(/^v/, "").trim();
  const tag = (args.tag || (version ? `v${version}` : "HEAD")).trim();
  const dmgName = (args.dmg || (version ? `Halo-${version}-macos-arm64.dmg` : "")).trim();
  const outPath = args.out ? path.resolve(args.out) : "";
  const otaOutPath = args["ota-out"] ? path.resolve(args["ota-out"]) : "";
  const repo = (args.repo || "evanlong-me/halo").trim();

  if (!version || !outPath) {
    console.error(
      "Usage: extract-release-notes.mjs --version <ver> --out <file> [--tag <tag>] [--dmg <name>] [--ota-out <file>] [--repo <owner/repo>]",
    );
    process.exit(1);
  }

  const prevTag = findPreviousTag(tag);
  const commits = collectCommits(tag, prevTag);
  const body = buildChangelogSections(commits, repo) || `- Maintenance release \`${tag}\`.`;

  const parts = [`## What's Changed\n\n${body}`];

  if (dmgName) {
    parts.push(
      [
        "### macOS Installation (Apple Silicon · macOS 14+)",
        "",
        `1. Download \`${dmgName}\`, open it, and drag \`Halo.app\` into \`/Applications\`.`,
        "2. Verify checksum (optional):",
        "   ```sh",
        "   shasum -a 256 -c SHA256SUMS.txt",
        "   ```",
        "3. If macOS Gatekeeper blocks the first launch (this open-source build uses local signing and is not Apple-notarized), run:",
        "   ```sh",
        "   xattr -cr /Applications/Halo.app",
        "   ```",
      ].join("\n"),
    );
  }

  if (prevTag && /^v\d+\.\d+\.\d+/.test(tag)) {
    parts.push(`**Full Changelog**: https://github.com/${repo}/compare/${prevTag}...${tag}`);
  }

  const finalNotes = `${parts.join("\n\n")}\n`;
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, finalNotes, "utf8");

  if (otaOutPath) {
    fs.mkdirSync(path.dirname(otaOutPath), { recursive: true });
    const otaText =
      commits.length > 0
        ? commits.slice(0, 6).map(formatOtaBullet).join("\n")
        : `- Maintenance release ${tag}.`;
    fs.writeFileSync(otaOutPath, `${otaText}\n`, "utf8");
  }

  console.log(
    `Generated English release notes for ${tag} (${commits.length} commits, prev=${prevTag || "none"}) -> ${outPath}`,
  );
}

main();
