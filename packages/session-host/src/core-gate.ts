import { SESSION_LIMITS, type NudgeChange } from '@grover/agent-session'
import { classifyInput, type CoreClock } from './core-parts'

// The host core's idle gate and nudge hold, one per session: the agent is idle when the adapter
// signals it, or when it has printed nothing for quietMs since it was last busy (given a line, or
// printing). A nudge waits as one pending change (counts add up) until the agent is idle and the
// owner hasn't typed for 5 s; then `type` is called with it. Nothing here logs.

export class NudgeGate {
  private idle = false
  private on = true
  private lastKey = Number.NEGATIVE_INFINITY
  private inPaste = false
  private pending: NudgeChange | null = null
  private cancelQuiet: (() => void) | null = null
  private cancelHold: (() => void) | null = null
  private closed = false

  constructor(
    private readonly clock: CoreClock,
    private readonly quietMs: number,
    private readonly type: (change: NudgeChange) => void,
  ) {}

  get nudges(): boolean {
    return this.on
  }

  /** The agent printed: while it is busy, the quiet countdown starts again. */
  output(): void {
    if (!this.idle) this.quiet()
  }

  /**
   * The owner's bytes: a keystroke (not a terminal reply) restarts the typing hold; Enter outside
   * a bracketed paste makes the agent busy.
   */
  input(bytes: Uint8Array): void {
    const k = classifyInput(bytes, this.inPaste)
    this.inPaste = k.inPaste
    if (k.keystroke) this.lastKey = this.clock.now()
    if (k.enter) this.busy()
  }

  /** The agent was given a line (the owner's Enter, or a nudge): busy until it signals or goes quiet. */
  busy(): void {
    this.idle = false
    this.quiet()
  }

  /** The adapter's idle signal, or quietMs of silence. */
  signalIdle(): void {
    if (this.closed) return
    this.idle = true
    this.stopQuiet()
    this.deliver()
  }

  nudge(change: NudgeChange): void {
    if (!this.on || this.closed) return
    const p = this.pending
    this.pending = p
      ? { messages: p.messages + change.messages, clicks: p.clicks + change.clicks }
      : change
    this.deliver()
  }

  setOn(on: boolean): void {
    this.on = on
    if (!on) this.dropPending()
  }

  /** The session ended: no timer is left. */
  close(): void {
    this.closed = true
    this.dropPending()
    this.stopQuiet()
  }

  private quiet(): void {
    if (this.closed) return
    this.stopQuiet()
    this.cancelQuiet = this.clock.after(this.quietMs, () => {
      this.cancelQuiet = null
      this.signalIdle()
    })
  }

  private stopQuiet(): void {
    this.cancelQuiet?.()
    this.cancelQuiet = null
  }

  private deliver(): void {
    const change = this.pending
    if (!change || !this.idle || !this.on || this.closed) return
    const wait = this.lastKey + SESSION_LIMITS.holdAfterTypingMs - this.clock.now()
    if (wait > 0) {
      this.cancelHold?.()
      this.cancelHold = this.clock.after(wait, () => {
        this.cancelHold = null
        this.deliver()
      })
      return
    }
    this.pending = null
    this.busy()
    this.type(change)
  }

  private dropPending(): void {
    this.pending = null
    this.cancelHold?.()
    this.cancelHold = null
  }
}
