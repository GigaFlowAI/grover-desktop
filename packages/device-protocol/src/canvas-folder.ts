import ignore, { type Ignore } from 'ignore'

// the one rule for what a channel sees of a coding
// session's folder, on every host. A session works in `~/.grover/sessions/<id>/` of the host's user
// (the agent's home on a cloud box, the person's on a Mac); the channel sees only its `canvas/`
// subfolder, and of that no dotfile or dot-folder, no `node_modules`, no symlink and nothing the
// folder's `.gitignore` files exclude. The cloud box's reader (the API's Files tab) and the Mac's
// folder capability (the desktop) both list with `canvasEntries` and refuse a read it would drop.
// Pure functions of plain data: the host lists the folder and reads its `.gitignore` files itself.
// `.gitignore` matching is the `ignore` package's (git's own rules), never a hand-written parser.

/** the sessions' home under the host user's home: `~/.grover/sessions/<id>/`. */
export const SESSIONS_HOME = '.grover/sessions'
/** the session's served subfolder, the only part a channel sees. */
export const CANVAS_FOLDER = 'canvas'

/** The longest path shown, in characters. */
export const CANVAS_PATH_MAX = 300
/** The most bytes of one `.gitignore` a host reads; a longer one hides its whole folder. */
export const CANVAS_GITIGNORE_MAX_BYTES = 64 * 1024
/** Folder names never listed or read into (the app's installed packages). */
export const CANVAS_HIDDEN_NAMES: readonly string[] = ['node_modules']

/**
 * A path inside `canvas/`, in its one spelling (`a/b.txt`), or null. Absolute paths, `..`, `.`,
 * empty parts, backslashes, control characters and NUL are refused, as is any part that starts with
 * a dot (`.git`, `.env`, `.claude`) or is a hidden name in any case.
 */
export function canvasPath(raw: string): string | null {
  if (raw.length === 0 || raw.length > CANVAS_PATH_MAX) return null
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return null
  if (raw.startsWith('/')) return null
  const parts = raw.split('/')
  if (parts.some((p) => p === '' || p === '.' || p === '..')) return null
  // A Mac's disk ignores case by default, so `Node_Modules` is `node_modules` there.
  if (parts.some((p) => p.startsWith('.') || CANVAS_HIDDEN_NAMES.includes(p.toLowerCase())))
    return null
  return parts.join('/')
}

/**
 * One `.gitignore` as a host read it: `dir` is its folder relative to `canvas/` (`''` for
 * `canvas/.gitignore` itself); `text` is null when it could not be read whole (too big,
 * unreadable), which hides everything under `dir` (fails closed).
 */
export interface GitignoreFile {
  readonly dir: string
  readonly text: string | null
}

interface Rules {
  readonly dir: string
  /**
   * The file read case-sensitively (git on Linux) and case-insensitively (git on a Mac); null:
   * everything under `dir` is hidden.
   */
  readonly ig: readonly [Ignore, Ignore] | null
}

/** The matcher `ignored` reads: each `.gitignore`, shallowest first. */
export interface GitignoreRules {
  readonly rules: readonly Rules[]
}

/**
 * The `.gitignore` files of a `canvas/` folder as one matcher. A file whose `dir` is not a path
 * `canvasPath` accepts (nor `''`) is dropped: no listed folder could reach it.
 */
export function gitignoreRules(files: readonly GitignoreFile[]): GitignoreRules {
  const rules: Rules[] = []
  for (const f of files) {
    if (f.dir !== '' && canvasPath(f.dir) !== f.dir) continue
    const tooBig =
      f.text === null || new TextEncoder().encode(f.text).byteLength > CANVAS_GITIGNORE_MAX_BYTES
    const text = f.text ?? ''
    rules.push({
      dir: f.dir,
      ig: tooBig
        ? null
        : [ignore({ ignorecase: false }).add(text), ignore({ ignorecase: true }).add(text)],
    })
  }
  rules.sort((a, b) => depth(a.dir) - depth(b.dir) || (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0))
  return { rules }
}

const depth = (dir: string): number => (dir === '' ? 0 : dir.split('/').length)

