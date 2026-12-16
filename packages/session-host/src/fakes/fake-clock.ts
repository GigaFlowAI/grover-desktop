import type { CoreClock } from '../core-parts'

// A clock the specs move by hand (tests only): `advance` runs every timer that falls due, in order,
// at its own time, so the host core's idle and typing holds run without waiting.
export class FakeClock implements CoreClock {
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

  /** Timers set and not yet run or cancelled. */
  pending(): number {
    return this.timers.length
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
