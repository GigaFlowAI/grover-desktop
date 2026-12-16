import { SerializeAddon } from '@xterm/addon-serialize'
// @xterm/headless's package.json names a "module" entry (lib/xterm.mjs) that the package doesn't
// ship. This package compiles to CommonJS with node module resolution, so it loads "main"
// (lib-headless), which is there; a bundler that prefers "module" must be pointed at "main".
import { Terminal } from '@xterm/headless'
import { SESSION_LIMITS, type TermSize } from '@grover/agent-session'
import { scrollbackRows } from './core-parts'

// The host core's terminal: a headless xterm that parses every byte the agent prints, the
// serializer that turns it back into bytes, the mouse encoding the serializer doesn't restore, and
// a count of the bytes still waiting for the parser (the core's backpressure). Nothing here logs.

const enc = new TextEncoder()
const byteLength = (text: string): number => enc.encode(text).length
/** A full reset: a viewer's screen starts from nothing. */
const RESET = '\x1bc'
/** Rows the replay's size is estimated from. */
const ESTIMATE_ROWS = 1_000

export interface ScreenEvents {
  /** The terminal answers a query (cursor position, device attributes). */
  reply(data: string): void
  /** The parser's backlog fell to `low` or under. */
  drained(): void
}

export class Screen {
  private readonly term: Terminal
  private readonly serializer = new SerializeAddon()
  /** The DECSET 1006 / 1016 the agent asked for (the last one wins), or ''. */
  private mouse = ''
  private queued = 0
  private cache: string | null = null
  private disposed = false
  private readonly waits = new Set<() => void>()

  constructor(
    size: TermSize,
    private readonly low: number,
    private readonly on: ScreenEvents,
  ) {
    this.term = new Terminal({
      cols: size.cols,
      rows: size.rows,
      scrollback: scrollbackRows(size.cols),
      allowProposedApi: true,
      logLevel: 'off',
    })
    this.term.loadAddon(this.serializer)
    // The serializer restores mouse tracking (1000 / 1002 / 1003) but not its encoding. The parser
    // sees each DECSET whole, however the PTY split it; returning false lets xterm handle it too.
    const decset = (set: boolean) => (params: (number | number[])[]) => {
      for (const p of params) if (p === 1006 || p === 1016) this.mouse = set ? `\x1b[?${p}h` : ''
      return false
    }
    this.term.parser.registerCsiHandler({ prefix: '?', final: 'h' }, decset(true))
    this.term.parser.registerCsiHandler({ prefix: '?', final: 'l' }, decset(false))
    this.term.parser.registerEscHandler({ final: 'c' }, () => ((this.mouse = ''), false))
    this.term.onData((data) => this.on.reply(data))
  }

  /** Bytes written and not parsed yet. */
  get backlog(): number {
    return this.queued
  }

  write(bytes: Uint8Array): void {
    if (this.disposed) return
    this.cache = null
    this.queued += bytes.length
    const parsed = () => {
      this.queued -= bytes.length
      if (this.queued <= this.low) this.on.drained()
    }
    try {
      this.term.write(bytes, parsed)
    } catch {
      parsed()
    }
  }

  resize(size: TermSize): void {
    if (this.disposed) return
    this.cache = null
    // The scrollback follows the width (a cell budget): a wider terminal keeps fewer lines.
    const lines = scrollbackRows(size.cols)
    if (lines !== this.term.options.scrollback) this.term.options.scrollback = lines
    this.term.resize(size.cols, size.rows)
  }

  /** Scrollback lines kept at the current width. */
  get scrollback(): number {
    return this.term.options.scrollback ?? 0
  }

  /**
   * Runs `read` once every byte written so far is parsed, before any later byte is; false (and
   * `read` not run) when the screen is disposed first.
   */
  parsed(read: () => void): Promise<boolean> {
    if (this.disposed) return Promise.resolve(false)
    return new Promise((done) => {
      const abort = () => {
        this.waits.delete(abort)
        done(false)
      }
      this.waits.add(abort)
      const run = () => {
        if (this.disposed || !this.waits.delete(abort)) return
        try {
          read()
        } catch {
          // The core isolates every tab's sink; a throw here must not reach the parser's loop.
        }
        done(true)
      }
      try {
        this.term.write('', run)
      } catch {
        abort()
      }
    })
  }

  /** The owner's screen: screen and scrollback, the newest rows within the replay limit. */
  full(): string {
    this.cache ??= this.capped(SESSION_LIMITS.replayBytes - byteLength(this.mouse)) + this.mouse
    return this.cache
  }

  /** A viewer's screen: a full reset, then the visible screen only (never the scrollback). */
  visible(): string {
    return RESET + this.serializer.serialize({ scrollback: 0 }) + this.mouse
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const abort of [...this.waits]) abort()
    this.term.dispose()
  }

  /** Estimates the rows that fit from the newest ones, then corrects once if it overshot. */
  private capped(max: number): string {
    const rows = this.term.rows
    const kept = this.term.buffer.active.length
    const sample = Math.min(ESTIMATE_ROWS, kept)
    const probe = this.serializer.serialize({ scrollback: Math.max(0, sample - rows) })
    const probeBytes = byteLength(probe)
    if (sample === kept && probeBytes <= max) return probe
    const perRow = Math.max(1, probeBytes / Math.max(1, sample))
    let lines = Math.max(0, Math.min(this.scrollback, Math.floor((max * 0.95) / perRow) - rows))
    let out = this.serializer.serialize({ scrollback: lines })
    let bytes = byteLength(out)
    if (bytes > max && lines > 0) {
      lines = Math.floor(lines * (max / bytes) * 0.9)
      out = this.serializer.serialize({ scrollback: lines })
      bytes = byteLength(out)
    }
    return bytes <= max ? out : ''
  }
}