/** `path` relative to `dir`, or null when it is not below it. */
function below(dir: string, path: string): string | null {
  if (dir === '') return path
  return path.startsWith(`${dir}/`) ? path.slice(dir.length + 1) : null
}

/** Whether the `.gitignore` files exclude `path` itself (git's order: the deepest file decides). */
function excludedHere(m: GitignoreRules, path: string, isDir: boolean, c: 0 | 1): boolean {
  let out = false
  for (const r of m.rules) {
    const rel = below(r.dir, path)
    if (rel === null) continue
    if (r.ig === null) return true
    const t = r.ig[c].test(isDir ? `${rel}/` : rel)
    if (t.ignored) out = true
    else if (t.unignored) out = false
  }
  return out
}

function ignoredAs(m: GitignoreRules, path: string, isDir: boolean, c: 0 | 1): boolean {
  const parts = path.split('/')
  for (let i = 1; i < parts.length; i++)
    if (excludedHere(m, parts.slice(0, i).join('/'), true, c)) return true
  return excludedHere(m, path, isDir, c)
}

/**
 * Whether `path` (a `canvasPath`) is excluded: itself, or any folder above it (git never looks
 * inside an excluded folder, so a `!` rule below one cannot bring a file back). Excluded when git
 * would exclude it either matching case (Linux) or ignoring it (a Mac): a `!` rule only brings a
 * file back when both agree.
 */
export function ignored(m: GitignoreRules, path: string, isDir: boolean): boolean {
  return ignoredAs(m, path, isDir, 0) || ignoredAs(m, path, isDir, 1)
}

/** One entry as a host lists `canvas/`: a path relative to it; a symlink is `link`, never followed. */
export interface CanvasRawEntry {
  readonly path: string
  readonly kind: 'file' | 'dir' | 'link' | 'other'
  readonly size: number | null
}

/**
 * the entries a channel may see of `canvas/`, in the order listed: files and
 * folders only (no link, no device), each at a path `canvasPath` accepts in its one spelling, none
 * the `.gitignore` files exclude.
 */
export function canvasEntries<E extends CanvasRawEntry>(
  raw: readonly E[],
  gitignores: readonly GitignoreFile[],
): E[] {
  const m = gitignoreRules(gitignores)
  return raw.filter(
    (e) =>
      (e.kind === 'file' || e.kind === 'dir') &&
      canvasPath(e.path) === e.path &&
      !ignored(m, e.path, e.kind === 'dir'),
  )
}

/** Whether one file may be read: what `canvasEntries` would list as a file. */
export function canvasReadable(path: string, gitignores: readonly GitignoreFile[]): boolean {
  return canvasPath(path) === path && !ignored(gitignoreRules(gitignores), path, false)
}

/** the largest `canvas/package.json` read for its start script (the box's own bound). */
export const CANVAS_PACKAGE_MAX_BYTES = 1024 * 1024

/**
 * a canvas's start script, by the box's canvas server's own rule (`startScriptOf` in
 * `canvas-server.cjs`), so the box and the API's Mac rule decide alike. `pkg` is the bytes of
 * `canvas/package.json` as the host read it, or null when there is none, it isn't a plain file (a
 * link, a pipe) or it couldn't be read. A file past 1 MiB, bytes that aren't valid JSON (read as
 * UTF-8, a byte-order mark kept, as Node's `readFileSync(…, 'utf8')` does), or no non-blank string
 * `scripts.start`: no start (null). `canvas-start.rules.spec.ts` runs both rules on the same files.
 */
export function canvasStartOf(pkg: Uint8Array | null): string | null {
  if (pkg === null || pkg.byteLength > CANVAS_PACKAGE_MAX_BYTES) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { ignoreBOM: true }).decode(pkg))
  } catch {
    return null
  }
  const scripts =
    parsed !== null && typeof parsed === 'object'
      ? (parsed as { readonly scripts?: unknown }).scripts
      : undefined
  const start =
    scripts !== null && typeof scripts === 'object'
      ? (scripts as { readonly start?: unknown }).start
      : undefined
  return typeof start === 'string' && start.trim() !== '' ? start : null
}
