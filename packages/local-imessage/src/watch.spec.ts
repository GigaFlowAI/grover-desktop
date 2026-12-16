import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FSWatcher, watch as fsWatch } from 'node:fs'
import { encodeNudge, watchChats } from './watch'

// the core's change watch. The timing is tested on a fake
// `fs.watch` and a fake clock; one case runs on a real temp folder. The watch never opens the
// database, and the folder is a spec's own, never the Mac's Messages folder.

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A stand-in for `fs.watch` that a spec fires by hand. */
function fakeWatch() {
  let fire: (event: string, name: string | null) => void = () => undefined
  const closed = { n: 0 }
  const watch = ((_dir: string, _o: unknown, cb: (e: string, n: string | null) => void) => {
    fire = cb
    return { on: () => undefined, close: () => (closed.n += 1) } as unknown as FSWatcher
  }) as unknown as typeof fsWatch
  return { watch, touch: (name: string | null) => fire('change', name), closed }
}

describe('watchChats', () => {
  it('the first touch reports at once; touches inside the minute are counted and reported together, once, when it ends', () => {
    const got: number[] = []
    let t = 0
    const timers: { fn: () => void; ms: number }[] = []
    const fake = fakeWatch()
    const w = watchChats('/m/chat.db', (n) => got.push(n), {
      watch: fake.watch,
      now: () => t,
      setTimer: (fn, ms) => timers.push({ fn, ms }),
      clearTimer: () => undefined,
    })
    fake.touch('chat.db-wal')
    expect(got).toEqual([1])
    t = 10_000
    fake.touch('chat.db-wal')
    fake.touch('chat.db')
    fake.touch('chat.db-wal')
    // Held back, with one timer for the rest of the minute.
    expect(got).toEqual([1])
    expect(timers).toHaveLength(1)
    expect(timers[0]?.ms).toBe(50_000)
    t = 60_000
    timers[0]?.fn()
    expect(got).toEqual([1, 3])
    // A quiet minute later, the next touch is at once again.
    t = 200_000
    fake.touch('chat.db')
    expect(got).toEqual([1, 3, 1])
    w.stop()
  })

  it('a file that is not the database changes nothing, and a stopped watch is silent', () => {
    const got: number[] = []
    const fake = fakeWatch()
    const w = watchChats('/m/chat.db', (n) => got.push(n), { watch: fake.watch, minMs: 0 })
    fake.touch('other.txt')
    fake.touch(null)
    expect(got).toEqual([])
    w.stop()
    expect(fake.closed.n).toBe(1)
    fake.touch('chat.db-wal')
    expect(got).toEqual([])
  })

  it('on a real folder a touch of the write-ahead log is reported, and another file is not', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ptx-watch-'))
    try {
      writeFileSync(join(dir, 'chat.db'), '')
      // Let the setup's own events pass before the watch starts.
      await wait(300)
      const got: number[] = []
      const w = watchChats(join(dir, 'chat.db'), (n) => got.push(n), { minMs: 0 })
      await wait(100)
      writeFileSync(join(dir, 'other.txt'), 'x')
      await wait(200)
      expect(got).toEqual([])
      writeFileSync(join(dir, 'chat.db-wal'), 'x')
      await wait(300)
      expect(got.length).toBeGreaterThanOrEqual(1)
      w.stop()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('a folder that does not exist is no nudges, never a throw', () => {
    const w = watchChats('/definitely/missing/chat.db', () => undefined)
    expect(() => w.stop()).not.toThrow()
  })

  it('the nudge line holds a count and nothing else', () => {
    expect(JSON.parse(encodeNudge(3))).toEqual({ nudge: { count: 3 } })
  })
})
