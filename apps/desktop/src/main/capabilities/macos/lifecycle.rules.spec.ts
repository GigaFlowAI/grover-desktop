import type { ControlAnswer, ControlCommand, MessagesStatus } from '@grover/device-protocol'
import type { HostDevice } from '../types'
import type { ControlClient } from './control'
import type { LoginItems } from './login-item'
import { createTexts, PART_REREGISTERS, type TextsSwitch } from './texts'

// texts' lifecycle with the app, against a fake
// Messages part (the control socket's answers), fake login items, a fake host and a fake clock.
// Registered when texts turn on; told to forget and unregistered on Turn off texts; restarted when
// it reports another version after an update; left running when the app quits.

const CHALLENGE = 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM'
const base: MessagesStatus = {
  version: '1.4.0',
  protocol: '1.2',
  state: 'unpaired',
  paused: false,
  permissions: { full_disk_access: 'granted', automation_messages: 'unknown' },
}

interface Rig {
  readonly sent: string[]
  readonly login: string[]
  readonly asked: { vendor: string; challenge: string }[]
  part: MessagesStatus | null
  pairAnswer: ControlAnswer | null
  readonly sw: TextsSwitch & { on: boolean; owed: boolean }
  /** The vendors whose device the app asked the server to end. */
  readonly ended: string[]
  readonly texts: ReturnType<typeof createTexts>
  /** Runs the status poll once (as its 30 s timer would). */
  poll(): Promise<void>
}

function rig(
  o: {
    on?: boolean
    host?: 'connected' | 'unpaired'
    appVersion?: string
    neverStarts?: boolean
    /** A stale launchd job (the app was replaced): registering starts nothing until it's removed. */
    stale?: boolean
    /** The server can't be reached to end the part's device. */
    offline?: boolean
  } = {},
): Rig {
  let clock = 0
  let polled: (() => void) | null = null
  const r = {
    sent: [] as string[],
    login: [] as string[],
    asked: [] as { vendor: string; challenge: string }[],
    part: null as MessagesStatus | null,
    pairAnswer: null as ControlAnswer | null,
  }
  const answer = (cmd: ControlCommand): ControlAnswer | null => {
    if (!r.part) return null // not running (unregistered, or not started yet)
    if (cmd === 'pair_begin') return { v: 1, id: 1, ok: true, challenge: CHALLENGE }
    if (cmd === 'pause') r.part = { ...r.part, paused: true }
    if (cmd === 'resume') r.part = { ...r.part, paused: false }
    if (cmd === 'forget') r.part = { ...r.part, state: 'unpaired' }
    return { v: 1, id: 1, ok: true, status: r.part }
  }
  const control: ControlClient = {
    send: (cmd) => (r.sent.push(cmd), Promise.resolve(answer(cmd))),
    pair: (code) => (r.sent.push(`pair ${code}`), Promise.resolve(r.pairAnswer)),
    untrusted: () => false,
  }
  let stale = o.stale ?? false
  const ended: string[] = []
  const login: LoginItems = {
    registerPart: () => {
      r.login.push('register')
      if (!o.neverStarts && !stale) r.part ??= { ...base, version: o.appVersion ?? '1.4.0' }
    },
    unregisterPart: () => {
      r.login.push('unregister')
      r.part = null
    },
    clearPart: () => {
      r.login.push('clear')
      stale = false
      return Promise.resolve()
    },
    openAppAtLogin: () => void r.login.push('open-at-login'),
  }
  const host: HostDevice = {
    state: () => o.host ?? 'connected',
    onState: () => () => undefined,
    childPair: (vendor, challenge) => {
      r.asked.push({ vendor, challenge })
      return Promise.resolve({ ok: true, code: 'K7M2P9QX' })
    },
    childEnd: (vendor) => (ended.push(vendor), Promise.resolve(!o.offline)),
  }
  const sw = {
    on: o.on ?? false,
    owed: false,
    forgetOwed: () => Promise.resolve(sw.owed),
    setForgetOwed: (v: boolean) => ((sw.owed = v), Promise.resolve()),
    get: () => Promise.resolve(sw.on),
    set: (v: boolean) => ((sw.on = v), Promise.resolve()),
  }
  const texts = createTexts({
    control,
    login,
    host: () => host,
    switch: sw,
    appVersion: '1.4.0',
    log: () => undefined,
    sleep: (ms) => ((clock += ms), Promise.resolve()),
    now: () => clock,
    startMs: 2000,
    setInterval: (fn) => ((polled = fn), () => void (polled = null)),
  })
  const poll = async (): Promise<void> => {
    polled?.()
    await new Promise((res) => setImmediate(res))
  }
  return Object.assign(r, { sw, texts, poll, ended })
}

