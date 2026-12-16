import {
  ADAPTERS,
  COLS,
  hostFrameSchema,
  makeAdapterRegistry,
  ROWS,
  SESSION_LIMITS,
  type AgentAdapter,
  type TabDown,
} from '@grover/agent-session'
import { FAKE_AGENT, FAKE_STORE, FakeHost } from '@grover/agent-session/testing'
import {
  BRIDGE_CHANNELS,
  BRIDGE_EVENTS,
  BRIDGE_VERSION,
  CAPABILITIES,
  SESSION_COLS,
  SESSION_INPUT_MAX,
  SESSION_ROWS,
  SESSION_START_REFUSALS,
  sessionDataSchema,
  sessionHostSchema,
  sessionInputSchema,
  sessionStartSchema,
  type SessionData,
  type SessionStart,
} from '../../contracts/bridge'
import { fakeBridgeHost } from '../../fakes/bridge-host'
import { createSessionBridge } from './session-bridge'

// `session@1` on the bridge (1.5.0, additive): start,
// attach, input, resize, share, pause, stop, nudges and the byte stream, for the owner's tab on
// this Mac, over IPC to the main process (never through the API). Its shapes mirror SessionHost@1's
// tab protocol, which `src/contracts` may not import; this spec holds them together.

const { mcp, toolLimit, instructions, firstTurn, idle, nudgeInput, ...bare } = FAKE_AGENT.descriptor
void [mcp, toolLimit, instructions, firstTurn, idle, nudgeInput]
const OFFLINE: AgentAdapter = { ...FAKE_AGENT, descriptor: { ...bare, id: 'bridge-offline' } }
const adapters = makeAdapterRegistry([...ADAPTERS, FAKE_AGENT, OFFLINE])

const ORIGIN = 'https://app.example.test'
const start = (o: Partial<SessionStart> = {}): SessionStart => ({
  agent: FAKE_AGENT.descriptor.id,
  chat: { id: 'chat-b', name: 'Bridge chat' },
  seed: { chatId: 'chat-b', version: 2, files: [{ path: 'canvas.html', text: '<p>seed-5e1</p>' }] },
  size: { cols: 80, rows: 24 },
  mcpUrl: `${ORIGIN}/api/v1/mcp`,
  ...o,
})
const dec = new TextDecoder()
const text = (data: readonly SessionData[]): string =>
  data.map((d) => (d.frame.kind === 'bytes' ? dec.decode(d.frame.bytes) : '')).join('')

