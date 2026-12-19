#!/usr/bin/env bash
set -euo pipefail

# Halo Dual-Track OTA Release Script -> https://halo.evanlong.me/updates/ (Cloudflare R2: halo-updates)
#
# Modes:
#   --hot   (default) Publish a signed `.nshpkg` hot-code package ONLY.
#           Clients download & restart in seconds WITHOUT touching /Applications/Halo.app,
#           preserving 100% of macOS Accessibility / Screen Recording / Mic / Automation permissions!
#   --full  Build & stably sign the full macOS app shell (`.tar.gz`) + update manifest.
#           Bumps patch `version` (when --bump-build / --bump-patch is passed) so `checkForUpdate()`
#           delivers the new native Rust binary + JS bundle via in-app OTA update.
#
# Usage:
#   ./scripts/release.sh [--hot|--full] [--bump-build] [--bump-patch] [--notes "本次更新内容"] [--dry-run]

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
KEYS_DIR="${HALO_RELEASE_KEYS_DIR:-$HOME/.halo-release-keys}"
BUCKET_NAME="${HALO_UPDATES_BUCKET:-halo-updates}"
BASE_URL="${HALO_UPDATES_BASE_URL:-https://halo.evanlong.me/updates}"
WEBHOOK_URL="${HALO_UPDATE_WEBHOOK_URL:-https://halo.evanlong.me/api/updates/webhook}"
WEBHOOK_SECRET_FILE="${HALO_UPDATE_WEBHOOK_SECRET_FILE:-$KEYS_DIR/webhook.secret}"
CERT_NAME="Halo Local Code Signing"
APP_ID="me.evanlong.halo"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"

MODE="hot"
BUMP_BUILD=0
BUMP_PATCH=0
NOTES_TEXT=""
DRY_RUN=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --hot) MODE="hot"; shift ;;
    --full) MODE="full"; shift ;;
    --bump-build) BUMP_BUILD=1; shift ;;
    --bump-patch) BUMP_PATCH=1; BUMP_BUILD=1; shift ;;
    --notes) NOTES_TEXT="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help)
      sed -n '3,18p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

# Full native shell updates are matched by semver `version` in `checkForUpdate()`,
# so `--full --bump-build` must also bump the patch version.
if [[ "$MODE" == "full" && "$BUMP_BUILD" -eq 1 ]]; then
  BUMP_PATCH=1
fi

for req in root.secret release.secret release.cert manifest.secret; do
  if [[ ! -f "$KEYS_DIR/$req" ]]; then
    echo "Missing signing key: $KEYS_DIR/$req" >&2
    exit 1
  fi
done

cd "$ROOT_DIR"

if [[ "$BUMP_BUILD" -eq 1 || "$BUMP_PATCH" -eq 1 ]]; then
  BUMP_BUILD="$BUMP_BUILD" BUMP_PATCH="$BUMP_PATCH" node -e '
    const fs = require("fs");
    const p = "nsh.json";
    const cfg = JSON.parse(fs.readFileSync(p, "utf8"));
    if (process.env.BUMP_PATCH === "1") {
      const parts = String(cfg.version || "0.1.0").split(".").map((n) => Number(n) || 0);
      while (parts.length < 3) parts.push(0);
      parts[2] += 1;
      cfg.version = parts.join(".");
      console.log("Bumped nsh.json version ->", cfg.version);
    }
    if (process.env.BUMP_BUILD === "1") {
      cfg.build = Number(cfg.build || 1) + 1;
      console.log("Bumped nsh.json build ->", cfg.build);
    }
    fs.writeFileSync(p, JSON.stringify(cfg, null, 2) + "\n");
  '
fi

VERSION=$(node -e 'console.log(JSON.parse(require("fs").readFileSync("nsh.json","utf8")).version)')
BUILD=$(node -e 'console.log(JSON.parse(require("fs").readFileSync("nsh.json","utf8")).build)')

RELEASE_DIR="$ROOT_DIR/.nsh/release"
rm -rf "$RELEASE_DIR"
mkdir -p "$RELEASE_DIR"

