#!/usr/bin/env bash
set -euo pipefail

# Build a standard macOS drag-to-Applications .dmg installer from Halo.app.
# Usage: ./scripts/build-dmg.sh <path-to-Halo.app> <output.dmg> [volume-name]

if [[ $# -lt 2 ]]; then
  echo "Usage: $0 <Halo.app> <output.dmg> [volume-name]" >&2
  exit 1
fi

APP_PATH="$1"
OUT_DMG="$2"
VOL_NAME="${3:-Halo}"

if [[ ! -d "$APP_PATH" ]]; then
  echo "App bundle not found: $APP_PATH" >&2
  exit 1
fi

STAGE_DIR="$(mktemp -d "${TMPDIR:-/tmp}/halo-dmg-stage.XXXXXX")"
trap 'rm -rf "$STAGE_DIR"' EXIT

# Preserve symlinks, permissions, and code signatures when copying Halo.app
ditto "$APP_PATH" "$STAGE_DIR/Halo.app"
ln -s /Applications "$STAGE_DIR/Applications"

rm -f "$OUT_DMG"
mkdir -p "$(dirname "$OUT_DMG")"

hdiutil create \
  -volname "$VOL_NAME" \
  -srcfolder "$STAGE_DIR" \
  -ov \
  -format UDZO \
  -imagekey zlib-level=9 \
  "$OUT_DMG" >/dev/null

if [[ ! -f "$OUT_DMG" ]]; then
  echo "Failed to create DMG at $OUT_DMG" >&2
  exit 1
fi

echo "$OUT_DMG"