describe('the session@1 contract', () => {
  it('session@1 has its calls and the byte stream; 1.7.0 adds listAdapters, nudge and replay', () => {
    expect(BRIDGE_VERSION).toBe('1.8.0')
    expect(CAPABILITIES).toContain('session@1')
    const session = Object.values(BRIDGE_CHANNELS).filter((c) => c.capability === 'session@1')
    expect(session.map((c) => c.channel).sort()).toEqual(
      [
        'start',
        'attach',
        'input',
        'resize',
        'share',
        'pause',
        'stop',
        'nudges',
        'account',
        'listAdapters',
        'nudge',
        'replay',
      ]
        .map((m) => `grover:session.${m}@1`)
        .sort(),
    )
    expect(BRIDGE_EVENTS.sessionData.channel).toBe('grover:session.data@1')
  })

  it('its bounds are the tab protocol’s, and its refusals are SessionHost@1’s start refusals', () => {
    expect(SESSION_COLS).toEqual(COLS)
    expect(SESSION_ROWS).toEqual(ROWS)
    expect(SESSION_START_REFUSALS).toEqual(['unknown-agent', 'not-eligible', 'busy', 'needs-key'])
    expect(SESSION_LIMITS.replayBytes).toBeGreaterThan(SESSION_INPUT_MAX)
  })

  it('every frame a host sends passes the byte stream’s schema', async () => {
    const host = new FakeHost({ adapters, store: FAKE_STORE, kind: 'local' })
    const { sessionId, host: info } = await host.start({
      ...start(),
      prompts: { instructions: '', firstTurn: '' },
      seed: { chatId: 'chat-b', version: 0, files: [] },
    })
    expect(sessionHostSchema.parse(info)).toEqual(info)
    const frames: TabDown[] = []
    const a = await host.attach(sessionId, 'input', (f) => frames.push(f))
    await host.write(sessionId, a.id, new TextEncoder().encode('hi'))
    await host.stop(sessionId)
    expect(frames.map((f) => (f.kind === 'text' ? f.frame.type : 'bytes'))).toEqual(
      expect.arrayContaining(['host', 'mode', 'size', 'bytes', 'exit']),
    )
    for (const frame of frames) {
      if (frame.kind === 'text' && frame.frame.type === 'host') hostFrameSchema.parse(frame.frame)
      expect(sessionDataSchema.safeParse({ sessionId, attachmentId: a.id, frame }).success).toBe(
        true,
      )
    }
  })

  it('start is bounded (agent id shape, seed size) and input carries at most 64 KB', () => {
    expect(sessionStartSchema.safeParse(start()).success).toBe(true)
    expect(sessionStartSchema.safeParse(start({ agent: 'Not An Id' })).success).toBe(false)
    expect(sessionStartSchema.safeParse({ ...start(), extra: 1 }).success).toBe(false)
    // No prompt text crosses the bridge: the host renders it from the chat.
    expect(
      sessionStartSchema.safeParse({ ...start(), prompts: { instructions: 'i', firstTurn: 'f' } })
        .success,
    ).toBe(false)
    const input = (n: number) => ({ sessionId: 's', attachmentId: 'a', bytes: new Uint8Array(n) })
    expect(sessionInputSchema.safeParse(input(SESSION_INPUT_MAX)).success).toBe(true)
    expect(sessionInputSchema.safeParse(input(SESSION_INPUT_MAX + 1)).success).toBe(false)
  })
})