PKG_ARGS=()
ARCHIVE_ARGS=()
if [[ "$MODE" == "hot" ]]; then
  PKG_PATH="$RELEASE_DIR/${APP_ID}-${BUILD}.nshpkg"
  echo "==> [1/5] Building signed hot-update package (.nshpkg) v${VERSION} (build ${BUILD})..."
  nsh publish \
    --key "$KEYS_DIR/release.secret" \
    --cert "$KEYS_DIR/release.cert" \
    --app-version "$VERSION" \
    --build "$BUILD" \
    -o "$PKG_PATH"
  PKG_ARGS=(--package "$PKG_PATH")
  echo "==> [2/5] Hot-update mode: skipping full shell archive (macOS TCC permissions untouched)."
else
  echo "==> [1/5] Full-release mode: skipping standalone .nshpkg so all clients upgrade the native shell to v${VERSION}."
  echo "==> [2/5] Packaging, hardening & signing full macOS shell (.app -> .tar.gz + .dmg) v${VERSION} (build ${BUILD})..."
  nsh package --target macos --arch arm64

  APP_BUNDLE="$ROOT_DIR/.nsh/out/Halo.app"
  MAIN_BIN="$APP_BUNDLE/Contents/MacOS/Halo"
  if [[ -f "$MAIN_BIN" ]]; then
    echo "    Stripping local & debug symbols from Halo Mach-O binary..."
    strip -x "$MAIN_BIN" 2>/dev/null || true
  fi

  DEV_ID_SIGN="${HALO_CODESIGN_IDENTITY:-}"
  if [[ -z "$DEV_ID_SIGN" ]]; then
    DEV_ID_SIGN=$(security find-identity -v -p codesigning "$KEYCHAIN" 2>/dev/null \
      | grep "Developer ID Application:" \
      | head -n 1 \
      | awk '{print $2}' || true)
  fi

  NOTARIZED_FLAG="false"
  ENTITLEMENTS_FILE="$ROOT_DIR/.nsh/out/Halo.entitlements"
  if [[ -n "$DEV_ID_SIGN" ]]; then
    echo "    Signing with Apple Developer ID ($DEV_ID_SIGN) + Hardened Runtime..."
    CODESIGN_ARGS=(--force --deep --options runtime --timestamp --sign "$DEV_ID_SIGN")
    if [[ -f "$ENTITLEMENTS_FILE" ]]; then
      CODESIGN_ARGS+=(--entitlements "$ENTITLEMENTS_FILE")
    else
      CODESIGN_ARGS+=(--preserve-metadata=entitlements)
    fi
    codesign "${CODESIGN_ARGS[@]}" "$APP_BUNDLE"
    codesign --verify --deep --strict "$APP_BUNDLE"
  else
    CERT_SHA1=$(security find-identity -p codesigning "$KEYCHAIN" 2>/dev/null \
      | grep "\"$CERT_NAME\"" \
      | head -n 1 \
      | awk '{print $2}' \
      | tr 'A-F' 'a-f' || true)
    if [[ -n "$CERT_SHA1" ]]; then
      echo "    Signing with local persistent identity ($CERT_NAME) + Hardened Runtime..."
      CODESIGN_ARGS=(
        --force --deep --options runtime --sign "$CERT_SHA1"
        -r="designated => identifier \"$APP_ID\" and certificate leaf = H\"$CERT_SHA1\""
      )
      if [[ -f "$ENTITLEMENTS_FILE" ]]; then
        CODESIGN_ARGS+=(--entitlements "$ENTITLEMENTS_FILE")
      else
        CODESIGN_ARGS+=(--preserve-metadata=entitlements)
      fi
      codesign "${CODESIGN_ARGS[@]}" "$APP_BUNDLE"
      codesign --verify --deep --strict "$APP_BUNDLE"
    else
      echo "    Ad-hoc signing with Hardened Runtime..."
      CODESIGN_ARGS=(--force --deep --options runtime --sign -)
      if [[ -f "$ENTITLEMENTS_FILE" ]]; then
        CODESIGN_ARGS+=(--entitlements "$ENTITLEMENTS_FILE")
      fi
      codesign "${CODESIGN_ARGS[@]}" "$APP_BUNDLE"
      codesign --verify --deep --strict "$APP_BUNDLE"
    fi
  fi

  ARCHIVE_PATH="$RELEASE_DIR/Halo-${VERSION}-macos-aarch64.tar.gz"
  COPYFILE_DISABLE=1 tar -czf "$ARCHIVE_PATH" -C "$ROOT_DIR/.nsh/out" Halo.app
  ARCHIVE_ARGS+=("$ARCHIVE_PATH")

  DMG_FILENAME="Halo-${VERSION}-macos-arm64.dmg"
  DMG_PATH="$RELEASE_DIR/$DMG_FILENAME"
  echo "    Building standard macOS installer DMG ($DMG_FILENAME)..."
  bash "$SCRIPT_DIR/build-dmg.sh" "$APP_BUNDLE" "$DMG_PATH" "Halo ${VERSION}" >/dev/null
  if [[ -n "$DEV_ID_SIGN" ]]; then
    codesign --force --timestamp --sign "$DEV_ID_SIGN" "$DMG_PATH"
    if [[ -n "${HALO_NOTARY_PROFILE:-}" ]]; then
      echo "    Submitting DMG for Apple Notarization (profile=${HALO_NOTARY_PROFILE})..."
      xcrun notarytool submit "$DMG_PATH" --keychain-profile "$HALO_NOTARY_PROFILE" --wait
      xcrun stapler staple "$DMG_PATH"
      NOTARIZED_FLAG="true"
    fi
  fi

  DMG_SHA256=$(shasum -a 256 "$DMG_PATH" | awk '{print $1}')
  DMG_SIZE=$(stat -f%z "$DMG_PATH")
  BETA_MANIFEST_PATH="$RELEASE_DIR/beta-installer.json"
  HALO_BM_VERSION="$VERSION" \
  HALO_BM_BUILD="$BUILD" \
  HALO_BM_FILENAME="$DMG_FILENAME" \
  HALO_BM_SIZE="$DMG_SIZE" \
  HALO_BM_SHA256="$DMG_SHA256" \
  HALO_BM_NOTARIZED="$NOTARIZED_FLAG" \
  HALO_BM_NOTES="$NOTES_TEXT" \
  node -e '
    const fs = require("fs");
    const manifest = {
      version: process.env.HALO_BM_VERSION,
      build: Number(process.env.HALO_BM_BUILD || 0),
      publishedAt: new Date().toISOString(),
      artifactKey: `beta/${process.env.HALO_BM_FILENAME}`,
      filename: process.env.HALO_BM_FILENAME,
      format: "dmg",
      sizeBytes: Number(process.env.HALO_BM_SIZE || 0),
      sha256: process.env.HALO_BM_SHA256,
      minMacos: "14.0",
      arch: "arm64",
      notarized: process.env.HALO_BM_NOTARIZED === "true",
      notes: process.env.HALO_BM_NOTES || `Halo v${process.env.HALO_BM_VERSION} 内测版`
    };
    fs.writeFileSync(process.argv[1], JSON.stringify(manifest, null, 2) + "\n");
  ' "$BETA_MANIFEST_PATH"
