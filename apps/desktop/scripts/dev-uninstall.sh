#!/usr/bin/env bash
# removes Grover (Dev) from this Mac: quits it, unregisters
# its texts login item, resets the permissions macOS gave the dev bundles, and removes the app,
# its support folder, caches, settings and Keychain items. It names only the dev build's ids
# (build/flavour.cjs, the dev flavour), so a release Grover on the same Mac is never touched.
# The "Grover Dev" signing identity stays (scripts/dev-identity.sh); delete it in Keychain Access.
set -euo pipefail

APP_NAME="Grover (Dev)"
BUNDLE_ID="ai.trygrover.desktop.dev"
MESSAGES_ID="ai.trygrover.desktop.dev.messages"
HERE="$(cd "$(dirname "$0")/.." && pwd)"

[ "$(uname -s)" = "Darwin" ] || {
  echo "dev-uninstall: run it on the Mac that has ${APP_NAME}." >&2
  exit 1
}

say() { echo "dev-uninstall: $*"; }

# 1. Quit the app (it stops its texts part's link with it), and wait until it has: it may write
#    its files while it quits. Matched as plain text on the process list, read first: piped into
#    grep, grep's own command line (which holds the path) would always match.
running() {
  local procs
  procs="$(ps -axo command=)"
  [[ "${procs}" == *"/${APP_NAME}.app/Contents/"* ]]
}
osascript -e "tell application id \"${BUNDLE_ID}\" to quit" >/dev/null 2>&1 || true
for _ in 1 2 3 4 5 6 7 8 9 10; do
  running || break
  sleep 1
done
if running; then
  echo "dev-uninstall: ${APP_NAME} is still running. Quit it (${APP_NAME} > Quit), then run this again." >&2
  exit 1
fi

# 2. The texts login item, if texts were turned on.
launchctl bootout "gui/$(id -u)/${MESSAGES_ID}" >/dev/null 2>&1 || true

# 3. Permissions (Full Disk Access, Automation and the rest) for the dev bundles only.
for id in "${BUNDLE_ID}" "${MESSAGES_ID}"; do
  tccutil reset All "${id}" >/dev/null 2>&1 || true
done

# 4. The app, wherever this script's build put it, unregistered from LaunchServices first.
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
for app in "/Applications/${APP_NAME}.app" "${HOME}/Applications/${APP_NAME}.app" "${HERE}/dist/${APP_NAME}.app"; do
  if [ -d "${app}" ]; then
    "${LSREGISTER}" -u "${app}" >/dev/null 2>&1 || true
    rm -rf "${app:?}"
    say "removed ${app}"
  fi
done

# 5. What the app kept: its support folder, caches, logs and settings.
for dir in \
  "${HOME}/Library/Application Support/${APP_NAME}" \
  "${HOME}/Library/Caches/${APP_NAME}" \
  "${HOME}/Library/Caches/${BUNDLE_ID}" \
  "${HOME}/Library/Logs/${APP_NAME}" \
  "${HOME}/Library/HTTPStorages/${BUNDLE_ID}" \
  "${HOME}/Library/Saved Application State/${BUNDLE_ID}.savedState"; do
  if [ -e "${dir}" ]; then
    rm -rf "${dir:?}"
    say "removed ${dir}"
  fi
done
defaults delete "${BUNDLE_ID}" >/dev/null 2>&1 || true
defaults delete "${MESSAGES_ID}" >/dev/null 2>&1 || true

# 6. Keychain items: the browser part's token key and the texts part's own item.
for service in "${APP_NAME} Safe Storage" "${MESSAGES_ID}"; do
  while security delete-generic-password -s "${service}" >/dev/null 2>&1; do :; done
done

say "done. Grover (Dev) is gone from this Mac. Stop local dev with: task dev:stop"