describe('the main process side of session@1, over SessionHost@1', () => {
  const make = () => {
    const host = new FakeHost({ adapters, store: FAKE_STORE, kind: 'local' })
    const bridge = createSessionBridge({ host, origin: ORIGIN })
    const data: SessionData[] = []
    bridge.onData((d) => data.push(d))
    void bridge.account('acct-owner')
    return { host, bridge, data }
  }
  const startedIn = async (bridge: ReturnType<typeof make>['bridge']): Promise<string> => {
    const started = await bridge.start(start())
    if (!('ok' in started) || !started.ok) throw new Error('not started')
    return started.sessionId
  }

  it('the session starts with no prompt text at all', async () => {
    const { host, bridge } = make()
    const seen: unknown[] = []
    const real = host.start.bind(host)
    host.start = (spec) => (seen.push(spec.prompts), real(spec))
    await startedIn(bridge)
    expect(seen).toEqual([{ instructions: '', firstTurn: '' }])
  })

  it('a session belongs to the account that started it; another account can do nothing with it', async () => {
    const { bridge } = make()
    const id = await startedIn(bridge)
    const att = await bridge.attach(id)
    if (!('attachmentId' in att)) throw new Error('not attached')
    await bridge.account('acct-other')
    for (const answer of [
      await bridge.attach(id),
      await bridge.input(id, att.attachmentId, new Uint8Array([65])),
      await bridge.share(id),
      await bridge.stop(id),
    ])
      expect(answer).toEqual({ code: 'not_found' })
  })

  it('a change of account ends the other account’s sessions', async () => {
    const { host, bridge, data } = make()
    const id = await startedIn(bridge)
    await bridge.attach(id)
    await bridge.account('acct-other')
    await expect(host.share(id)).rejects.toMatchObject({
      code: expect.stringMatching(/ended|no-session/),
    })
    expect(data.at(-1)?.frame).toMatchObject({ kind: 'text', frame: { type: 'exit' } })
  })

  it('signed out (no account), nothing starts', async () => {
    const { bridge } = make()
    await bridge.account(null)
    await expect(bridge.start(start())).resolves.toEqual({ code: 'invalid' })
  })

  it('an answer the page could not read stops the session instead of leaving it unseen', async () => {
    const inner = new FakeHost({ adapters, store: FAKE_STORE, kind: 'local' })
    const stopped: string[] = []
    const host = Object.assign(Object.create(inner) as FakeHost, {
      start: async (spec: Parameters<FakeHost['start']>[0]) => {
        const r = await inner.start(spec)
        return { ...r, host: { ...r.host, notices: [{ key: 'Bad Key', text: 'x'.repeat(81) }] } }
      },
      stop: async (id: string) => {
        stopped.push(id)
        await inner.stop(id)
      },
    })
    const bridge = createSessionBridge({ host, origin: ORIGIN })
    await bridge.account('acct-owner')
    await expect(bridge.start(start())).resolves.toEqual({ code: 'invalid' })
    expect(stopped).toHaveLength(1)
  })

  it('attaches to one session run one after another; only the last one hears frames', async () => {
    const { bridge, data } = make()
    const id = await startedIn(bridge)
    const [a, b] = await Promise.all([bridge.attach(id), bridge.attach(id)])
    if (!('attachmentId' in a) || !('attachmentId' in b)) throw new Error('not attached')
    expect(a.attachmentId).not.toBe(b.attachmentId)
    const before = data.length
    await bridge.input(id, b.attachmentId, new TextEncoder().encode('after-both-6d'))
    const later = data.slice(before)
    expect(later.length).toBeGreaterThan(0)
    expect(later.every((d) => d.attachmentId === b.attachmentId)).toBe(true)
    await expect(bridge.input(id, a.attachmentId, new Uint8Array([65]))).resolves.toEqual({
      code: 'not_found',
    })
  })

  it('start, attach, input and the byte stream, in the tab protocol’s order', async () => {
    const { bridge, data } = make()
    const started = await bridge.start(start())
    if (!('ok' in started) || !started.ok) throw new Error('not started')
    const att = await bridge.attach(started.sessionId)
    if (!('attachmentId' in att)) throw new Error('not attached')
    await expect(
      bridge.input(started.sessionId, att.attachmentId, new TextEncoder().encode('typed-3c')),
    ).resolves.toBeNull()
    const kinds = data.map((d) => (d.frame.kind === 'text' ? d.frame.frame.type : 'bytes'))
    expect(kinds.slice(0, 3)).toEqual(['host', 'mode', 'size'])
    expect(text(data)).toContain('typed-3c')
    expect(
      data.every((d) => d.sessionId === started.sessionId && d.attachmentId === att.attachmentId),
    ).toBe(true)
  })

  it('a refused start answers { ok: false, why }', async () => {
    const { bridge } = make()
    await expect(bridge.start(start({ agent: 'no-such-agent' }))).resolves.toEqual({
      ok: false,
      why: 'unknown-agent',
    })
    await expect(bridge.start(start({ agent: OFFLINE.descriptor.id }))).resolves.toEqual({
      ok: false,
      why: 'not-eligible',
    })
  })

  it('the MCP endpoint must be on the app’s own origin', async () => {
    const { bridge } = make()
    await expect(
      bridge.start(start({ mcpUrl: 'https://elsewhere.example.test/api/v1/mcp' })),
    ).resolves.toEqual({
      code: 'invalid',
    })
    await expect(bridge.start(start({ mcpUrl: 'not a url' }))).resolves.toEqual({ code: 'invalid' })
  })

  it('input and resize go only through the page’s own attachment', async () => {
    const { bridge } = make()
    const started = await bridge.start(start())
    if (!('ok' in started) || !started.ok) throw new Error('not started')
    await expect(
      bridge.input(started.sessionId, 'someone-else', new Uint8Array([65])),
    ).resolves.toEqual({
      code: 'not_found',
    })
    const first = await bridge.attach(started.sessionId)
    const second = await bridge.attach(started.sessionId)
    if (!('attachmentId' in first) || !('attachmentId' in second)) throw new Error('not attached')
    expect(second.attachmentId).not.toBe(first.attachmentId)
    // A second attach replaces the first.
    await expect(
      bridge.input(started.sessionId, first.attachmentId, new Uint8Array([65])),
    ).resolves.toEqual({
      code: 'not_found',
    })
    await expect(
      bridge.resize(started.sessionId, second.attachmentId, { cols: 100, rows: 30 }),
    ).resolves.toBeNull()
  })

  it('share, pause and nudges answer the session’s state; an unknown session is not_found', async () => {
    const { bridge } = make()
    const started = await bridge.start(start())
    if (!('ok' in started) || !started.ok) throw new Error('not started')
    await expect(bridge.share(started.sessionId)).resolves.toMatchObject({ shared: true })
    await expect(bridge.pause(started.sessionId)).resolves.toMatchObject({ paused: true })
    await expect(bridge.nudges(started.sessionId, false)).resolves.toMatchObject({ nudges: false })
    await expect(bridge.share('nope')).resolves.toEqual({ code: 'not_found' })
  })

  it('the page going drops its attachments; the session runs on and a new page attaches', async () => {
    const { host, bridge, data } = make()
    const started = await bridge.start(start())
    if (!('ok' in started) || !started.ok) throw new Error('not started')
    const att = await bridge.attach(started.sessionId)
    if (!('attachmentId' in att)) throw new Error('not attached')
    bridge.dropPage()
    await expect(
      bridge.input(started.sessionId, att.attachmentId, new Uint8Array([65])),
    ).resolves.toEqual({
      code: 'not_found',
    })
    await expect(host.share(started.sessionId)).resolves.toMatchObject({ ended: false })
    // The page that went took its account with it: the new page reports its own before it can
    // reach the session.
    await expect(bridge.attach(started.sessionId)).resolves.toEqual({ code: 'not_found' })
    await expect(bridge.start(start())).resolves.toEqual({ code: 'invalid' })
    await bridge.account('acct-owner')
    const again = await bridge.attach(started.sessionId)
    expect('attachmentId' in again).toBe(true)
    // stop ends it; then it is not found.
    await expect(bridge.stop(started.sessionId)).resolves.toBeNull()
    expect(data.at(-1)?.frame).toMatchObject({ kind: 'text', frame: { type: 'exit' } })
    await expect(bridge.share(started.sessionId)).resolves.toEqual({ code: 'not_found' })
  })

  it('with no LocalHost every call answers unsupported', async () => {
    const bridge = createSessionBridge({ host: null, origin: ORIGIN })
    await expect(bridge.start(start())).resolves.toEqual({ code: 'unsupported' })
    await expect(bridge.attach('s')).resolves.toEqual({ code: 'unsupported' })
    await expect(bridge.listAdapters()).resolves.toEqual({ code: 'unsupported' })
    await expect(bridge.replay('s')).resolves.toEqual({ code: 'unsupported' })
  })

  it('nudge and replay reach the host for the page’s own session only', async () => {
    const { host, bridge } = make()
    const id = await startedIn(bridge)
    const att = await bridge.attach(id)
    if (!('attachmentId' in att)) throw new Error('not attached')
    await bridge.input(id, att.attachmentId, new TextEncoder().encode('replayed-4a'))
    await expect(bridge.nudge(id, { messages: 2, clicks: 0 })).resolves.toBeNull()
    const replay = await bridge.replay(id)
    expect(replay).toEqual({ serialized: expect.stringContaining('replayed-4a') })
    await expect(host.replay(id)).resolves.toEqual(replay)
    await bridge.account('acct-other')
    await expect(bridge.nudge(id, { messages: 1, clicks: 0 })).resolves.toEqual({
      code: 'not_found',
    })
    await expect(bridge.replay(id)).resolves.toEqual({ code: 'not_found' })
  })

  it('listAdapters answers the lister’s list; none wired is an empty list, a bad one invalid', async () => {
    const host = new FakeHost({ adapters, store: FAKE_STORE, kind: 'local' })
    const one = {
      id: 'fake-agent',
      label: 'Fake agent',
      installed: true,
      version: '1.0.0',
      signIn: 'unknown' as const,
    }
    const wired = createSessionBridge({
      host,
      origin: ORIGIN,
      adapters: { list: () => Promise.resolve([one]) },
    })
    // No account needed: it is read-only and names no session.
    await expect(wired.listAdapters()).resolves.toEqual([one])
    await expect(createSessionBridge({ host, origin: ORIGIN }).listAdapters()).resolves.toEqual([])
    const bad = createSessionBridge({
      host,
      origin: ORIGIN,
      adapters: { list: () => Promise.resolve([{ ...one, id: 'Not An Id' }]) },
    })
    await expect(bad.listAdapters()).resolves.toEqual({ code: 'invalid' })
    const throws = createSessionBridge({
      host,
      origin: ORIGIN,
      adapters: { list: () => Promise.reject(new Error('probe broke')) },
    })
    await expect(throws.listAdapters()).resolves.toEqual({ code: 'invalid' })
  })
})

