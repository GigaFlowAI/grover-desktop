import { HostRefused, type Role, type TabDown } from '@grover/agent-session'
import type { HostAnswers, HostCall, HostOp, HostToMain, MainSide } from './protocol'

// main's end of one session's link to its host process. Calls are
// numbered and answered in order; frames go to their attachment's sink. Frames for an attachment
// whose `attach` hasn't answered yet (the host, mode and size frames and the screen come first)
// are held while an attach is pending, and handed on before the answer; frames for an attachment
// that was detached, or for none this side knows, are dropped.

type Pending = { ok(v: unknown): void; fail(e: Error): void }

/**
 * Detached attachment ids remembered (the oldest goes first). A late frame needs one only while an
 * attach is pending (with none pending every unknown frame is dropped anyway), so a few suffice.
 */
export const DETACHED_KEPT = 64

export class HostLink {
  /** Each live attachment's sink, by attachment id. */
  readonly tabs = new Map<string, (f: TabDown) => void>()
  private readonly early = new Map<string, TabDown[]>()
  private readonly detached = new Set<string>()
  private attaching = 0
  private readonly pending = new Map<number, Pending>()
  private rid = 0
  private closed = false
  private readonly unlisten: () => void

  constructor(
    private readonly port: MainSide,
    /** The agent ended by itself (its tabs already have their exit frame). */
    private readonly onExit: () => void,
  ) {
    this.unlisten = port.onMessage((m) => this.heard(m))
  }

  /** One numbered call; `answered` runs as the answer arrives, before any later message. */
  call<O extends HostOp>(
    call: Extract<HostCall, { op: O }>,
    answered?: (value: HostAnswers[O]) => void,
  ): Promise<HostAnswers[O]> {
    if (this.closed) return Promise.reject(new HostRefused('ended'))
    const rid = ++this.rid
    return new Promise<HostAnswers[O]>((ok, fail) => {
      const done = (v: unknown): void => {
        answered?.(v as HostAnswers[O])
        ok(v as HostAnswers[O])
      }
      this.pending.set(rid, { ok: done, fail })
      try {
        this.port.post({ t: 'call', rid, call })
      } catch {
        this.pending.delete(rid)
        fail(new HostRefused('ended'))
      }
    })
  }

  /** Attaches `sink`: the frames that came before the answer first, then live ones. */
  async attach(role: Role, sink: (f: TabDown) => void): Promise<string> {
    this.attaching++
    try {
      const { id } = await this.call({ op: 'attach', role }, (v) => {
        const held = this.early.get(v.id) ?? []
        this.early.delete(v.id)
        for (const f of held) sink(f)
        this.detached.delete(v.id)
        this.tabs.set(v.id, sink)
      })
      return id
    } finally {
      this.attaching--
      if (this.attaching === 0) this.early.clear()
    }
  }

  /** Stops handing frames to an attachment; false when it wasn't attached. */
  detach(id: string): boolean {
    if (!this.tabs.delete(id)) return false
    this.detached.add(id)
    if (this.detached.size > DETACHED_KEPT)
      this.detached.delete(this.detached.values().next().value ?? '')
    return true
  }

  /** How many detached ids are remembered (at most DETACHED_KEPT). */
  get detachedCount(): number {
    return this.detached.size
  }

  /** Tells every attachment the session is over. */
  exitTabs(code: number | null): void {
    for (const tab of this.tabs.values()) tab({ kind: 'text', frame: { type: 'exit', code } })
  }

  /** No more calls or frames: every waiting call hears `ended`. */
  close(): void {
    this.closed = true
    this.unlisten()
    this.tabs.clear()
    this.early.clear()
    this.detached.clear()
    for (const p of this.pending.values()) p.fail(new HostRefused('ended'))
    this.pending.clear()
  }

  private heard(m: HostToMain): void {
    if (this.closed) return
    switch (m.t) {
      case 'reply': {
        const p = this.pending.get(m.rid)
        if (!p) return
        this.pending.delete(m.rid)
        if (m.ok) p.ok(m.value)
        else p.fail(m.code === 'failed' ? new Error('host failure') : new HostRefused(m.code))
        return
      }
      case 'frame': {
        const sink = this.tabs.get(m.attachment)
        if (sink) return void sink(m.frame)
        if (this.detached.has(m.attachment) || this.attaching === 0) return
        const held = this.early.get(m.attachment)
        if (held) held.push(m.frame)
        else this.early.set(m.attachment, [m.frame])
        return
      }
      case 'exit':
        this.onExit()
        return
    }
  }
}
