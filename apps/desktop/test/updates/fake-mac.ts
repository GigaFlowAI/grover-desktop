import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

// a pretend Mac for the real update.sh and
// install.sh: a folder of stand-ins for macOS's own tools (put first on the scripts' PATH), an
// Applications folder and a release. Everything the scripts decide is really run: the download, the
// checksum, the refusals, the swap and what undoes it. What the real tools do is a check on a Mac.
//
// A pretend app is a folder shaped like Grover.app whose Info.plist holds `Key=Value` lines. Files
// in its Contents make it misbehave: `broken` (its signature doesn't verify), `dies` (it quits at
// once when opened), `team` (the Apple team it is signed by).

const ID = 'ai.trygrover.desktop'
const HASH = 'A1'.repeat(20)

const TOOLS: Readonly<Record<string, string>> = {
  uname: 'echo Darwin',
  sw_vers: 'echo 15.1',
  xattr: 'exit 0',
  tccutil: 'echo "tccutil $*" >>"$FAKE_MAC/log"',
  launchctl:
    'echo "launchctl $*" >>"$FAKE_MAC/log"; while [ -e "$FAKE_MAC/held-launchctl" ]; do sleep 0.1; done',
  spctl: 'echo "$5: accepted"; echo "source=Notarized Developer ID"',
  ditto: `
[ ! -e "$FAKE_MAC/held-ditto" ] || echo "ditto held" >>"$FAKE_MAC/log"
while [ -e "$FAKE_MAC/held-ditto" ]; do sleep 0.1; done
if [ "$1" = "-x" ]; then mkdir -p "$4" && exec tar -xf "$3" -C "$4"; fi
[ ! -e "$FAKE_MAC/disk-full" ] || exit 1
exec cp -R "$1" "$2"`,
  plutil: `
case "$1" in
  -extract) for file; do :; done; line="$(grep "^$2=" "$file")" || exit 1; printf '%s\\n' "\${line#*=}" ;;
  -replace) grep -v "^$2=" "$5" >"$5.new"; printf '%s=%s\\n' "$2" "$4" >>"$5.new"; mv "$5.new" "$5" ;;
  *) exit 2 ;;
esac`,
  codesign: `
for last; do :; done
case "$1" in
  -dv) if [ -f "$last/Contents/team" ]; then echo "TeamIdentifier=$(cat "$last/Contents/team")" >&2; else echo "TeamIdentifier=not set" >&2; fi ;;
  -d) echo entitlements ;;
  --verify)
    [ ! -e "$last/Contents/broken" ] || exit 1
    # Good until it is in place.
    case "$last" in */Applications/Grover.app) [ ! -e "$last/Contents/broken-in-place" ] || exit 1 ;; esac ;;
  --force) echo "sign $last" >>"$FAKE_MAC/log" ;;
  *) exit 2 ;;
esac`,
  security: `
case "$1" in
  find-identity) [ ! -e "$FAKE_MAC/identity" ] || echo '  1) ${HASH} "Grover Local"' ;;
  find-certificate) exit 1 ;;
  import) exit 0 ;;
  add-trusted-cert) [ ! -e "$FAKE_MAC/password-cancelled" ] || exit 1; touch "$FAKE_MAC/identity" ;;
  delete-identity) rm -f "$FAKE_MAC/identity" ;;
  delete-generic-password)
    [ -e "$FAKE_MAC/part-pairing" ] || exit 1
    rm -f "$FAKE_MAC/part-pairing"; echo "forgot $3" >>"$FAKE_MAC/log" ;;
  *) exit 2 ;;
esac`,
  open: `
echo "open $(grep '^CFBundleShortVersionString=' "$1/Contents/Info.plist" | cut -d= -f2)" >>"$FAKE_MAC/log"
[ ! -e "$FAKE_MAC/open-refused" ] || exit 1
rm -f "$FAKE_MAC/started"
nohup "$1/Contents/MacOS/Grover" >/dev/null 2>&1 &
# As macOS's does, it returns once the app has started, however busy the machine is.
n=0
until [ -e "$FAKE_MAC/started" ] || [ "$n" -ge 100 ]; do sleep 0.1; n=$((n + 1)); done`,
}

/** The pretend app's program: says its version is up, then runs for a while. */
const PROGRAM = `#!/bin/sh
: >"$FAKE_MAC/started"
here="$(cd "$(dirname "$0")/.." && pwd)"
[ ! -e "$here/dies" ] || exit 1
[ ! -e "$here/silent" ] || { sleep 25; exit; }
grep '^CFBundleShortVersionString=' "$here/Info.plist" | cut -d= -f2 >"\${FAKE_STATE:-$FAKE_MAC/state}/opened"
sleep 8
`

export interface PretendApp {
  readonly version: string
  /** Files to put in its Contents: `broken`, `dies`, `silent`, `broken-in-place`. */
  readonly marks?: readonly string[]
  readonly team?: string
  readonly bundleId?: string
}