describe('texts on, off and with the app', () => {
  it('enable registers the part, gets its challenge, asks a code with the host, and pairs', async () => {
    const r = rig()
    r.pairAnswer = { v: 1, id: 1, ok: true, status: { ...base, state: 'connecting' } }
    expect(await r.texts.enable()).toEqual({ ok: true })
    expect(r.login).toEqual(['register'])
    expect(r.sent).toEqual(['status', 'pair_begin', 'pair K7M2P9QX'])
    // The challenge only: the app never sees, asks for or sends the part's verifier.
    expect(r.asked).toEqual([{ vendor: 'imessage', challenge: CHALLENGE }])
    expect(r.sw.on).toBe(true)
    expect(r.texts.status()?.state).toBe('connecting')
  })

  it('a pairing the person declines in the part is refused', async () => {
    const r = rig()
    r.pairAnswer = { v: 1, id: 1, ok: false, error: 'pair_declined' }
    expect(await r.texts.enable()).toEqual({ ok: false, why: 'pair_declined' })
    // Texts stay off: the switch isn't set and the part is unregistered again.
    expect(r.sw.on).toBe(false)
    expect(r.texts.isOn()).toBe(false)
    expect(r.login).toEqual(['register', 'unregister'])
  })

  it('a part that never listens (macOS stops it on launch) is part_never_started, texts stay off', async () => {
    const r = rig({ neverStarts: true })
    expect(await r.texts.enable()).toEqual({ ok: false, why: 'part_never_started' })
    expect(r.sw.on).toBe(false)
    // Registered, then twice more from nothing, then given up and unregistered.
    expect(r.login).toEqual([
      'register',
      ...['unregister', 'clear', 'register'],
      ...['unregister', 'clear', 'register'],
      'unregister',
    ])
  })

  it('a part that answered, then went quiet while pairing, is part_not_running (retrying may work)', async () => {
    const r = rig()
    r.pairAnswer = null
    expect(await r.texts.enable()).toEqual({ ok: false, why: 'part_not_running' })
  })

  it('not signed in to Grover: nothing is registered or asked', async () => {
    const r = rig({ host: 'unpaired' })
    expect(await r.texts.enable()).toEqual({ ok: false, why: 'not_signed_in' })
    expect(r.login).toEqual([])
    expect(r.sent).toEqual([])
  })

  it('an already paired part needs no new pairing', async () => {
    const r = rig()
    r.login.length = 0
    r.part = { ...base, state: 'connected' }
    expect(await r.texts.enable()).toEqual({ ok: true })
    expect(r.sent).toEqual(['status'])
  })

  it('Turn off texts tells the part to forget, then unregisters it', async () => {
    const r = rig()
    r.pairAnswer = { v: 1, id: 1, ok: true, status: { ...base, state: 'connected' } }
    await r.texts.enable()
    await r.texts.disable()
    expect(r.sent.slice(-1)).toEqual(['forget'])
    expect(r.login).toEqual(['register', 'unregister'])
    expect(r.sw.on).toBe(false)
    expect(r.texts.isOn()).toBe(false)
    expect(r.texts.status()).toBeNull()
  })

  it('a part that does not answer forget is started and asked again before it is unregistered', async () => {
    const r = rig({ on: true })
    await r.texts.start()
    r.part = null // not answering
    const out = await r.texts.disable()
    // registerPart brought it back (the fake starts it), so the second forget is answered.
    expect(out).toEqual({ ok: true })
    expect(r.sent.filter((c) => c === 'forget')).toEqual(['forget', 'forget'])
  })

  it('after an update, a part on the old version is restarted', async () => {
    const r = rig({ on: true, appVersion: '1.3.0' })
    // The app is 1.4.0; the running part says 1.3.0: unregister and register it again.
    await r.texts.start()
    expect(r.login).toEqual(['register', 'unregister', 'register'])
  })

  it('start with texts off touches nothing', async () => {
    const r = rig({ on: false })
    await r.texts.start()
    expect(r.login).toEqual([])
    expect(r.sent).toEqual([])
  })

  it('Pause and Resume are commands, and the status follows', async () => {
    const r = rig({ on: true })
    await r.texts.start()
    await r.texts.setPaused(true)
    expect(r.texts.status()?.paused).toBe(true)
    await r.texts.setPaused(false)
    expect(r.sent.filter((c) => c === 'pause' || c === 'resume')).toEqual(['pause', 'resume'])
    await r.texts.showExclusions()
    expect(r.sent).toContain('show_exclusions')
  })

  it('a part that stops answering makes its status unknown and fires a change', async () => {
    const r = rig({ on: true })
    await r.texts.start()
    expect(r.texts.status()?.permissions.full_disk_access).toBe('granted')
    let changes = 0
    r.texts.onChange(() => changes++)
    // A revoke shows up on the next poll.
    r.part = {
      ...base,
      permissions: { full_disk_access: 'missing', automation_messages: 'unknown' },
    }
    await r.poll()
    expect(r.texts.status()?.permissions.full_disk_access).toBe('missing')
    expect(changes).toBe(1)
    // A part that stops answering: its status is unknown again (null), one more change.
    r.part = null
    await r.poll()
    expect(r.texts.status()).toBeNull()
    expect(changes).toBe(2)
  })

  it('stopping the provider as the app quits leaves the part registered and paired', async () => {
    const r = rig({ on: true })
    await r.texts.start()
    const before = [...r.sent]
    r.texts.stop()
    expect(r.sent).toEqual(before)
    expect(r.login).toEqual(['register'])
  })

  it('after an update leaves a stale job, start removes it, registers again and texts run', async () => {
    const r = rig({ on: true, stale: true })
    await r.texts.start()
    expect(r.login).toEqual(['register', 'unregister', 'clear', 'register'])
    expect(r.texts.status()).not.toBeNull()
    expect(r.texts.hasFailed()).toBe(false)
  })

  it('a part that never answers has failed after a bounded number of tries, until it answers', async () => {
    const r = rig({ on: true, neverStarts: true })
    await r.texts.start()
    expect(r.login.filter((c) => c === 'register')).toHaveLength(1 + PART_REREGISTERS)
    expect(r.texts.hasFailed()).toBe(true)
    r.part = { ...base, state: 'connected' }
    await r.poll()
    expect(r.texts.hasFailed()).toBe(false)
  })

  it('Turn off texts on a part that can’t start ends its device at the server, then owes a forget', async () => {
    const r = rig({ on: true, neverStarts: true })
    await r.texts.start()
    expect(await r.texts.disable()).toEqual({ ok: true })
    expect(r.ended).toEqual(['imessage'])
    expect(r.sw).toMatchObject({ on: false, owed: true })
    expect(r.login.slice(-1)).toEqual(['unregister'])
    expect(r.texts.hasFailed()).toBe(false)
  })

  it('with the server unreachable too, texts stay on and the part stays registered', async () => {
    const r = rig({ on: true, neverStarts: true, offline: true })
    await r.texts.start()
    expect(await r.texts.disable()).toEqual({ ok: false, why: 'part_not_running' })
    expect(r.sw).toMatchObject({ on: true, owed: false })
    expect(r.login.slice(-1)).toEqual(['register'])
  })

  it('a part that owes a forget drops its old tokens before it is paired again', async () => {
    const r = rig()
    r.sw.owed = true
    r.part = { ...base, state: 'reconnecting' } // it still holds tokens the server ended
    r.pairAnswer = { v: 1, id: 1, ok: true, status: { ...base, state: 'connecting' } }
    expect(await r.texts.enable()).toEqual({ ok: true })
    expect(r.sent).toEqual(['status', 'forget', 'status', 'pair_begin', 'pair K7M2P9QX'])
    expect(r.sw.owed).toBe(false)
  })

  it('before an update the part is unregistered and texts stay on; kept, it returns', async () => {
    const r = rig({ on: true })
    await r.texts.start()
    r.texts.suspend()
    expect(r.login).toEqual(['register', 'unregister', 'clear'])
    expect(r.sw.on).toBe(true)
    await r.texts.start()
    expect(r.login.slice(-1)).toEqual(['register'])
    expect(r.texts.status()).not.toBeNull()
  })

  it('a bring-up under way does not register the part again after suspend', async () => {
    const r = rig({ on: true, neverStarts: true })
    const starting = r.texts.start()
    await new Promise((res) => setImmediate(res))
    r.texts.suspend()
    const at = r.login.length
    await starting
    expect(r.login.slice(at)).toEqual([])
  })
})
