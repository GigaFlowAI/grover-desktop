import {
  COLS,
  ROWS,
  SESSION_LIMITS,
  type AdapterCapabilities,
  type HostInfo,
  type NudgeChange,
  type TermSize,
} from '@grover/agent-session'
import type { PtySource, PtySpawn } from './contracts/pty-source'
import type { PtyExit } from './contracts/sandbox-provider'

// The host core's small pure parts (core.ts is the engine, core-screen.ts its terminal): its clock
// and limits, the size bounds, the exit code, how a nudge is typed, what the owner's bytes are, and
// how a throw becomes a rejection. Like the core, nothing here logs, writes a file or puts a session
// byte in an error.

/** Time, injected so specs move it by hand. */
export interface CoreClock {
  now(): number
  /** Runs `run` after `ms`; returns its cancel. */
  after(ms: number, run: () => void): () => void
}

export const systemClock: CoreClock = {
  now: () => Date.now(),
  after: (ms, run) => {
    const t = setTimeout(run, ms)
    t.unref?.()
    return () => clearTimeout(t)
  },
}

/** How long the owner's size changes are coalesced: the first applies at once, the last after. */
export const RESIZE_MS = 50
/** How long `stop` waits for the PTY to exit before it ends the session anyway. */
export const STOP_WAIT_MS = 5_000
/** Unparsed bytes past which the source is paused (or its output dropped); 1/8 of it resumes. */
export const PARSE_HIGH_BYTES = 8 * 1024 * 1024
/** Ended session ids remembered, so a late call hears `ended` rather than `no-session`. */
export const ENDED_KEPT = 1_000
/**
 * The scrollback's budget in cells, so a wide terminal keeps fewer lines: a cell costs the same at
 * any width, and 50 000 lines at 200 columns held about 350 MB in the host.
 */
export const SCROLLBACK_CELLS = 2_500_000

/** Scrollback lines at a width: the cell budget over the columns, never past the contract's limit. */
export const scrollbackRows = (cols: number): number =>
  Math.min(SESSION_LIMITS.scrollbackLines, Math.floor(SCROLLBACK_CELLS / Math.max(1, cols)))

export interface HostCoreOptions {
  readonly source: PtySource
  readonly clock?: CoreClock
  /** The parser's high watermark (default `PARSE_HIGH_BYTES`). */
  readonly parseHighBytes?: number
}

export interface CoreSessionSpec {
  readonly spawn: PtySpawn
  /** What the `host` frame says, first on every attachment. */
  readonly info: HostInfo
  /** From the adapter's capabilities: its idle signal, and how long a quiet output means idle. */
  readonly idle: AdapterCapabilities['idle']
  readonly nudgeInput: AdapterCapabilities['nudgeInput']
  /** The nudge's text from its counts; the host supplies it, the core types it inert. */
  readonly formatNudge: (change: NudgeChange) => string
  /** The agent ended by itself (never called after `stop`); null when the PTY was lost. */
  readonly onExit?: (code: number | null) => void
}

export const clamp = (size: TermSize): TermSize => ({
  cols: Math.min(COLS.max, Math.max(COLS.min, Math.round(size.cols))),
  rows: Math.min(ROWS.max, Math.max(ROWS.min, Math.round(size.rows))),
})

export const exitCode = (e: PtyExit): number | null => (e.how === 'exit' ? e.code : null)

const PASTE_START = '\x1b[200~'
const PASTE_END = '\x1b[201~'

/**
 * What the PTY is typed for a nudge: a bracketed paste then Enter, or the text then Enter. Newlines
 * fold to spaces and every other C0 or C1 control (ESC included) is stripped first, so nothing in
 * the text can end the paste, move the cursor or press Enter early.
 */
export function typedNudge(input: AdapterCapabilities['nudgeInput'], text: string): string {
  const inert = text.replace(/[\r\n]+/g, ' ').replace(CONTROLS, '')
  return input === 'bracketed-paste' ? `${PASTE_START}${inert}${PASTE_END}\r` : `${inert}\r`
}

/* eslint-disable no-control-regex -- these patterns match terminal control sequences on purpose */
/**
 * Replies the owner's terminal sends on its own, never keys: cursor position, device attributes,
 * focus in and out, and mouse reports (SGR and X10).
 */
const REPLIES =
  /\x1b\[\d+;\d+R|\x1b\[[?>][\d;]*c|\x1b\[[IO]|\x1b\[<\d+;\d+;\d+[Mm]|\x1b\[M[\s\S]{3}/g
/** Every C0 and C1 control character, ESC included. */
const CONTROLS = /[\x00-\x1f\x7f-\x9f]/g
/* eslint-enable no-control-regex */
const latin1 = new TextDecoder('latin1')

export interface InputKind {
  /** Bytes the owner typed (anything left once the replies are removed). */
  readonly keystroke: boolean
  /** A carriage return outside a bracketed paste: the line is sent. */
  readonly enter: boolean
  /** A bracketed paste is still open at the end of these bytes. */
  readonly inPaste: boolean
}

/** What one write from the owner's tab is, given whether a bracketed paste was open before it. */
export function classifyInput(bytes: Uint8Array, inPaste: boolean): InputKind {
  const keys = latin1.decode(bytes).replace(REPLIES, '')
  let paste = inPaste
  let enter = false
  for (let i = 0; i < keys.length; i++) {
    if (keys.startsWith(PASTE_START, i)) {
      paste = true
      i += PASTE_START.length - 1
    } else if (keys.startsWith(PASTE_END, i)) {
      paste = false
      i += PASTE_END.length - 1
    } else if (keys[i] === '\r' && !paste) enter = true
  }
  return { keystroke: keys.length > 0, enter, inPaste: paste }
}

/** A throw becomes the promise's rejection, as an async host's would. */
export function settle<T>(f: () => T): Promise<T> {
  try {
    return Promise.resolve(f())
  } catch (e) {
    return Promise.reject(e instanceof Error ? e : new Error('host core failure'))
  }
}
