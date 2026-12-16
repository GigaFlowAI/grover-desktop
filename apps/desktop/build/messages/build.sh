#!/usr/bin/env bash
# builds the Messages part,
# apps/desktop/dist/messages/Grover.app, which electron-builder puts at
# Grover.app/Contents/Library/LoginItems/Grover.app (build/electron-builder.config.cjs). macOS only.
#
#   build/messages/build.sh                 unsigned (ad-hoc) part, for a local check of the tree
#   build/messages/build.sh --sign ID       signed inside out with the identity ID: node, the
#                                           launcher, then the part (hardened runtime each)
#   build/messages/build.sh --dev HOST      the dev flavour's part: compiled with
#                                           GROVER_DEV, bundle id ai.trygrover.desktop.dev.messages,
#                                           talking only to HOST (a host on this Mac, e.g.
#                                           app.localhost:3000), into dist/messages-dev; ad hoc
#                                           here, signed by build/messages-part.cjs with the dev app
#
#   Contents/Info.plist        build/messages/Info.plist, with the version and Team ID written in
#   Contents/MacOS/Grover      the Swift launcher (native/messages), arm64 + x86_64 joined with lipo
#   Contents/MacOS/node        the pinned Node (build/node-pin.json), both archs checked by sha256, lipo
#   Contents/Resources/core.js the bundled core (packages/local-imessage/scripts/bundle.mjs)
#   Contents/Resources/Grover.icns  the app's icon (build/icon.icns; the dev part build/icon-dev.icns),
#                              what Full Disk Access and Login Items show for the part
#
# Never the build Mac's own Node in the bundle; nothing Mach-O under Resources.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DESKTOP="$(cd "$HERE/../.." && pwd)"
ROOT="$(cd "$DESKTOP/../.." && pwd)"
SIGN_ID=""
DEV_HOST=""
while [ $# -gt 0 ]; do
  case "$1" in
    --sign) SIGN_ID="${2:?--sign needs an identity}"; shift 2 ;;
    --dev) DEV_HOST="${2:?--dev needs a host}"; shift 2 ;;
    *) echo "build.sh: unknown option $1" >&2; exit 2 ;;
  esac
done
if [ -n "$SIGN_ID" ] && [ -n "$DEV_HOST" ]; then
  echo "build.sh: --dev is signed by build/messages-part.cjs with the dev app; leave out --sign" >&2
  exit 2
fi
# a dev part talks only to a host on this Mac (HostPolicy would leave it unpaired otherwise).
LOCAL_HOST_RE='^(localhost|127\.0\.0\.1|([a-z0-9-]+\.)+localhost)(:[0-9]{1,5})?$'
if [ -n "$DEV_HOST" ] && ! [[ "$DEV_HOST" =~ $LOCAL_HOST_RE ]]; then
  echo "build.sh: --dev takes a host on this Mac (localhost, *.localhost or 127.0.0.1, with a port), not $DEV_HOST" >&2
  exit 2
fi
# The dev flavour's compile flag, its own build and output folders (so a release build never
# reuses or packages it) and the core's own support folder.
SWIFT_DEV=()
SCRATCH="$DESKTOP/native/messages/.build"
OUT="$DESKTOP/dist/messages"
BUNDLE_ID="ai.trygrover.desktop.messages"
CORE_DEV=()
if [ -n "$DEV_HOST" ]; then
  SWIFT_DEV=(-Xswiftc -DGROVER_DEV)
  SCRATCH="$DESKTOP/native/messages/.build-dev"
  OUT="$DESKTOP/dist/messages-dev"
  BUNDLE_ID="ai.trygrover.desktop.dev.messages"
  CORE_DEV=(--dev)
fi
# The part shows the app's icon; the dev part the dev app's (build/flavour.cjs, `icon`).
ICON="$HERE/../icon.icns"
if [ -n "$DEV_HOST" ]; then ICON="$HERE/../icon-dev.icns"; fi

# A signed part answers only the browser part of its own team: a signed build needs the real one.
# The dev part ignores GROVER_TEAM_ID: the dev app is signed by "Grover Dev" or ad hoc, no team.
if [ -n "$SIGN_ID" ]; then
  TEAM_ID="${GROVER_TEAM_ID:?--sign needs GROVER_TEAM_ID}"
elif [ -n "$DEV_HOST" ]; then
  TEAM_ID="TEAMID"
else
  TEAM_ID="${GROVER_TEAM_ID:-TEAMID}"