fi

NOTES_FILE="$RELEASE_DIR/release-notes.md"
if [[ -n "$NOTES_TEXT" ]]; then
  printf "%s\n" "$NOTES_TEXT" > "$NOTES_FILE"
else
  printf "Halo v%s (build %s) 更新：功能与体验优化。\n" "$VERSION" "$BUILD" > "$NOTES_FILE"
fi

echo "==> [3/5] Generating signed update manifest (latest.json + latest.json.sig)..."
MANIFEST_ARGS=(
  --entry "$ROOT_DIR"
  --key "$KEYS_DIR/manifest.secret"
  --notes "$NOTES_FILE"
  --base-url "$BASE_URL"
  -o "$RELEASE_DIR"
)
if [[ ${#PKG_ARGS[@]} -gt 0 ]]; then
  MANIFEST_ARGS+=("${PKG_ARGS[@]}")
fi
if [[ ${#ARCHIVE_ARGS[@]} -gt 0 ]]; then
  MANIFEST_ARGS+=("${ARCHIVE_ARGS[@]}")
fi
nsh update-manifest "${MANIFEST_ARGS[@]}"
rm -f "$NOTES_FILE"

if [[ "$DRY_RUN" -eq 1 ]]; then
  echo "==> Dry run complete. Artifacts in $RELEASE_DIR:"
  ls -lh "$RELEASE_DIR"
  exit 0
fi

echo "==> [4/5] Uploading release artifacts to Cloudflare R2 bucket '${BUCKET_NAME}'..."
upload_file() {
  local filepath="$1"
  local key="$2"
  local content_type="$3"
  echo "    PUT ${BUCKET_NAME}/${key}"
  (cd "$ROOT_DIR/web" && pnpm wrangler r2 object put "${BUCKET_NAME}/${key}" \
    --file "$filepath" \
    --content-type "$content_type" \
    --remote >/dev/null)
}

# Upload immutable payload artifacts first, then manifests last (atomic flip)
for f in "$RELEASE_DIR"/*; do
  base="$(basename "$f")"
  case "$base" in
    latest.json|latest.json.sig|beta-installer.json) continue ;;
    *.nshpkg) upload_file "$f" "$base" "application/octet-stream" ;;
    *.tar.gz) upload_file "$f" "$base" "application/gzip" ;;
    *.dmg)
      upload_file "$f" "beta/$base" "application/x-apple-diskimage"
      if [[ -n "${HALO_CN_MIRROR_SYNC_CMD:-}" ]]; then
        echo "    Syncing beta/$base to China mirror..."
        HALO_DMG_PATH="$f" HALO_DMG_KEY="beta/$base" bash -c "$HALO_CN_MIRROR_SYNC_CMD"
      fi
      ;;
    *.md) upload_file "$f" "$base" "text/markdown; charset=utf-8" ;;
    *) upload_file "$f" "$base" "application/octet-stream" ;;
  esac
done

if [[ -f "$RELEASE_DIR/beta-installer.json" ]]; then
  upload_file "$RELEASE_DIR/beta-installer.json" "beta-installer.json" "application/json; charset=utf-8"
fi
upload_file "$RELEASE_DIR/latest.json.sig" "latest.json.sig" "text/plain; charset=utf-8"
upload_file "$RELEASE_DIR/latest.json" "latest.json" "application/json; charset=utf-8"

echo "==> [5/5] Triggering real-time release push webhook -> ${WEBHOOK_URL}..."
WEBHOOK_SECRET="${HALO_UPDATE_WEBHOOK_SECRET:-}"
if [[ -z "$WEBHOOK_SECRET" && -f "$WEBHOOK_SECRET_FILE" ]]; then
  WEBHOOK_SECRET="$(tr -d '\r\n' < "$WEBHOOK_SECRET_FILE")"
fi
if [[ -n "$WEBHOOK_SECRET" ]]; then
  HALO_WH_URL="$WEBHOOK_URL" \
  HALO_WH_SECRET="$WEBHOOK_SECRET" \
  HALO_WH_MODE="$MODE" \
  HALO_WH_VERSION="$VERSION" \
  HALO_WH_BUILD="$BUILD" \
  HALO_WH_NOTES="$NOTES_TEXT" \
  node --input-type=module -e '
    import crypto from "node:crypto";
    const body = JSON.stringify({
      source: "release_script",
      mode: process.env.HALO_WH_MODE,
      version: process.env.HALO_WH_VERSION,
      build: Number(process.env.HALO_WH_BUILD || 0),
      notes: process.env.HALO_WH_NOTES || undefined,
    });
    const sig = crypto
      .createHmac("sha256", process.env.HALO_WH_SECRET || "")
      .update(body)
      .digest("hex");
    try {
      const res = await fetch(process.env.HALO_WH_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Halo-Signature-256": `sha256=${sig}`,
        },
        body,
      });
      const text = await res.text();
      if (!res.ok) {
        console.warn(`⚠️  Webhook push returned HTTP ${res.status}: ${text}`);
      } else {
        const data = JSON.parse(text);
        console.log(
          `    PUSH ok (${data.event?.releaseKey ?? "unknown"}) -> delivered ${data.delivered ?? 0}/${data.connectedClients ?? 0} live clients`,
        );
      }
    } catch (err) {
      console.warn(`⚠️  Webhook push failed (R2 release is still live): ${err?.message || err}`);
    }
  '
else
  echo "    ⚠️  Skipped webhook push (no HALO_UPDATE_WEBHOOK_SECRET or $WEBHOOK_SECRET_FILE)"
fi

echo ""
echo "✅ Released Halo v${VERSION} (build ${BUILD}, mode=${MODE}) to ${BASE_URL}/latest.json"
