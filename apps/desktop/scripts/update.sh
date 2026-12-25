#!/bin/sh
# Grover's own update, run by the app from inside its bundle (Contents/Resources/update/), never
# fetched and never typed by a person (they use install.sh). It has no install logic of its own:
# downloading, checking, signing and swapping are install.sh's functions, from the copy beside it.
#
#   update.sh stage --dir <folder> --version vX.Y.Z --state <folder>
#       While Grover keeps running: downloads that release, checks it, signs it as install.sh does,
#       and leaves it checked at <dir>/.Grover.app.installing. Changes nothing else.
#   update.sh swap --dir <folder> --version vX.Y.Z --state <folder> --pid <the app's pid>
#       Waits for Grover to quit, checks the staged app again, swaps it in, opens it and waits until
#       it says it has started. Any failure puts the old app back, writes why, and opens it.
#   update.sh move --dir <folder> --state <folder>
#       at an Apple-signed app's first open: if this Mac still has the "Grover Local" identity,
#       the app was put over an old install by hand (the dmg, dragged to Applications), so what
#       install.sh does after that move is done here. Once per Mac (<state>/moved).
#
# stdout, for the app (nothing else goes there):
#   step <name>      the part that is running
#   ready <signer>   staged: "same" signer as the installed app, or "new" (the move from "Grover
#                    Local" to Apple's, after which macOS asks for its permissions again)
#   failed <name>    the step that failed
#   moved            move cleared what the old signer left
# <state>/result     swap's last word, read at the next open: "ok X.Y.Z" or "failed <name> X.Y.Z"
# <state>/opened     the new app writes its version there once it has started
#
# For this script's own tests: GROVER_INSTALL_* as in install.sh; GROVER_UPDATE_WAIT, the seconds
# each wait may take. The app starts it with a clean environment, so none is ever set in life.
set -eu

GROVER_INSTALL_LIB=1
# shellcheck source=install.sh
. "$(dirname "$0")/install.sh"

WAIT="${GROVER_UPDATE_WAIT:-60}"
STEP="other"
ASKED=""
SWAPPED=""
DONE=""
LOCKED=""
WORK=""

# In a subshell: once the app that reads stdout has quit, macOS's sh (bash 3.2) keeps what printf
# couldn't write and adds it to the next $(…) or file, which would corrupt every check of the swap.
tell() { (printf '%s\n' "$*") 2>/dev/null || true; }
# install.sh's words go to stderr (the app keeps them in a log); stdout is the app's.
say() { printf '%s\n' "grover: $*" >&2; }
step() {
  STEP="$1"
  tell "step $1"
}

parse_update_args() {
  MODE="${1:-}"
  case "$MODE" in stage | swap | move) shift ;; *) fail "stage, swap or move" ;; esac
  DIR=""
  VERSION=""
  STATE=""
  PID=""
  while [ $# -ge 2 ]; do
    case "$1" in
      --dir) DIR="${2%/}" ;;
      --version) VERSION="$2" ;;
      --state) STATE="${2%/}" ;;
      --pid) PID="$2" ;;
      *) fail "unknown option $1" ;;
    esac
    shift 2
  done
  [ $# -eq 0 ] || fail "$1 needs a value"
  case "$DIR" in /?*) ;; *) fail "--dir needs an absolute folder" ;; esac
  case "$STATE" in /?*) ;; *) fail "--state needs an absolute folder" ;; esac
  if [ "$MODE" != "move" ]; then
    case "$VERSION" in *[!v0-9.]*) fail "--version needs vX.Y.Z" ;; esac
    printf '%s\n' "$VERSION" | grep -Eqx 'v[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}' || fail "--version needs vX.Y.Z"
  fi
  if [ "$MODE" = "swap" ]; then
    case "$PID" in '' | *[!0-9]*) fail "--pid needs a number" ;; esac
  fi
  dest="${DIR}/${APP_NAME}.app"
  stage="${DIR}/.${APP_NAME}.app.installing"
  old="${DIR}/.${APP_NAME}.app.previous"
}

# Is the lock's owner still an update? Its number may belong to another program by now. One that
# hasn't written its number yet has just begun, unless the lock is older than a minute.
lock_held() {
  owner="$(cat "${STATE}/lock/pid" 2>/dev/null)" || owner=""
  case "$owner" in
    '' | *[!0-9]*) [ -z "$(find "${STATE}/lock" -prune -mmin +1 2>/dev/null)" ] ;;
    *) case "$(ps -p "$owner" -o command= 2>/dev/null)" in *update.sh*) ;; *) return 1 ;; esac ;;
  esac
}

