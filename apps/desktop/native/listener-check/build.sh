#!/usr/bin/env bash
# builds the browser part's
# listener check, apps/desktop/dist/native/listener-check.node (arm64 + x86_64 in one clang call),
# which electron-builder puts at Grover.app/Contents/Resources/listener-check.node and signs with
# the app. macOS only. No node-gyp, no headers package: one C file on Security.framework plus the
# Node-API glue, which resolves against the host process when it loads.
#
#   native/listener-check/build.sh          the addon
#   native/listener-check/build.sh --test   compile check_test.c, sign it ad hoc, run it
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
DESKTOP="$(cd "$HERE/../.." && pwd)"
[ "$(uname -s)" = "Darwin" ] || { echo "listener-check/build.sh: macOS only" >&2; exit 1; }

FLAGS=(-std=c11 -O2 -Wall -Wextra -Werror -mmacosx-version-min=14.0
  -framework Security -framework CoreFoundation)

if [ "${1:-}" = "--test" ]; then
  OUT="$(mktemp -d)"
  trap 'rm -rf "$OUT"' EXIT
  clang "${FLAGS[@]}" -o "$OUT/check_test" "$HERE/check.c" "$HERE/check_test.c"
  codesign --force --sign - --identifier ai.trygrover.listener-check.test "$OUT/check_test"
  "$OUT/check_test"
  exit 0
fi

OUT="$DESKTOP/dist/native"
mkdir -p "$OUT"
clang "${FLAGS[@]}" -arch arm64 -arch x86_64 -bundle -undefined dynamic_lookup \
  -fvisibility=hidden -o "$OUT/listener-check.node" "$HERE/check.c" "$HERE/addon.c"
echo "Built $OUT/listener-check.node"
