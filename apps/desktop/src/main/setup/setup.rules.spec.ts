import { SETUP_POLL_MS } from '@grover/device-protocol'
import { fakeMessagesPart } from '../../fakes'
import { createTextsControl } from '../messages/setup'
import { SIGN_IN_WINDOW_MS, createSetup, type SetupDevice, type TextsSetup } from './setup'

// what `setup@1` answers, with a fake clock.
const ORIGIN = 'https://app.example.test'
const V = 'v'.repeat(43)
const LINK = `grover://pair?code=ABCDEFGH&host=app.example.test&verifier=${V}`
const STATE = 's'.repeat(32)
const SIGNED = `${LINK}&state=${STATE}`

function make(o: { status?: () => ReturnType<TextsSetup['status']> } = {}) {
  let t = 1_000_000
  const part = fakeMessagesPart()
  let reads = 0
  const control = createTextsControl(part)
  const texts: TextsSetup = {
    ...control,
    status: () => (reads++, o.status ? o.status() : control.status()),
    openSettings: () => Promise.resolve(),
    startDrag: () => Promise.resolve({ ok: false, why: 'unavailable' }),
  }
  const pairs: string[] = []
  const logs: string[] = []
  const opened: string[] = []
  const device: SetupDevice = {
    status: () => ({ paired: pairs.length > 0, connected: false }),
    name: 'Grover desktop (macos)',
    pair: (l) => (pairs.push(l), Promise.resolve({ ok: true, deviceId: 'd' })),
  }
  const setup = createSetup({
    origin: ORIGIN,
    device: () => device,
    texts: () => texts,
    openExternal: (u) => (opened.push(u), Promise.resolve()),
    log: (e) => void logs.push(e),
    now: () => t,
    nonce: () => STATE,
  })
  return {
    setup,
    part,
    pairs,
    logs,
    opened,
    reads: () => reads,
    tick: (ms: number) => void (t += ms),
  }
}

describe('status is polled at most every 2 s', () => {
  it('a call within 2 s is answered from the last answer, without asking the part', async () => {
    const s = make()
    await s.setup.status()
    s.part.grant('full_disk_access')
    s.tick(SETUP_POLL_MS - 1)
    expect((await s.setup.status()).texts?.permissions.full_disk_access).toBe('missing')
    expect(s.reads()).toBe(1)
    s.tick(1)
    expect((await s.setup.status()).texts?.permissions.full_disk_access).toBe('granted')
    expect(s.reads()).toBe(2)
  })

  it('a texts call that changes something makes the next status fresh', async () => {
    const s = make()
    expect((await s.setup.status()).texts?.state).toBe('off')
    await s.setup.texts?.enable()
    expect((await s.setup.status()).texts?.state).toBe('on')
    await s.setup.texts?.pause(true)
    expect((await s.setup.status()).texts?.paused).toBe(true)
  })

  it('a status read that started before a change is not kept after it', async () => {
    let release: () => void = () => undefined
    const gate = new Promise<void>((r) => (release = r))
    const part = fakeMessagesPart()
    const control = createTextsControl(part)
    let slow = true
    const s = make({
      status: async () => {
        const wait = slow
        const before = await control.status()
        if (wait) await gate
        return before
      },
    })
    const stale = s.setup.status() // reads "off", then waits
    slow = false
    await s.setup.texts?.enable() // the change lands while that read is out
    release()
    expect((await stale).texts?.state).toBe('off')
    // The next read is fresh, not the stale answer cached.
    expect(s.reads()).toBe(1)
    await s.setup.status()
    expect(s.reads()).toBe(2)
  })

  it('a part that fails to answer leaves paired readable; texts are unknown', async () => {
    const s = make({ status: () => Promise.reject(new Error('timeout')) })
    expect(await s.setup.status()).toEqual({
      paired: false,
      texts: {
        state: 'starting',
        paused: false,
        permissions: { full_disk_access: 'unknown', automation_messages: 'unknown' },
        background: 'unknown',
        extraGrant: false,
      },
    })
    expect(s.logs).toContain('setup_texts_status_failed')
  })

  it('the device name is given only once this computer is paired', async () => {
    const s = make()
    expect(await s.setup.status()).not.toHaveProperty('deviceName')
    await s.setup.pair(LINK)
    expect(await s.setup.status()).toMatchObject({
      paired: true,
      deviceName: 'Grover desktop (macos)',
    })
  })
})

describe('the sign-in in the browser, and the link the OS hands back', () => {
  it('a pair link from the OS with no sign-in started here is refused', async () => {
    const s = make()
    expect(await s.setup.pairFromLink(LINK)).toEqual({ ok: false, why: 'refused' })
    expect(s.pairs).toEqual([])
    expect(s.logs).toContain('setup_pair_unsolicited')
  })

  it('after signIn, the link with its state for this build host pairs once; a second is refused', async () => {
    const s = make()
    await s.setup.signIn()
    expect(s.opened).toEqual([`${ORIGIN}/desktop/connect?state=${STATE}`])
    expect(await s.setup.pairFromLink(SIGNED)).toEqual({ ok: true })
    expect(await s.setup.pairFromLink(SIGNED)).toEqual({ ok: false, why: 'refused' })
    expect(s.pairs).toEqual([SIGNED])
  })

  it('a link without this sign-in’s state (another page’s code) is refused', async () => {
    const s = make()
    await s.setup.signIn()
    expect(await s.setup.pairFromLink(LINK)).toEqual({ ok: false, why: 'refused' })
    expect(await s.setup.pairFromLink(`${LINK}&state=${'x'.repeat(32)}`)).toEqual({
      ok: false,
      why: 'refused',
    })
    expect(s.pairs).toEqual([])
  })

  it('two links arriving together pair once', async () => {
    const s = make()
    await s.setup.signIn()
    const other = SIGNED.replace('ABCDEFGH', 'HGFEDCBA')
    const both = await Promise.all([s.setup.pairFromLink(SIGNED), s.setup.pairFromLink(other)])
    expect(both.filter((r) => r.ok)).toHaveLength(1)
    expect(s.pairs).toHaveLength(1)
  })

  it('a link for another host never pairs, and does not use up the sign-in', async () => {
    const s = make()
    await s.setup.signIn()
    const evil = SIGNED.replace('app.example.test', 'evil.test')
    expect(await s.setup.pairFromLink(evil)).toEqual({ ok: false, why: 'wrong_host' })
    expect(await s.setup.pairFromLink(SIGNED)).toEqual({ ok: true })
    expect(s.pairs).toEqual([SIGNED])
  })

  it('a sign-in older than 10 minutes no longer pairs', async () => {
    const s = make()
    await s.setup.signIn()
    s.tick(SIGN_IN_WINDOW_MS + 1)
    expect(await s.setup.pairFromLink(SIGNED)).toEqual({ ok: false, why: 'refused' })
    expect(s.pairs).toEqual([])
  })
})