# One update at a time: a lock whose owner is gone is taken over.
take_lock() {
  step busy
  if ! mkdir "${STATE}/lock" 2>/dev/null; then
    if lock_held; then fail "another update is running."; fi
    rm -rf "${STATE:?}/lock"
    mkdir "${STATE}/lock" 2>/dev/null || fail "another update is running."
  fi
  LOCKED="1"
  printf '%s\n' "$$" >"${STATE}/lock/pid"
}

version_of() { plutil -extract CFBundleShortVersionString raw -o - "$1/Contents/Info.plist" 2>/dev/null || true; }

# Is the app at $1 whole, Grover, this version, and signed as $kind says? "Grover Local" is checked
# against this Mac's own identity, never a hash the bundle names.
check_app() {
  [ "$(bundle_id_of "$1")" = "$BUNDLE_ID" ] || fail "$1 isn't Grover."
  [ "$(version_of "$1")" = "${VERSION#v}" ] || fail "$1 isn't version ${VERSION#v}."
  case "$kind" in
    signed:*) verify_signed "$1" "${kind#signed:}" ;;
    *)
      HASH="$(find_identity)"
      [ -n "$HASH" ] || fail "\"${IDENTITY}\" isn't in the keychain."
      codesign --verify --deep --strict "$1" || fail "$1 doesn't verify."
      codesign --verify -R="$(pinned_requirement "$BUNDLE_ID" "$HASH")" "$1" ||
        fail "$1 isn't signed with this Mac's certificate."
      ;;
  esac
}

# Never a downgrade, whatever the app said: $VERSION is newer than the installed app's.
check_newer() {
  [ -e "$dest" ] || return 0
  step contents
  printf '%s %s\n' "${VERSION#v}" "$(version_of "$dest")" | awk '{
    split($1, a, "."); split($2, b, ".")
    for (i = 1; i <= 3; i++) if (a[i] + 0 != b[i] + 0) exit !(a[i] + 0 > b[i] + 0)
    exit 1
  }' || fail "${VERSION#v} isn't newer than the installed Grover."
}

# Does the installed app carry another signer than the staged one? Then macOS asks for its
# permissions again: the move to Apple's, or a "Grover Local" identity that was lost and made anew.
new_signer() {
  if is_migration "$was" "$kind"; then return 0; fi
  [ "$kind" = "local" ] && [ -e "$dest" ] || return 1
  ! codesign --verify -R="$(pinned_requirement "$BUNDLE_ID" "$HASH")" "$dest" 2>/dev/null
}

stage_update() {
  require_mac
  WORK="$(mktemp -d "${TMPDIR:-/tmp}/grover-update.XXXXXX")"
  prepare_app
  step contents
  [ "$(version_of "$app")" = "${VERSION#v}" ] || fail "the download isn't version ${VERSION#v}."
  check_dest
  check_newer
  step copy
  rm -rf "${stage:?}"
  ditto "$app" "$stage" || fail "could not copy Grover to ${DIR}."
  step contents
  check_app "$stage"
  if new_signer; then tell "ready new"; else tell "ready same"; fi
}

# Waits up to $WAIT seconds for "$@" to be true.
wait_for() {
  n=0
  until "$@"; do
    [ "$n" -lt "$WAIT" ] || return 1
    sleep 1
    n=$((n + 1))
  done
}
has_quit() { ! kill -0 "$PID" 2>/dev/null && ! app_running "$dest"; }
has_opened() { [ "$(cat "${STATE}/opened" 2>/dev/null)" = "${VERSION#v}" ]; }
# The new app says it has started, or is at least still running when the wait ends. Not running
# after a third of the wait (macOS checks a new app before its first start), it is not coming.
new_app_runs() {
  n=0
  until has_opened; do
    if [ "$n" -ge $((WAIT / 3)) ] && ! app_running "$dest"; then return 1; fi
    [ "$n" -lt "$WAIT" ] || return 0
    sleep 1
    n=$((n + 1))
  done
}

restart_part() { launchctl kickstart -k "gui/$(id -u)/${PART_ID}" >/dev/null 2>&1 || true; }

# Open for someone else signed in to this Mac: it would never quit, so ours isn't asked to.
open_for_another() {
  me="$(id -u)"
  ps -axo uid=,command= | awk -v me="$me" -v app="${dest}/Contents/MacOS/${APP_NAME}" '
    $1 != me && index($0 " ", " " app " ") { found = 1 } END { exit !found }'
}

