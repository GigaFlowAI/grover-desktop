#!/bin/sh
# Grover desktop: install, update or uninstall Grover.app on your Mac from the command line
# Most people download Grover-mac.dmg instead and drag Grover to
# Applications; this is the Terminal way, for developers and for a release with no dmg.
#
#   curl -fsSL https://github.com/GigaFlowAI/grover-desktop/releases/latest/download/install.sh | sh
#   curl -fsSL https://github.com/GigaFlowAI/grover-desktop/releases/latest/download/install.sh | sh -s -- --uninstall
#
# What it does:
#   1. downloads the prebuilt app (Grover-mac.zip) from this repository's latest GitHub Release
#      (or --version's) with curl, and checks it against the release's SHA-256;
#   2. an Apple-signed release: checks that the app and its texts part ("Grover", nested
#      in the app) are signed by the same Apple Developer ID team, and that Gatekeeper calls the
#      app notarized by Apple; nothing is signed on your Mac and no identity is made.
#      A release not signed by Apple: the first time only, makes a signing
#      identity that exists only on this Mac, "Grover Local", in your login keychain (macOS asks
#      for your password once, to trust it for code signing), writes its hash into the texts part,
#      so the part answers only an app signed with this one certificate, then signs the app inside
#      out with it and checks the signatures with codesign;
#   3. installs it in /Applications (a running Grover must be quit first);
#   4. moving from a "Grover Local" install to an Apple-signed one: stops the old texts
#      part, resets the permissions macOS gave the old signer (Full Disk Access, Automation),
#      forgets the old part's pairing and removes the "Grover Local" identity, then says what to
#      grant again;
#   5. prints what to do next.
#
# Run it again to update: the app is signed by the same signer, so the Full Disk Access and
# Automation you gave "Grover" stay. It never replaces an Apple-signed Grover with one that isn't,
# or with another team's. It never opens the app, never asks for your Grover password (you sign in
# inside the app), and never reads your messages or contacts.
#
# Options:
#   --uninstall        quit and remove Grover, its texts login item, its permissions, settings,
#                      Keychain items and the "Grover Local" identity
#   --dir <folder>     install in (or uninstall from) another folder than /Applications
#   --version <vX.Y.Z> a given release instead of the latest
#   --dry-run          with --uninstall: say what would be removed, remove nothing
#
# For this script's own tests only: GROVER_INSTALL_BASE (where Grover-mac.zip and its .sha256 are,
# any URL curl reads, instead of the release), GROVER_INSTALL_KEYCHAIN (a keychain to
# keep the identity in; it is never trusted for code signing, so no password is asked),
# GROVER_INSTALL_IDENTITY (its name) and GROVER_INSTALL_LIB=1 (define the functions, run nothing).
set -eu

REPO="GigaFlowAI/grover-desktop"
APP_NAME="Grover"
BUNDLE_ID="ai.trygrover.desktop"
PART_ID="ai.trygrover.desktop.messages"
ZIP="Grover-mac.zip"
IDENTITY="${GROVER_INSTALL_IDENTITY:-Grover Local}"
TEST_KEYCHAIN="${GROVER_INSTALL_KEYCHAIN:-}"
LOGIN_KEYCHAIN="${HOME}/Library/Keychains/login.keychain-db"
# Grover's Apple Team ID. Set: only an app signed by this team installs, never one that isn't
# Apple-signed. Empty: any team whose notarized app and texts part agree, or the "Grover Local" path.
# the release workflow refuses to publish under any other team, or unsigned.
TEAM_PIN="RTDHKQA2SS"
# The one command that installs, updates (and with --uninstall, removes) Grover.
INSTALL_CMD="curl -fsSL https://github.com/${REPO}/releases/latest/download/install.sh | sh"

say() { printf '%s\n' "grover: $*"; }
fail() {
  printf '%s\n' "grover: $*" >&2
  exit 1
}
# which part of the install is running. The command line says nothing here; the app's own
# updater (update.sh, which reads this file for its functions) makes it a line the app reads.
step() { :; }

# ── Pure parts (build/install.rules.spec.ts runs them under a plain POSIX sh) ──