export interface FakeMac {
  readonly root: string
  readonly applications: string
  readonly app: string
  readonly state: string
  /** The folder the real scripts run from. */
  readonly scripts: string
  readonly release: string
  /** What the scripts are started with, on top of their clean environment. */
  readonly env: Readonly<Record<string, string>>
  install(app: PretendApp): void
  /** Publishes an app as the release's zip and checksum. */
  publish(app: PretendApp): void
  mark(name: string): void
  unmark(name: string): void
  /** The version in the Applications folder; null when there is no app. */
  installed(): string | null
  /** Everything in the Applications folder, hidden files too. */
  files(): string[]
  log(): string[]
  close(): void
}

const bundle = (at: string, a: PretendApp): void => {
  const put = (path: string, text: string, mode = 0o644): void => {
    mkdirSync(dirname(join(at, path)), { recursive: true })
    writeFileSync(join(at, path), text)
    chmodSync(join(at, path), mode)
  }
  const part = 'Contents/Library/LoginItems/Grover.app/Contents'
  put(
    'Contents/Info.plist',
    `CFBundleIdentifier=${a.bundleId ?? ID}\nCFBundleShortVersionString=${a.version}\n`,
  )
  put('Contents/MacOS/Grover', PROGRAM, 0o755)
  put('Contents/Resources/listener-check.node', 'x')
  put(
    `${part}/Info.plist`,
    `CFBundleIdentifier=${ID}.messages\n${a.team ? `GroverTeamID=${a.team}\n` : ''}`,
  )
  put(`${part}/MacOS/node`, 'x', 0o755)
  put(`${part}/MacOS/Grover`, 'x', 0o755)
  if (a.team) put('Contents/team', a.team)
  for (const m of a.marks ?? []) put(`Contents/${m}`, '')
}

/**
 * `pin`: the Apple team the installer takes. None by default, as in the installers published
 * before the first signed release, so a pretend "Grover Local" release installs; 'shipped' keeps the
 * team in the source.
 */
export function fakeMac(pin: '' | 'shipped' = ''): FakeMac {
  const root = mkdtempSync(join(tmpdir(), 'grover-fake-mac-'))
  const at = (...p: string[]): string => join(root, ...p)
  for (const d of ['bin', 'Applications', 'state', 'release', 'scripts', 'home', 'tmp'])
    mkdirSync(at(d))
  for (const [name, body] of Object.entries(TOOLS)) {
    writeFileSync(at('bin', name), `#!/bin/sh\n${body.trim()}\n`)
    chmodSync(at('bin', name), 0o755)
  }
  for (const f of ['update.sh', 'install.sh'])
    cpSync(join(__dirname, '..', '..', 'scripts', f), at('scripts', f))
  if (pin === '') {
    const installer = readFileSync(at('scripts', 'install.sh'), 'utf8')
    writeFileSync(at('scripts', 'install.sh'), installer.replace(/^TEAM_PIN=".*"$/m, 'TEAM_PIN=""'))
  }
  writeFileSync(at('identity'), '')
  const app = at('Applications', 'Grover.app')
  return {
    root,
    applications: at('Applications'),
    app,
    state: at('state'),
    scripts: at('scripts'),
    release: at('release'),
    env: {
      PATH: `${at('bin')}:/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: at('home'),
      TMPDIR: at('tmp'),
      FAKE_MAC: root,
      GROVER_INSTALL_BASE: `file://${at('release')}`,
      GROVER_UPDATE_WAIT: '6',
    },
    install(a) {
      rmSync(app, { recursive: true, force: true })
      bundle(app, a)
    },
    publish(a) {
      const dir = mkdtempSync(at('tmp', 'zip-'))
      bundle(join(dir, 'Grover.app'), a)
      const zip = at('release', 'Grover-mac.zip')
      execFileSync('tar', ['-cf', zip, '-C', dir, 'Grover.app'])
      rmSync(dir, { recursive: true })
      const sum = createHash('sha256').update(readFileSync(zip)).digest('hex')
      writeFileSync(`${zip}.sha256`, `${sum}  Grover-mac.zip\n`)
    },
    mark: (name) => writeFileSync(at(name), ''),
    unmark: (name) => rmSync(at(name), { force: true }),
    installed() {
      const plist = join(app, 'Contents', 'Info.plist')
      if (!existsSync(plist)) return null
      return /^CFBundleShortVersionString=(.*)$/m.exec(readFileSync(plist, 'utf8'))?.[1] ?? null
    },
    files: () => readdirSync(at('Applications')).sort(),
    log: () => (existsSync(at('log')) ? readFileSync(at('log'), 'utf8').trim().split('\n') : []),
    // Tried again: a pretend app that was opened last may still be writing its files here.
    close: () => rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }),
  }
}