swap_update() {
  STEP="quit"
  if open_for_another; then fail "Grover is open for another person on this Mac."; fi
  ASKED="1"
  step quit
  wait_for has_quit || fail "Grover is still running."
  # Nobody reads stdout any more.
  exec >/dev/null
  step contents
  kind="$(signer_of "$stage")"
  problem="$(pin_problem "$kind")"
  [ -z "$problem" ] || fail "$problem"
  check_app "$stage"
  check_dest
  check_newer
  step swap
  rm -f "${STATE}/opened"
  # An older run's leftover, never this app (check_dest): gone before restore could take it for ours.
  [ ! -e "$dest" ] || rm -rf "${old:?}"
  # Set first: from here on any end but success puts the old app back (restore says how).
  SWAPPED="1"
  swap_in "$dest" "$stage" "$old" || fail "could not put the new Grover in ${DIR}."
  check_app "$dest"
  touch "$dest"
  if is_migration "$was" "$kind"; then stop_old_part; else restart_part; fi
  step open
  open_app || fail "the new Grover did not open."
  new_app_runs || fail "the new Grover closed before it started."
  settle
}

# The new app runs: it stays.
settle() {
  DONE="1"
  SWAPPED=""
  printf 'ok %s\n' "${VERSION#v}" >"${STATE}/result"
  # Only now that the new app runs: the old one goes, and with a new signer the old one's grants.
  rm -rf "${old:?}" || true
  if is_migration "$was" "$kind"; then clear_old_signer; fi
}

# marked first, so the grants are reset at most once per Mac, whatever happens after: a second
# reset would take away what the person has given the Apple-signed app since.
clear_old_signer() {
  touch "${STATE}/moved" || return 0
  migrate_from_local || true
}

# the app is already in place and running; nothing here touches it.
move_signer() {
  step signer
  [ ! -e "${STATE}/moved" ] || return 0
  case "$(signer_of "$dest")" in signed:*) ;; *) return 0 ;; esac
  if [ -z "$(security find-identity -p codesigning "$(keychain)" | identity_hash_in "$IDENTITY")" ]; then
    # Never was "Grover Local" here, or install.sh has moved it.
    touch "${STATE}/moved"
    return 0
  fi
  stop_old_part
  clear_old_signer
  tell moved
}

# Puts the old app back when the swap began and didn't end well, or an earlier run left no app in its
# place. With no old copy aside, the app in place is still the old one (the first rename never
# happened, or swap_in undid it).
restore() {
  [ -e "$old" ] || return 0
  [ -n "$SWAPPED" ] || [ ! -e "$dest" ] || return 0
  say "putting the old Grover back."
  swap_back "$dest" "$old" "$stage" || return 1
  restart_part
}

# Stopped while waiting to hear from the new app: one that is up is never taken away.
new_app_up() {
  [ -n "$SWAPPED" ] && [ "$STEP" = "open" ] || return 1
  for _ in 1 2 3; do
    if has_opened || app_running "$dest"; then return 0; fi
    sleep 1
  done
  return 1
}

# Tried twice: right after a swap or a quit, macOS may not be ready to open it. An app that is still
# running only comes to the front.
open_app() { open "$dest" || { sleep 2; open "$dest"; }; }

finish() {
  code=$?
  trap '' INT TERM HUP
  trap - EXIT
  set +e
  if [ "$code" -ne 0 ] && [ -z "$DONE" ] && new_app_up; then
    settle
    code=0
  fi
  if [ "$code" -ne 0 ] && [ -z "$DONE" ]; then
    if [ "$MODE" = "swap" ] && [ -n "$LOCKED" ]; then
      restore || say "the old Grover could not be put back; it is at ${old}."
      # Written before the old app opens, which reads it.
      printf 'failed %s %s\n' "$STEP" "${VERSION#v}" >"${STATE}/result"
      # Whatever failed, Grover is open again, once it was asked to quit. Not asked whether it
      # still runs: a number used again, or someone else's Grover, would leave this person without.
      [ -z "$ASKED" ] || open_app
    fi
    tell "failed $STEP"
  fi
  [ -z "$WORK" ] || rm -rf "${WORK:?}"
  # A copy that didn't make it is not left hidden beside the app.
  if [ "$code" -ne 0 ] && [ -z "$DONE" ] && [ -n "$LOCKED" ]; then rm -rf "${stage:?}"; fi
  [ -z "$LOCKED" ] || rm -rf "${STATE:?}/lock"
  exit "$code"
}

update_main() {
  parse_update_args "$@"
  trap finish EXIT
  trap 'exit 130' INT TERM HUP
  # The app that reads stdout quits in the middle of a swap: a write after that must not end this.
  trap '' PIPE
  mkdir -p "$STATE"
  chmod 700 "$STATE"
  take_lock
  case "$MODE" in swap) swap_update ;; move) move_signer ;; *) stage_update ;; esac
}

# Everything above only defines; the whole script is read before this runs, because the swap moves
# the bundle it is in.
[ -n "${GROVER_UPDATE_LIB:-}" ] || { update_main "$@"; exit; }