fi
VERSION="$(node -p "require('$DESKTOP/package.json').version")"

[ "$(uname -s)" = "Darwin" ] || { echo "build.sh: macOS only" >&2; exit 1; }

APP="$OUT/Grover.app"
WORK="$OUT/work"
rm -rf "$OUT"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources" "$WORK"

# 1. The launcher, one build per architecture, joined.
for ARCH in arm64 x86_64; do
  # ${a[@]+…}: macOS's bash 3.2 reads an empty array as unset under `set -u`.
  swift build --package-path "$DESKTOP/native/messages" --scratch-path "$SCRATCH" -c release \
    --product Grover --triple "$ARCH-apple-macosx14.0" ${SWIFT_DEV[@]+"${SWIFT_DEV[@]}"}
done
lipo -create -output "$APP/Contents/MacOS/Grover" \
  "$SCRATCH/arm64-apple-macosx/release/Grover" \
  "$SCRATCH/x86_64-apple-macosx/release/Grover"

# 2. The pinned Node, fetched and checked by checksum, joined.
PIN="$DESKTOP/build/node-pin.json"
pin() { node -p "require('$PIN')$1"; }
BASE="$(pin .base)"
for ARCH in arm64 x64; do
  FILE="$(pin "['darwin-$ARCH'].file")"
  SUM="$(pin "['darwin-$ARCH'].sha256")"
  curl -fsSL "$BASE/$FILE" -o "$WORK/$FILE"
  echo "$SUM  $WORK/$FILE" | shasum -a 256 -c -
  tar -xzf "$WORK/$FILE" -C "$WORK"
done
NODE_DIR="node-v$(pin .version)"
lipo -create -output "$APP/Contents/MacOS/node" \
  "$WORK/$NODE_DIR-darwin-arm64/bin/node" "$WORK/$NODE_DIR-darwin-x64/bin/node"
chmod 755 "$APP/Contents/MacOS/node"

# 3. The core, one file.
node "$ROOT/packages/local-imessage/scripts/bundle.mjs" ${CORE_DEV[@]+"${CORE_DEV[@]}"} \
  "$APP/Contents/Resources/core.js"

# 4. Info.plist with this build's version and Team ID, and the icon it names (CFBundleIconFile).
cp "$HERE/Info.plist" "$APP/Contents/Info.plist"
cp "$ICON" "$APP/Contents/Resources/Grover.icns"
plutil -replace CFBundleShortVersionString -string "$VERSION" "$APP/Contents/Info.plist"
plutil -replace GroverTeamID -string "$TEAM_ID" "$APP/Contents/Info.plist"
plutil -replace CFBundleIdentifier -string "$BUNDLE_ID" "$APP/Contents/Info.plist"
# the dev part's host; a release part ignores GroverHost and talks only to the platform.
if [ -n "$DEV_HOST" ]; then
  plutil -replace GroverHost -string "$DEV_HOST" "$APP/Contents/Info.plist"
  # Local dev is plain http and ws: App Transport Security exempts `localhost` but not a
  # qualified name like app.localhost, so the dev part (only) allows *.localhost over http.
  plutil -insert NSAppTransportSecurity -json \
    '{"NSExceptionDomains":{"localhost":{"NSIncludesSubdomains":true,"NSExceptionAllowsInsecureHTTPLoads":true}}}' \
    "$APP/Contents/Info.plist"
fi
rm -rf "${WORK:?}"

# 5. Signed inside out: node, the launcher, the part.
IDENTITY="${SIGN_ID:--}"
# Notarization needs a secure timestamp; an ad-hoc local build has none.
STAMP="--timestamp=none"
[ -n "$SIGN_ID" ] && STAMP="--timestamp"
codesign --force --options runtime $STAMP --entitlements "$HERE/node.entitlements" \
  --sign "$IDENTITY" "$APP/Contents/MacOS/node"
codesign --force --options runtime $STAMP --entitlements "$HERE/launcher.entitlements" \
  --sign "$IDENTITY" "$APP/Contents/MacOS/Grover"
codesign --force --options runtime $STAMP --entitlements "$HERE/launcher.entitlements" \
  --sign "$IDENTITY" "$APP"
codesign --verify --strict --verbose=2 "$APP"
echo "Built $APP"

# 6. The browser part's mirror check of who listens on the part's control socket:
#    dist/native/listener-check.node, signed later with the app (electron-builder, or
#    build/messages-part.cjs in the dev build).
"$DESKTOP/native/listener-check/build.sh"