# The command line. Unknown options are an error, so a typo never installs or removes the wrong thing.
parse_args() {
  MODE="install"
  DIR="/Applications"
  VERSION=""
  DRY_RUN=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --uninstall) MODE="uninstall" ;;
      --dir)
        [ $# -ge 2 ] && [ -n "$2" ] || fail "--dir needs a folder"
        DIR="$2"
        shift
        ;;
      --version)
        [ $# -ge 2 ] || fail "--version needs a release tag, like v0.1.0"
        case "$2" in
          *[!v0-9.]*) fail "--version takes a release tag like v0.1.0, not $2" ;;
          v[0-9]*.[0-9]*.[0-9]*) VERSION="$2" ;;
          *) fail "--version takes a release tag like v0.1.0, not $2" ;;
        esac
        shift
        ;;
      --dry-run) DRY_RUN="1" ;;
      -h | --help) MODE="help" ;;
      *) fail "unknown option $1 (see --help)" ;;
    esac
    shift
  done
  if [ -n "$DRY_RUN" ] && [ "$MODE" != "uninstall" ]; then
    fail "--dry-run goes with --uninstall"
  fi
  case "$DIR" in
    /*) ;;
    *) fail "--dir needs an absolute folder, not $DIR" ;;
  esac
  DIR="${DIR%/}"
  [ -n "$DIR" ] || fail "--dir can't be /"
}

# Which release: a given one, or the latest.
release_label() { if [ -n "${VERSION:-}" ]; then printf '%s\n' "$VERSION"; else printf 'the latest release\n'; fi; }

# where the release's files are: GROVER_INSTALL_BASE (tests), else this public repository's
# release, the one marked Latest or --version's (its files have the same names in every release).
release_base() {
  if [ -n "${GROVER_INSTALL_BASE:-}" ]; then
    printf '%s\n' "${GROVER_INSTALL_BASE%/}"
  elif [ -n "${VERSION:-}" ]; then
    printf '%s\n' "https://github.com/${REPO}/releases/download/${VERSION}"
  else
    printf '%s\n' "https://github.com/${REPO}/releases/latest/download"
  fi
}

# 1. The zip and its .sha256 into $WORK, with curl (no GitHub login).
download_release() {
  base="$(release_base)"
  # https only, redirects included; GROVER_INSTALL_BASE (tests) may name a file or http.
  proto="=https"
  [ -z "${GROVER_INSTALL_BASE:-}" ] || proto="=https,http,file"
  say "downloading ${ZIP}, $(release_label)…"
  curl -fsSL --proto "$proto" --retry 3 --connect-timeout 30 --speed-limit 1000 --speed-time 60 -o "${WORK}/${ZIP}" "${base}/${ZIP}" </dev/null ||
    fail "could not download ${base}/${ZIP}."
  curl -fsSL --proto "$proto" --retry 3 --connect-timeout 30 --speed-limit 1000 --speed-time 60 -o "${WORK}/${ZIP}.sha256" "${base}/${ZIP}.sha256" </dev/null ||
    fail "could not download ${base}/${ZIP}.sha256."
}

# The SHA-1 of the first identity named $1 in `security find-identity` output (stdin), or nothing.
identity_hash_in() {
  sed -n 's/^ *[0-9][0-9]*) \([0-9A-F]\{40\}\) "\(.*\)"\( (.*)\)\{0,1\}$/\1 \2/p' |
    while read -r hash name; do
      if [ "$name" = "$1" ]; then
        printf '%s\n' "$hash"
        break
      fi
    done
}

# The designated requirement the texts part pins, and the one the app must meet.
pinned_requirement() { printf 'identifier "%s" and certificate leaf = H"%s"' "$1" "$2"; }

# the Team ID in `codesign -dv` output (stdin), or nothing ("not set": ad hoc or self-signed).
team_in() {
  sed -n 's/^TeamIdentifier=\([A-Z0-9]\{10\}\)$/\1/p' | head -n 1
}

# Is $1 an Apple Team ID (10 capitals or digits)?
is_team() {
  case "$1" in
    [A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9][A-Z0-9]) return 0 ;;
  esac
  return 1
}

# the requirement an Apple-signed release bundle meets (the texts part's own).
team_requirement() {
  printf 'anchor apple generic and identifier "%s" and certificate leaf[subject.OU] = "%s"' "$1" "$2"
}

# Gatekeeper's verdict (`spctl -a -vv` output, stdin) is "accepted, notarized Developer ID".
notarized_verdict() {
  verdict="$(cat)"
  case "$verdict" in *": accepted"*) ;; *) return 1 ;; esac
  printf '%s\n' "$verdict" | grep -qx 'source=Notarized Developer ID'
}

# why the installed Grover ($1) must not be replaced by the download ($2), or
# nothing. Each is "none", "local" ("Grover Local" or ad hoc) or "signed:<team>". An Apple-signed
# install is never replaced by one that isn't (it would lose its grants and texts), nor by another
# team's.
change_problem() {
  case "$1" in
    signed:*)
      case "$2" in
        "$1") ;;
        signed:*) printf '%s\n' "the installed Grover is signed by Apple team ${1#signed:}, this download by team ${2#signed:}; nothing was changed." ;;
        *) printf '%s\n' "the installed Grover is signed by Apple and this download isn't, so it would lose its permissions and texts; nothing was changed. Install an Apple-signed release (--version)." ;;
      esac
      ;;
  esac
}

# why the download ($1: "local" or "signed:<team>") can't install under the pin, or nothing.
pin_problem() {
  [ -n "$TEAM_PIN" ] || return 0
  case "$1" in
    "signed:${TEAM_PIN}") ;;
    signed:*) printf '%s\n' "this download is signed by Apple team ${1#signed:}, not Grover's (${TEAM_PIN}); nothing was installed." ;;
    *) printf '%s\n' "this download isn't signed by Apple; Grover's releases are. Nothing was installed." ;;
  esac
}

# is the change $1 → $2 the move from a "Grover Local" install to an Apple-signed one?
is_migration() {
  [ "$1" = "local" ] || return 1
  case "$2" in signed:*) return 0 ;; esac
  return 1
}

# Is the .sha256 file one line naming exactly the zip, with a 64-hex SHA-256?
checksum_file_ok() {
  [ "$(wc -l <"$1" | tr -d ' ')" = "1" ] && grep -Eq "^[0-9a-f]{64}  ${ZIP}\$" "$1"
}

# ── The Mac parts ──

require_mac() {
  [ "$(uname -s)" = "Darwin" ] || fail "Grover's desktop app is for macOS; run this on a Mac."
  major="$(sw_vers -productVersion | cut -d. -f1)"
  [ "${major}" -ge 14 ] 2>/dev/null || fail "Grover needs macOS 14 (Sonoma) or later."
  for tool in ditto codesign security plutil shasum openssl; do
    command -v "$tool" >/dev/null 2>&1 || fail "this Mac is missing ${tool}."
  done
}

# The identity's keychain: the test keychain, or the login keychain.
keychain() { if [ -n "$TEST_KEYCHAIN" ]; then printf '%s\n' "$TEST_KEYCHAIN"; else printf '%s\n' "$LOGIN_KEYCHAIN"; fi; }

# The identity's hash: only one macOS trusts for code signing (a test keychain's is never trusted).
find_identity() {
  if [ -n "$TEST_KEYCHAIN" ]; then
    security find-identity -p codesigning "$TEST_KEYCHAIN" | identity_hash_in "$IDENTITY"
  else
    security find-identity -v -p codesigning | identity_hash_in "$IDENTITY"
  fi
}

# 2. The signing identity, made once (the way apps/desktop/scripts/dev-identity.sh makes "Grover
#    Dev"): a self-signed code-signing certificate valid only on this Mac, its key usable by codesign.
ensure_identity() {
  HASH="$(find_identity)"
  [ -n "$HASH" ] && return 0
  KC="$(keychain)"
  if [ -z "$TEST_KEYCHAIN" ] && security find-certificate -c "$IDENTITY" "$KC" >/dev/null 2>&1; then
    # Imported by an earlier run whose trust step was cancelled: trust it, never add a second one.
    say "\"${IDENTITY}\" is in your keychain but not trusted yet; trusting it (macOS asks for your password)…"
    security find-certificate -c "$IDENTITY" -p "$KC" >"${WORK}/cert.pem"
    security add-trusted-cert -r trustRoot -p codeSign -k "$KC" "${WORK}/cert.pem" ||
      fail "could not trust it. Open Keychain Access, find ${IDENTITY}, and set Code Signing to Always Trust."
    HASH="$(find_identity)"
    [ -n "$HASH" ] && return 0
    # A certificate whose private key is gone signs nothing: remove it and make a new identity.
    say "\"${IDENTITY}\" has lost its private key; replacing it…"
    while security delete-certificate -c "$IDENTITY" "$KC" >/dev/null 2>&1; do :; done
  fi
  if [ -z "$HASH" ]; then
    say "making the \"${IDENTITY}\" signing identity, which exists only on this Mac…"
    pass="$(/usr/bin/openssl rand -hex 16)"
    cat >"${WORK}/cert.cnf" <<EOF
[ req ]
distinguished_name = dn
prompt = no
[ dn ]
CN = ${IDENTITY}
[ ext ]
basicConstraints = critical,CA:false
keyUsage = critical,digitalSignature
extendedKeyUsage = critical,codeSigning
EOF
    # macOS's own openssl (LibreSSL): its PKCS#12 file is one `security import` reads.
    /usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -days 3650 \
      -config "${WORK}/cert.cnf" -extensions ext \
      -keyout "${WORK}/key.pem" -out "${WORK}/cert.pem" >/dev/null 2>&1 ||
      fail "openssl could not make the certificate."
    /usr/bin/openssl pkcs12 -export -inkey "${WORK}/key.pem" -in "${WORK}/cert.pem" \
      -name "$IDENTITY" -out "${WORK}/id.p12" -passout "pass:${pass}" ||
      fail "openssl could not pack the identity."
    rm -f "${WORK:?}/key.pem"
    security import "${WORK}/id.p12" -k "$KC" -P "$pass" -T /usr/bin/codesign >/dev/null ||
      fail "could not add it to your keychain."
    rm -f "${WORK:?}/id.p12"
    if [ -z "$TEST_KEYCHAIN" ]; then
      say "trusting \"${IDENTITY}\" for code signing (macOS asks for your password)…"
      security add-trusted-cert -r trustRoot -p codeSign -k "$KC" "${WORK}/cert.pem" ||
        fail "could not trust it. Run this again and enter your password when macOS asks."
    fi
  fi
  HASH="$(find_identity)"
  [ -n "$HASH" ] || fail "\"${IDENTITY}\" was made but macOS doesn't list it for code signing; see Keychain Access."
  say "the first signing may ask \"codesign wants to access key\": enter your password and click Always Allow."
}

# codesign with the identity (by hash, so a second certificate of the same name can't make it ambiguous).
sign() {
  if [ -n "$TEST_KEYCHAIN" ]; then
    codesign --force --timestamp=none --keychain "$TEST_KEYCHAIN" --sign "$HASH" "$@"
  else
    codesign --force --timestamp=none --sign "$HASH" "$@"
  fi
}

# 3–4. Pin this Mac's certificate in the texts part, then sign inside out and check.
sign_app() {
  app="$1"
  part="${app}/Contents/Library/LoginItems/${APP_NAME}.app"
  # The part's own entitlements, from its build's signature, before anything is signed again.
  codesign -d --entitlements - --xml "${part}/Contents/MacOS/node" >"${WORK}/node.entitlements" 2>/dev/null || true
  codesign -d --entitlements - --xml "${part}/Contents/MacOS/${APP_NAME}" >"${WORK}/launcher.entitlements" 2>/dev/null || true
  [ -s "${WORK}/node.entitlements" ] && [ -s "${WORK}/launcher.entitlements" ] ||
    fail "the downloaded app's texts part has no entitlements; it isn't a Grover release."
  # the pin, sealed by the part's own signature below.
  plutil -replace GroverCertHash -string "$HASH" "${part}/Contents/Info.plist"
  xattr -cr "$app"
  sign --deep "$app"
  sign --options runtime --entitlements "${WORK}/node.entitlements" "${part}/Contents/MacOS/node"
  sign --options runtime --entitlements "${WORK}/launcher.entitlements" "${part}/Contents/MacOS/${APP_NAME}"
  sign --options runtime --entitlements "${WORK}/launcher.entitlements" "$part"
  [ -f "${app}/Contents/Resources/listener-check.node" ] || fail "the download has no listener check; it isn't a Grover release."
  sign "${app}/Contents/Resources/listener-check.node"
  sign "$app"
  codesign --verify --deep --strict "$app" || fail "the signed app doesn't verify."
  codesign --verify -R="$(pinned_requirement "$BUNDLE_ID" "$HASH")" "$app" ||
    fail "the signed app doesn't meet its texts part's requirement."
  codesign --verify --strict -R="$(pinned_requirement "$PART_ID" "$HASH")" "$part" ||
    fail "the signed texts part isn't signed with this Mac's certificate."
  [ "$(plutil -extract GroverCertHash raw -o - "${part}/Contents/Info.plist")" = "$HASH" ] ||
    fail "the texts part's pin didn't take."
}

# "signed:<team>" when the app is signed by an Apple team and its texts part is pinned to
# that team (GroverTeamID); "local" otherwise (ad hoc, or "Grover Local").
signer_of() {
  team="$(codesign -dv --verbose=2 "$1" 2>&1 | team_in)" || team=""
  pinned="$(plutil -extract GroverTeamID raw -o - "$1/Contents/Library/LoginItems/${APP_NAME}.app/Contents/Info.plist" 2>/dev/null)" ||
    pinned=""
  if [ -n "$team" ] && is_team "$team" && [ "$pinned" = "$team" ]; then
    printf 'signed:%s\n' "$team"
  else
    printf 'local\n'
  fi
}

# What is installed at $1: "none", "local" or "signed:<team>".
installed_kind() { if [ -d "$1" ]; then signer_of "$1"; else printf 'none\n'; fi; }

# 2. an Apple-signed release is checked, never signed again: the whole tree, both bundles
#    of the one team, and Gatekeeper's verdict (notarized by Apple, its ticket stapled).
verify_signed() {
  app="$1"
  team="$2"
  part="${app}/Contents/Library/LoginItems/${APP_NAME}.app"
  codesign --verify --deep --strict "$app" || fail "the download's signature doesn't verify; nothing was installed."
  codesign --verify --strict -R="$(team_requirement "$BUNDLE_ID" "$team")" "$app" ||
    fail "the download isn't signed by Apple team ${team}; nothing was installed."
  codesign --verify --strict -R="$(team_requirement "$PART_ID" "$team")" "$part" ||
    fail "the download's texts part isn't signed by Apple team ${team}; nothing was installed."
  verdict="$(spctl -a -vv -t exec "$app" 2>&1)" || true
  printf '%s\n' "$verdict" | notarized_verdict ||
    fail "Gatekeeper doesn't confirm that Apple notarized this download ($(printf '%s' "$verdict" | tr '\n' ' ')); nothing was installed."
  say "signed by Apple team ${team} and notarized by Apple."
}

# the old "Grover Local" part's job, stopped before its app is replaced (launchd starts
# the new part when the app registers it again).
stop_old_part() {
  launchctl bootout "gui/$(id -u)/${PART_ID}" >/dev/null 2>&1 || true
}

# after the move to the Apple-signed app. macOS tied the old grants and the old part's
# Keychain item to the "Grover Local" certificate: the grants are reset (so System Settings shows
# no stale "Grover" that looks on but no longer applies), the old pairing is forgotten (the new
# part couldn't read it without asking), and the identity, which nothing uses any more, removed.
migrate_from_local() {
  for id in "$BUNDLE_ID" "$PART_ID"; do
    tccutil reset All "$id" >/dev/null 2>&1 || true
  done
  while security delete-generic-password -s "$PART_ID" >/dev/null 2>&1; do :; done
  tries=0
  while [ "$tries" -lt 5 ]; do
    tries=$((tries + 1))
    old="$(security find-identity -p codesigning "$(keychain)" | identity_hash_in "$IDENTITY")"
    [ -n "$old" ] || break
    if security delete-identity -Z "$old" -t "$(keychain)" >/dev/null 2>&1; then
      say "removed the \"${IDENTITY}\" signing identity (${old}); the Apple-signed app doesn't need it."
    else
      say "couldn't remove the \"${IDENTITY}\" identity; delete it in Keychain Access (nothing uses it now)."
      break
    fi
  done
}

# A process of the app installed at $1 running? The process list is read first and matched here:
# piped into grep, grep's own command line (which holds the path) would always match.
app_running() {
  # A space before the path, so /Applications isn't found inside /Users/someone/Applications.
  # LC_ALL=C: else tr stops at the first byte that isn't UTF-8, and a Grover listed after it is missed.
  procs=" $(ps -axo command= | LC_ALL=C tr '\n' ' ')"
  case "$procs" in
    *" $1/Contents/MacOS/${APP_NAME} "*) return 0 ;;
  esac
  return 1
}

bundle_id_of() { plutil -extract CFBundleIdentifier raw -o - "$1/Contents/Info.plist" 2>/dev/null || true; }

# Steps 1 and 2: the download into $WORK, checked, unpacked and signed (or, Apple-signed, checked).
# Sets $app and $kind; nothing outside $WORK changes but the "Grover Local" identity, made once.
prepare_app() {
  # 1. The download, checked.
  step download
  download_release
  step checksum
  checksum_file_ok "${WORK}/${ZIP}.sha256" || fail "the release's checksum file isn't one I can read."
  (cd "$WORK" && shasum -a 256 -c "${ZIP}.sha256" >/dev/null) ||
    fail "the download doesn't match the release's SHA-256; nothing was installed."
  say "checksum OK."
  step contents
  ditto -x -k "${WORK}/${ZIP}" "${WORK}/unzipped" || fail "could not unpack ${ZIP}."
  app="${WORK}/unzipped/${APP_NAME}.app"
  [ "$(bundle_id_of "$app")" = "$BUNDLE_ID" ] || fail "the download isn't Grover (${BUNDLE_ID})."
  [ "$(bundle_id_of "${app}/Contents/Library/LoginItems/${APP_NAME}.app")" = "$PART_ID" ] ||
    fail "the download has no texts part (${PART_ID})."

  # 2. Apple-signed: checked as it is. Otherwise signed here with "Grover Local".
  kind="$(signer_of "$app")"
  step signer
  problem="$(pin_problem "$kind")"
  [ -z "$problem" ] || fail "$problem"
  case "$kind" in
    signed:*)
      step contents
      verify_signed "$app" "${kind#signed:}"
      ;;
    *)
      step signing
      ensure_identity
      say "signing Grover with \"${IDENTITY}\" (${HASH})…"
      sign_app "$app"
      ;;
  esac
}

# an earlier run that was cut off (the power, a kill) can leave the old app only at $old, or
# beside an app in its place that doesn't verify. The old one is then the installed app: it goes back
# before anything asks what is installed, so no refusal is skipped and it is never deleted as a
# leftover. Another app, or one that is running, is left alone.
recover_app() {
  # What a recovery that was itself cut off had left to delete.
  [ ! -e "$dest" ] || rm -rf "${DIR:?}/.${APP_NAME}.app.broken"
  [ -e "$old" ] && [ "$(bundle_id_of "$old")" = "$BUNDLE_ID" ] || return 0
  if [ -e "$dest" ]; then
    [ "$(bundle_id_of "$dest")" = "$BUNDLE_ID" ] || return 0
    ! codesign --verify --deep --strict "$dest" 2>/dev/null || return 0
    codesign --verify --deep --strict "$old" 2>/dev/null || return 0
  fi
  ! app_running "$dest" || return 0
  say "an earlier update was cut off; putting the Grover it kept back."
  swap_back "$dest" "$old" "${DIR}/.${APP_NAME}.app.broken"
}

# Step 3, before anything changes: may $kind go in at $DIR? Sets $dest, $stage, $old and $was.
check_dest() {
  dest="${DIR}/${APP_NAME}.app"
  stage="${DIR}/.${APP_NAME}.app.installing"
  old="${DIR}/.${APP_NAME}.app.previous"
  step folder
  mkdir -p "$DIR" 2>/dev/null || fail "can't make ${DIR}."
  [ -w "$DIR" ] || fail "can't write to ${DIR}. Ask an admin of this Mac, or install for yourself only: --dir \"${HOME}/Applications\"."
  recover_app || fail "could not put the Grover kept at ${old} back."
  if [ -e "$dest" ] && [ "$(bundle_id_of "$dest")" != "$BUNDLE_ID" ]; then
    fail "${dest} is another app, not Grover; nothing was changed."
  fi
  step signer
  was="$(installed_kind "$dest")"
  problem="$(change_problem "$was" "$kind")"
  [ -z "$problem" ] || fail "$problem"
}

# puts the app staged at $2 in the place of $1 with two renames in one folder, the old one
# kept at $3 until the caller has checked the new one. A rename that fails puts the old one back.
# check_dest ran first, so anything at $3 is a leftover (recover_app).
swap_in() {
  dest="$1"
  stage="$2"
  old="$3"
  if [ -e "$dest" ]; then rm -rf "${old:?}" || return 1; fi
  if [ -e "$dest" ]; then mv "$dest" "$old" || return 1; fi
  if ! mv "$stage" "$dest"; then
    [ ! -e "$old" ] || mv "$old" "$dest"
    return 1
  fi
}

# puts the old app at $2 back in the place of the one at $1, which goes to $3 and is deleted
# last: two renames, so a cut-off here never leaves half an app in place.
swap_back() {
  dest="$1"
  bad="$3"
  [ -e "$2" ] || return 1
  rm -rf "${bad:?}" || return 1
  if [ -e "$dest" ]; then mv "$dest" "$bad" || return 1; fi
  if ! mv "$2" "$dest"; then
    [ ! -e "$bad" ] || mv "$bad" "$dest"
    return 1
  fi
  rm -rf "${bad:?}" || true
}

install_app() {
  prepare_app
  # 3. Installed; an update replaces the app in place (same path, same signer: the grants stay).
  check_dest
  if app_running "$dest"; then
    fail "Grover is running. Quit it (Grover > Quit Grover), then run this again."
  fi
  updating=""
  [ -d "$dest" ] && updating="1"
  # 4. from "Grover Local" to Apple-signed (the old part is stopped once the new app is in).
  migrating=""
  is_migration "$was" "$kind" && migrating="1"
  step copy
  rm -rf "${stage:?}"
  ditto "$app" "$stage" || fail "could not copy Grover to ${DIR}; nothing was changed."
  step swap
  # Ctrl-C waits until one whole app is in place (a second or two).
  trap '' INT TERM HUP
  swap_in "$dest" "$stage" "$old" || fail "could not put the new Grover in ${DIR}; the old one is still there."
  if ! codesign --verify --deep --strict "$dest"; then
    if swap_back "$dest" "$old" "$stage"; then fail "the installed app doesn't verify; the old one was put back."; fi
    fail "the installed app doesn't verify."
  fi
  trap 'exit 130' INT TERM HUP
  rm -rf "${old:?}"
  # A new mtime makes Finder and the Dock read the bundle again (its icon), not a cached one.
  touch "$dest"
  # The texts part keeps running from the old copy until restarted; launchd starts the new one.
  if [ -n "$migrating" ]; then
    stop_old_part
    migrate_from_local
  elif [ -n "$updating" ]; then
    launchctl kickstart -k "gui/$(id -u)/${PART_ID}" >/dev/null 2>&1 || true
  fi
  say "installed ${dest}."

  # 5.
  [ -z "$migrating" ] || migration_steps "${kind#signed:}"
  next_steps "$dest" "$updating"
}

# what the move from "Grover Local" to the Apple-signed app changed, and what to do again.
migration_steps() {
  cat <<EOF

Grover is now signed by Apple (Developer ID, team $1) instead of "Grover Local", so macOS
treats it as a new signer:
  - every permission you gave the old "Grover" was reset. Give Full Disk Access and Automation
    again (steps 5 and 6 below); macOS asks again for the microphone, the camera and screen
    recording the first time you use them;
  - texts were turned off on this Mac: turn them on again in the app (step 4);
  - the first time it opens, macOS may ask whether Grover can use "Grover Safe Storage" in your
    keychain: enter your password and click Always Allow (you stay signed in);
  - if System Settings > General > Login Items lists "Grover" twice, turn off the older one;
  - another copy of Grover installed elsewhere with "Grover Local" keeps working until you run
    this installer for it too (with --dir), which moves it the same way.
EOF
}

next_steps() {
  cat <<EOF

Grover is ${2:+updated and }ready: $1

Next:
  1. Open it: open "$1"
  2. Sign in to Grover with your Grover account, in the app's window (app.trygrover.ai).
  3. Connect this Mac: in "Set up Grover on your Mac", tap Connect this Mac.
  4. Turn on texts: tap Turn on texts, and Allow in the "Grover" dialog.
  5. Give "Grover" Full Disk Access, so it can read your texts: System Settings > Privacy &
     Security > Full Disk Access, then turn on "Grover" (this app). If it isn't listed, click +,
     press Cmd+Shift+G and paste
       $1
     If macOS asks, click Quit & Reopen.
  6. The first time Grover sends a text you approved, macOS asks to let "Grover" control
     Messages: Allow.

Update: run the same command again (your permissions stay).
Uninstall: ${INSTALL_CMD} -s -- --uninstall
EOF
}

# Runs a removal, or only says it with --dry-run.
act() {
  if [ -n "$DRY_RUN" ]; then
    say "would run: $*"
  else
    "$@"
  fi
}

# The same for a step that may have nothing to do (its output and failure are not news).
act_quiet() {
  if [ -n "$DRY_RUN" ]; then
    say "would run: $*"
  else
    "$@" >/dev/null 2>&1 || true
  fi
}

# --uninstall (modelled on apps/desktop/scripts/dev-uninstall.sh, with the release ids).
uninstall_app() {
  dest="${DIR}/${APP_NAME}.app"
  # 1. Quit the app, and wait until it has.
  if app_running "$dest"; then
    act_quiet osascript -e "tell application id \"${BUNDLE_ID}\" to quit"
    n=0
    while [ -z "$DRY_RUN" ] && app_running "$dest" && [ "$n" -lt 10 ]; do
      sleep 1
      n=$((n + 1))
    done
    if [ -z "$DRY_RUN" ] && app_running "$dest"; then
      fail "Grover is still running. Quit it (Grover > Quit Grover), then run this again."
    fi
  fi
  # 2. The texts login item. 3. Permissions for the two bundles only.
  act_quiet launchctl bootout "gui/$(id -u)/${PART_ID}"
  for id in "$BUNDLE_ID" "$PART_ID"; do
    act_quiet tccutil reset All "$id"
  done
  # 4. The app, only if it is Grover.
  if [ -d "$dest" ]; then
    [ "$(bundle_id_of "$dest")" = "$BUNDLE_ID" ] || fail "${dest} is another app, not Grover; left alone."
    act rm -rf "${dest:?}"
    [ -n "$DRY_RUN" ] || say "removed ${dest}"
  fi
  # What an update may have left hidden beside it.
  for d in installing previous broken; do
    if [ -e "${DIR}/.${APP_NAME}.app.${d}" ]; then act rm -rf "${DIR:?}/.${APP_NAME}.app.${d}"; fi
  done
  # 5. What the app kept: its support folder (the texts part's too), caches, logs and settings.
  for d in \
    "${HOME}/Library/Application Support/${APP_NAME}" \
    "${HOME}/Library/Caches/${APP_NAME}" \
    "${HOME}/Library/Caches/${BUNDLE_ID}" \
    "${HOME}/Library/Logs/${APP_NAME}" \
    "${HOME}/Library/HTTPStorages/${BUNDLE_ID}" \
    "${HOME}/Library/Saved Application State/${BUNDLE_ID}.savedState"; do
    if [ -e "$d" ]; then
      act rm -rf "${d:?}"
      [ -n "$DRY_RUN" ] || say "removed ${d}"
    fi
  done
  act_quiet defaults delete "$BUNDLE_ID"
  act_quiet defaults delete "$PART_ID"
  # 6. Keychain items: the app's token key and the texts part's own item.
  for service in "${APP_NAME} Safe Storage" "$PART_ID"; do
    if [ -n "$DRY_RUN" ]; then
      say "would remove Keychain items named ${service}"
    else
      while security delete-generic-password -s "$service" >/dev/null 2>&1; do :; done
    fi
  done
  # 7. The "Grover Local" identity and its trust (macOS may ask for your password); trusted or not,
  #    every one of that name (an earlier run's trust step may have been cancelled).
  tries=0
  while [ "$tries" -lt 5 ]; do
    tries=$((tries + 1))
    HASH="$(security find-identity -p codesigning "$(keychain)" | identity_hash_in "$IDENTITY")"
    [ -n "$HASH" ] || break
    if act security delete-identity -Z "$HASH" -t "$(keychain)"; then
      [ -n "$DRY_RUN" ] || say "removed the \"${IDENTITY}\" signing identity (${HASH})"
    else
      say "couldn't remove the \"${IDENTITY}\" identity; delete it in Keychain Access."
      break
    fi
    [ -z "$DRY_RUN" ] || break
  done
  say "done${DRY_RUN:+ (dry run: nothing was removed)}. Grover is gone from this Mac."
}

usage() {
  cat <<EOF
Install, update or uninstall the Grover desktop app (Grover.app) on this Mac.

  ${INSTALL_CMD}
  ${INSTALL_CMD} -s -- [options]

  It downloads the release from github.com/${REPO} with curl and checks its SHA-256.

  --uninstall         remove Grover, its texts login item, permissions, settings, Keychain items
                      and the "${IDENTITY}" signing identity
  --dir <folder>      install in (or uninstall from) a folder other than /Applications
  --version <vX.Y.Z>  a given release instead of the latest
  --dry-run           with --uninstall: say what would be removed, remove nothing
EOF
}

main() {
  parse_args "$@"
  if [ "$MODE" = "help" ]; then
    usage
    return 0
  fi
  require_mac
  WORK="$(mktemp -d "${TMPDIR:-/tmp}/grover-install.XXXXXX")"
  trap 'rm -rf "${WORK:?}"' EXIT
  # dash and some shells skip the EXIT trap when a signal ends them: exit, so it runs (no key left).
  trap 'exit 130' INT TERM HUP
  if [ "$MODE" = "uninstall" ]; then
    uninstall_app
  else
    install_app
  fi
}

# Everything above only defines; this line runs it, so a download cut short runs nothing.
[ -n "${GROVER_INSTALL_LIB:-}" ] || main "$@"
