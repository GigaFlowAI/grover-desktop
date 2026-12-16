import { createRetrier, retryDelay, showsOffline } from './retry.rules'

const PAGE = 'file:///static/offline.html'

describe('offline page and backoff', () => {
  it('the wait is 2, 4, 8 … 60 seconds and stays at 60', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 20].map(retryDelay)).toEqual([
      2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000,
    ])
  })

  it('a main-frame network failure shows the offline page; a cancel or a subframe does not', () => {
    const f = { isMainFrame: true, errorCode: -106, url: 'https://app.test/' }
    expect(showsOffline(f, PAGE)).toBe(true) // ERR_INTERNET_DISCONNECTED
    expect(showsOffline({ ...f, errorCode: -102 }, PAGE)).toBe(true) // refused: the fixture is down
    expect(showsOffline({ ...f, errorCode: -3 }, PAGE)).toBe(false) // aborted by a newer load
    expect(showsOffline({ ...f, isMainFrame: false }, PAGE)).toBe(false)
    expect(showsOffline({ ...f, url: PAGE }, PAGE)).toBe(false)
  })

  it('failures retry on a growing wait; success resets; Try again and online retry now', () => {
    const scheduled: Array<{ ms: number; fn: () => void; live: boolean }> = []
    let retries = 0
    const r = createRetrier(() => retries++, {
      schedule(ms, fn) {
        const s = { ms, fn, live: true }
        scheduled.push(s)
        return () => void (s.live = false)
      },
    })
    r.failed()
    expect(scheduled.map((s) => s.ms)).toEqual([2000])
    scheduled[0]?.fn()
    expect(retries).toBe(1)
    r.failed()
    r.failed() // a second failure replaces the pending wait
    expect(scheduled.map((s) => s.ms)).toEqual([2000, 4000, 8000])
    expect(scheduled[1]?.live).toBe(false)
    r.now() // Try again
    expect(retries).toBe(2)
    expect(scheduled[2]?.live).toBe(false)
    r.succeeded()
    r.failed()
    expect(scheduled.at(-1)?.ms).toBe(2000)
  })
})
