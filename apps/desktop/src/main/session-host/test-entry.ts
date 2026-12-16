import type { NudgeChange } from '@grover/agent-session'
import type { CoreClock, PtyProcess, PtySource } from '@grover/session-host'
import { runHostProgram } from './host-program'
import { NodePtySource } from './node-pty-source'
import type { HostSide, MainToHost } from './protocol'

// Tests only: the host program as `local-host.rules.spec.ts` runs it, in a child process of its own
// (bundled by `testing.ts`, forked with Node's IPC in place of Electron's utilityProcess), over
// real node-pty, with the kit's levers: the idle signal, a clock the spec moves, and what was
// typed into the PTY. Never bundled into the app (scripts/bundle.cjs names its entries).

/** A clock the spec moves by hand: `advance` runs each timer that falls due, in order. */
class LeverClock implements CoreClock {
  private t = 0
  private seq = 0
  private timers: { at: number; id: number; run: () => void }[] = []

  now(): number {
    return this.t
  }

  after(ms: number, run: () => void): () => void {
    const id = ++this.seq
    this.timers.push({ at: this.t + ms, id, run })
    return () => {
      this.timers = this.timers.filter((x) => x.id !== id)
    }
  }

  advance(ms: number): void {
    const end = this.t + ms
    for (;;) {
      const due = this.timers
        .filter((x) => x.at <= end)
        .sort((a, b) => a.at - b.at || a.id - b.id)[0]
      if (!due) break
      this.timers = this.timers.filter((x) => x !== due)
      this.t = due.at
      due.run()
    }
    this.t = end
  }
}

/** The placeholder nudge text the kit reads back (tests only; P3 is the host's approved text). */
export const testNudgeText = (c: NudgeChange): string => `[nudge ${c.messages} ${c.clicks}]`

const dec = new TextDecoder()
const clock = new LeverClock()
const written: string[] = []
const pty = new NodePtySource()
const source: PtySource = {
  async spawn(spec): Promise<PtyProcess & { readonly pid: number }> {
    const p = await pty.spawn(spec)
    const pause = p.pause?.bind(p)
    const resume = p.resume?.bind(p)
    return {
      // The agent's group leader, as the production host hands main.
      pid: p.pid,
      onData: (l) => p.onData(l),
      write: (bytes) => {
        written.push(dec.decode(bytes))
        p.write(bytes)
      },
      resize: (size) => p.resize(size),
      exited: p.exited,
      kill: () => p.kill(),
      ...(pause && resume ? { pause, resume } : {}),
    }
  },
}

const port: HostSide = {
  post: (m) => void process.send?.(m),
  onMessage(fn) {
    const l = (m: unknown): void => fn(m as MainToHost)
    process.on('message', l)
    return () => void process.off('message', l)
  },
}

runHostProgram({
  port,
  source,
  clock,
  formatNudge: testNudgeText,
  levers(lever, core, session) {
    switch (lever.lever) {
      case 'idle':
        core.signalIdle(session)
        return null
      case 'advance':
        clock.advance(lever.ms)
        return null
      case 'written':
        return written.join('')
    }
  },
})