describe('window.groverDesktop.session, end to end through the bridge', () => {
  it('the main view starts and attaches, and the byte stream reaches it', async () => {
    const host = new FakeHost({ adapters, store: FAKE_STORE, kind: 'local' })
    const bh = fakeBridgeHost({
      origin: ORIGIN,
      sessions: createSessionBridge({ host, origin: ORIGIN }),
    })
    const desktop = bh.desktop()
    expect(desktop.supports('session@1')).toBe(true)
    const data: SessionData[] = []
    desktop.session.onData((d) => data.push(d))
    await desktop.session.account('acct-owner')
    const started = await desktop.session.start(start())
    if (!started.ok) throw new Error('not started')
    expect(started.host).toMatchObject({ kind: 'local', remoteInput: false })
    const { attachmentId } = await desktop.session.attach(started.sessionId)
    await desktop.session.input(
      started.sessionId,
      attachmentId,
      new TextEncoder().encode('end-to-end-8f'),
    )
    expect(text(data)).toContain('end-to-end-8f')
    await desktop.session.stop(started.sessionId)
  })

  it('the main view reads listAdapters through the bridge', async () => {
    const host = new FakeHost({ adapters, store: FAKE_STORE, kind: 'local' })
    const listed = [
      { id: 'fake-agent', label: 'Fake agent', installed: false, signIn: 'unknown' as const },
    ]
    const bh = fakeBridgeHost({
      origin: ORIGIN,
      sessions: createSessionBridge({
        host,
        origin: ORIGIN,
        adapters: { list: () => Promise.resolve(listed) },
      }),
    })
    await expect(bh.desktop().session.listAdapters()).resolves.toEqual(listed)
  })

  it('a tab view or an iframe can call none of it, and hears nothing', async () => {
    const host = new FakeHost({ adapters, store: FAKE_STORE, kind: 'local' })
    const bh = fakeBridgeHost({
      origin: ORIGIN,
      sessions: createSessionBridge({ host, origin: ORIGIN }),
    })
    for (const sender of [bh.tab, bh.iframe]) {
      const heard: SessionData[] = []
      bh.desktop(sender).session.onData((d) => heard.push(d))
      await expect(bh.desktop(sender).session.start(start())).rejects.toMatchObject({
        code: expect.any(String),
      })
      expect(heard).toEqual([])
    }
    expect(bh.refused).toContain(BRIDGE_CHANNELS.sessionStart.channel)
  })

  it('a bad payload is refused before the host sees it', async () => {
    const bh = fakeBridgeHost({ origin: ORIGIN })
    await expect(bh.invoke(BRIDGE_CHANNELS.sessionStart.channel, { agent: 'x' })).resolves.toEqual({
      code: 'invalid',
    })
  })
})
