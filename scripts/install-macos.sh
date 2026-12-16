#!/usr/bin/env bash
set -euo pipefail

# Builds, stably signs, and installs Halo.app to /Applications/Halo.app.
# Uses a persistent local Code Signing certificate ("Halo Local Code Signing")
# in login.keychain-db so macOS TCC ties permissions to the stable certificate
# leaf hash instead of a per-build ad-hoc cdhash — meaning future rebuilds and
# reinstalls preserve Accessibility / Screen Recording / Automation permissions
# automatically without needing to re-toggle them.
#
# Usage:
#   ./scripts/install-macos.sh [--skip-build] [--reset-permissions]

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
APP_ID="me.evanlong.halo"
CERT_NAME="Halo Local Code Signing"
KEYCHAIN="$HOME/Library/Keychains/login.keychain-db"

SKIP_BUILD=0
RESET_PERMS=0

for arg in "$@"; do
  case "$arg" in
    --skip-build) SKIP_BUILD=1 ;;
    --reset-permissions) RESET_PERMS=1 ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

ensure_local_signing_identity() {
  local sha1
  sha1=$(security find-identity -p codesigning "$KEYCHAIN" 2>/dev/null \
    | grep "\"$CERT_NAME\"" \
    | head -n 1 \
    | awk '{print $2}' \
    | tr 'A-F' 'a-f' || true)

  if [[ -n "$sha1" ]]; then
    echo "$sha1"
    return 0
  fi

  local tmpdir
  tmpdir=$(mktemp -d)
  trap 'rm -rf "$tmpdir"' RETURN

  cat > "$tmpdir/cert.cnf" <<EOF
[ req ]
default_bits       = 2048
distinguished_name = req_dn
x509_extensions    = v3_codesign
prompt             = no

[ req_dn ]
CN = $CERT_NAME
O  = Halo Dev

[ v3_codesign ]
basicConstraints = critical, CA:false
keyUsage         = critical, digitalSignature
extendedKeyUsage = critical, codeSigning
EOF

  openssl req -x509 -newkey rsa:2048 -nodes \
    -keyout "$tmpdir/key.pem" \
    -out "$tmpdir/cert.pem" \
    -days 3650 -config "$tmpdir/cert.cnf" 2>/dev/null

  openssl pkcs12 -export -legacy \
    -inkey "$tmpdir/key.pem" \
    -in "$tmpdir/cert.pem" \
    -out "$tmpdir/cert.p12" \
    -passout pass:halolocal 2>/dev/null || \
  openssl pkcs12 -export \
    -inkey "$tmpdir/key.pem" \
    -in "$tmpdir/cert.pem" \
    -out "$tmpdir/cert.p12" \
    -passout pass:halolocal 2>/dev/null

  sha1=$(openssl x509 -in "$tmpdir/cert.pem" -noout -fingerprint -sha1 \
    | cut -d= -f2 | tr -d ':' | tr 'A-F' 'a-f')

  security import "$tmpdir/cert.p12" \
    -k "$KEYCHAIN" \
    -P halolocal \
    -T /usr/bin/codesign \
    -T /usr/bin/security >/dev/null

  echo "$sha1"
}

cd "$ROOT_DIR"

if [[ "$SKIP_BUILD" -eq 0 ]]; then
  nsh package --target macos
fi

CERT_SHA1=$(ensure_local_signing_identity)
echo "Signing Halo.app with stable identity: $CERT_NAME ($CERT_SHA1)"

ENTITLEMENTS_FILE="$ROOT_DIR/.nsh/out/Halo.entitlements"
CODESIGN_ARGS=(
  --force
  --deep
  --sign "$CERT_SHA1"
  -r="designated => identifier \"$APP_ID\" and certificate leaf = H\"$CERT_SHA1\""
)
if [[ -f "$ENTITLEMENTS_FILE" ]]; then
  CODESIGN_ARGS+=(--entitlements "$ENTITLEMENTS_FILE")
else
  CODESIGN_ARGS+=(--preserve-metadata=entitlements)
fi

codesign "${CODESIGN_ARGS[@]}" "$ROOT_DIR/.nsh/out/Halo.app"
codesign --verify --deep --strict "$ROOT_DIR/.nsh/out/Halo.app"

pkill -x Halo 2>/dev/null || true
pkill -x halo-cursor 2>/dev/null || true
pkill -x halo-ptt 2>/dev/null || true
pkill -x halo-audio-out 2>/dev/null || true
pkill -x halo-mic 2>/dev/null || true
pkill -x halo-sfx 2>/dev/null || true
pkill -x halo-capture 2>/dev/null || true
pkill -f halo_qwen_tts.py 2>/dev/null || true
rm -f "$HOME/Library/Application Support/$APP_ID/halo-ptt" \
      "$HOME/Library/Application Support/$APP_ID/halo-audio-out" \
      "$HOME/Library/Application Support/$APP_ID/halo-mic" \
      "$HOME/Library/Application Support/$APP_ID/halo-sfx" \
      "$HOME/Library/Application Support/$APP_ID/halo-capture"
sleep 0.3

if [[ "$RESET_PERMS" -eq 1 ]]; then
  echo "Resetting stale macOS TCC permissions for $APP_ID..."
  tccutil reset All "$APP_ID" || true
fi

rm -rf /Applications/Halo.app
cp -R "$ROOT_DIR/.nsh/out/Halo.app" /Applications/Halo.app
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f /Applications/Halo.app

echo "Installed /Applications/Halo.app successfully."
open /Applications/Halo.app
