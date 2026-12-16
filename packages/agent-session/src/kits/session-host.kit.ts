import {
  adapterFallbacks,
  agentEnvNames,
  SESSION_TOKEN_ENV,
  type AgentAdapter,
} from '../contracts/agent-adapter'
import { checkImplements } from '../contracts/implements'
import type { Registry } from '../contracts/registry'
import {
  SESSION_LIMITS,
  type NudgeChange,
  type SessionHost,
  type StartSpec,
} from '../contracts/session-host'
import { HOST_KINDS, hostFrameSchema } from '../contracts/tab-protocol'
import { captured, refusal, Tab, until } from './host-kit-tab'

// The SessionHost@1 conformance kit: both hosts (LocalHost, SandboxHost) and FakeHost
// pass it. Everything goes through the ten methods; the harness only does what the kit can't
// through them: make the agent wait for input, read what nudges it was typed, move the host's
// clock, read the host's log lines, ask whether a workspace is still there, and read what the host
// spawned the agent with.

/** The ten methods, the only ones the tab, the relay and the bridge call. */
export const SESSION_HOST_METHODS = [
  'start',
  'attach',
  'write',
  'nudge',
  'resize',
  'share',
  'pause',
  'setNudges',
  'stop',
  'replay',
] as const

/** What a host spawned the agent with: the whole env, and the files it wrote for it. */
export interface Spawned {
  readonly argv: readonly string[]
  readonly env: Readonly<Record<string, string>>
  readonly files: readonly { readonly path: string; readonly text: string }[]
}

export interface SessionHostHarness<H extends SessionHost = SessionHost> {
  /** A host over `adapters`. */
  make(): H
  readonly adapters: Registry<AgentAdapter>
  /** A registered, eligible adapter's id. */
  readonly agent: string
  /** Registered and eligible, with every other capability at its weakest and no key (`api-key-env`). */
  readonly weakAgent: string
  /** Registered, with no MCP client a session can use. */
  readonly ineligibleAgent: string
  /** The agent finishes its turn and waits for input. */
  idle(host: H, sessionId: string): Promise<void>
  /** The nudges typed into the agent so far, in order. */
  nudgesSeen(host: H, sessionId: string): Promise<readonly NudgeChange[]>
  /** Moves the host's clock forward. */
  advance(host: H, ms: number): Promise<void>
  /** Every line the host logged through its own logger (console and stdio are watched as well). */
  logs(host: H): readonly string[]
  holdsWorkspace(host: H, sessionId: string): Promise<boolean>
  /** What the session's agent process was started with. */
  spawned(host: H, sessionId: string): Promise<Spawned>
}

const enc = new TextEncoder()

export function sessionHostKit<H extends SessionHost>(
  name: string,
  h: SessionHostHarness<H>,
): void {
  const spec = (): StartSpec => ({
    agent: h.agent,
    chat: { id: 'chat-kit', name: 'Kit chat 6d2a' },
    seed: {
      chatId: 'chat-kit',
      version: 1,
      files: [{ path: 'canvas.html', bytes: enc.encode('<p>v1-c3f0</p>') }],
    },
    size: { cols: 100, rows: 30 },
    mcpUrl: 'https://grover.example.test/api/v1/mcp',
    prompts: { instructions: 'kit-instructions-4f1c', firstTurn: 'kit-first-turn-9a2e' },
  })

  describe(`${name}: the SessionHost@1 kit`, () => {
    let host: H
    beforeEach(() => {
      host = h.make()
    })

    it('the host declares SessionHost@1, one of the two kinds, and has the ten methods', () => {
      expect(checkImplements('session-host', host.implements).major).toBe(1)
      expect(HOST_KINDS).toContain(host.kind)
      for (const m of SESSION_HOST_METHODS) expect(typeof host[m]).toBe('function')
    })

    it('start gives a session and the host frame; attach sends host, mode and size first', async () => {
      const { sessionId, host: info } = await host.start(spec())
      expect(sessionId).toMatch(/\S/)
      expect(info.kind).toBe(host.kind)
      expect(() => hostFrameSchema.parse({ type: 'host', ...info })).not.toThrow()
      const tab = new Tab()
      const a = await host.attach(sessionId, 'input', tab.sink)
      expect(a.role).toBe('input')
      expect(tab.texts.slice(0, 3)).toEqual([
        { type: 'host', ...info },
        { type: 'mode', input: true },
        { type: 'size', cols: 100, rows: 30, owner: true },
      ])
      await host.stop(sessionId)
    })

    it('what the owner types reaches the agent and its output comes back', async () => {
      const { sessionId } = await host.start(spec())
      const tab = new Tab()
      const a = await host.attach(sessionId, 'input', tab.sink)
      await host.write(sessionId, a.id, enc.encode('ping-7c1\r'))
      await until(() => tab.screen.includes('ping-7c1'))
      await host.stop(sessionId)
    })

    it('a viewer’s input and resize are refused at the host', async () => {
      const { sessionId } = await host.start(spec())
      const v = await host.attach(sessionId, 'view', new Tab().sink)
      expect(await refusal(host.write(sessionId, v.id, enc.encode('x')))).toBe('view-input')
      expect(await refusal(host.resize(sessionId, v.id, { cols: 40, rows: 10 }))).toBe(
        'view-resize',
      )
      expect(await refusal(host.write(sessionId, 'no-such', enc.encode('x')))).toBe('no-attachment')
      await host.stop(sessionId)
    })

    it('the owner’s size wins; viewers are told it and render at it', async () => {
      const { sessionId } = await host.start(spec())
      const owner = new Tab()
      const viewer = new Tab()
      const a = await host.attach(sessionId, 'input', owner.sink)
      await host.attach(sessionId, 'view', viewer.sink)
      expect(viewer.texts.slice(1, 3)).toEqual([
        { type: 'mode', input: false },
        { type: 'size', cols: 100, rows: 30, owner: false },
      ])
      await host.resize(sessionId, a.id, { cols: 120, rows: 40 })
      expect(owner.texts.at(-1)).toEqual({ type: 'size', cols: 120, rows: 40, owner: true })
      expect(viewer.texts.at(-1)).toEqual({ type: 'size', cols: 120, rows: 40, owner: false })
      await host.stop(sessionId)
    })

    it('viewers get bytes only while shared and not paused; a share or resume starts from the screen', async () => {
      const { sessionId } = await host.start(spec())
      const a = await host.attach(sessionId, 'input', new Tab().sink)
      const viewer = new Tab()
      await host.attach(sessionId, 'view', viewer.sink)
      await host.write(sessionId, a.id, enc.encode('private-1\r'))
      expect(viewer.screen).not.toContain('private-1')
      expect(await host.share(sessionId)).toEqual({
        shared: true,
        paused: false,
        nudges: true,
        ended: false,
      })
      await host.write(sessionId, a.id, enc.encode('shared-2\r'))
      await until(() => viewer.screen.includes('shared-2'))
      expect(await host.pause(sessionId)).toMatchObject({ shared: true, paused: true })
      viewer.clear()
      await host.write(sessionId, a.id, enc.encode('paused-3\r'))
      expect(viewer.screen).toBe('')
      expect(await host.share(sessionId)).toMatchObject({ shared: true, paused: false })
      await until(() => viewer.screen !== '')
      await host.stop(sessionId)
    })

    it('a nudge waits for the agent to be idle, and two before then are one', async () => {
      const { sessionId } = await host.start(spec())
      await h.advance(host, SESSION_LIMITS.holdAfterTypingMs)
      await host.nudge(sessionId, { messages: 1, clicks: 0 })
      await host.nudge(sessionId, { messages: 2, clicks: 1 })
      expect(await h.nudgesSeen(host, sessionId)).toEqual([])
      await h.idle(host, sessionId)
      expect(await h.nudgesSeen(host, sessionId)).toEqual([{ messages: 3, clicks: 1 }])
      // Delivered: the agent is busy again, and nothing more is pending.
      await h.idle(host, sessionId)
      expect(await h.nudgesSeen(host, sessionId)).toHaveLength(1)
      await host.stop(sessionId)
    })

    it('a nudge is held while the owner types, then delivered', async () => {
      const { sessionId } = await host.start(spec())
      const a = await host.attach(sessionId, 'input', new Tab().sink)
      await host.write(sessionId, a.id, enc.encode('typing'))
      await h.idle(host, sessionId)
      await host.nudge(sessionId, { messages: 1, clicks: 0 })
      expect(await h.nudgesSeen(host, sessionId)).toEqual([])
      await h.advance(host, SESSION_LIMITS.holdAfterTypingMs)
      expect(await h.nudgesSeen(host, sessionId)).toEqual([{ messages: 1, clicks: 0 }])
      await host.stop(sessionId)
    })

    it('with nudges off, a nudge is dropped', async () => {
      const { sessionId } = await host.start(spec())
      expect(await host.setNudges(sessionId, false)).toMatchObject({ nudges: false })
      await h.advance(host, SESSION_LIMITS.holdAfterTypingMs)
      await host.nudge(sessionId, { messages: 4, clicks: 0 })
      await h.idle(host, sessionId)
      expect(await h.nudgesSeen(host, sessionId)).toEqual([])
      await host.stop(sessionId)
    })

    it('the replay is at most 4 MB and ends with the latest output', async () => {
      const { sessionId } = await host.start(spec())
      const a = await host.attach(sessionId, 'input', () => undefined)
      const line = `${'x'.repeat(1023)}\n`
      const chunk = enc.encode(line.repeat(256)) // 256 KB
      for (let i = 0; i < 20; i++) await host.write(sessionId, a.id, chunk)
      await host.write(sessionId, a.id, enc.encode('last-line-5e0\r'))
      const { serialized } = await host.replay(sessionId)
      expect(enc.encode(serialized).length).toBeLessThanOrEqual(SESSION_LIMITS.replayBytes)
      expect(serialized).toContain('last-line-5e0')
      await host.stop(sessionId)
    })

    it('stop ends the session, tells every tab, and disposes the workspace', async () => {
      const { sessionId } = await host.start(spec())
      expect(await h.holdsWorkspace(host, sessionId)).toBe(true)
      const tab = new Tab()
      const a = await host.attach(sessionId, 'input', tab.sink)
      await host.stop(sessionId)
      expect(tab.texts.at(-1)).toMatchObject({ type: 'exit' })
      expect(await h.holdsWorkspace(host, sessionId)).toBe(false)
      expect(await refusal(host.write(sessionId, a.id, enc.encode('x')))).toMatch(
        /^(ended|no-session)$/,
      )
      await expect(host.stop(sessionId)).resolves.toBeUndefined()
    })

    it('an agent nobody registered is refused at start', async () => {
      expect(await refusal(host.start({ ...spec(), agent: 'not-registered' }))).toBe(
        'unknown-agent',
      )
    })

    it('an agent that can’t reach Grover is refused at start', async () => {
      expect(await refusal(host.start({ ...spec(), agent: h.ineligibleAgent }))).toBe(
        'not-eligible',
      )
    })

    it('the host frame’s notices are the agent’s tab fallbacks; Start-menu ones never show there', async () => {
      const weak = h.adapters.require(h.weakAgent).descriptor
      const started = host.start({ ...spec(), agent: h.weakAgent })
      if (host.kind === 'sandbox') {
        // The sandbox needs the agent's own key; this agent has none.
        expect(await refusal(started)).toBe('needs-key')
        return
      }
      const { sessionId, host: info } = await started
      const tab = adapterFallbacks(weak).filter((f) => f.surface === 'tab' && f.chip)
      expect(info.notices).toEqual(tab.map((f) => ({ key: f.fallback, text: f.chip })))
      const start = adapterFallbacks(weak).filter((f) => f.surface === 'start')
      expect(start.length).toBeGreaterThan(0)
      for (const f of start) expect(info.notices.map((n) => n.key)).not.toContain(f.fallback)
      await host.stop(sessionId)
    })

    it('the session token reaches the agent by env only; its env holds only the names it may see', async () => {
      const { sessionId } = await host.start(spec())
      const s = await h.spawned(host, sessionId)
      const token = s.env[SESSION_TOKEN_ENV]
      expect(token).toMatch(/\S{16,}/)
      if (!token) return
      for (const a of s.argv) expect(a).not.toContain(token)
      for (const f of s.files)
        expect({ path: f.path, token: f.text.includes(token) }).toEqual({
          path: f.path,
          token: false,
        })
      const allowed = agentEnvNames(h.adapters.require(h.agent).descriptor, SESSION_TOKEN_ENV)
      for (const name of Object.keys(s.env)) expect(allowed).toContain(name)
      for (const line of h.logs(host)) expect(line).not.toContain(token)
      await host.stop(sessionId)
    })

    it('no byte of the session, no prompt, chat name or token reaches a log, the console or stdio', async () => {
      let token = ''
      const out = await captured(async () => {
        const { sessionId } = await host.start(spec())
        token = (await h.spawned(host, sessionId)).env[SESSION_TOKEN_ENV] ?? ''
        const a = await host.attach(sessionId, 'input', () => undefined)
        await host.write(sessionId, a.id, enc.encode('secret-bytes-3b9\r'))
        await host.share(sessionId)
        await host.nudge(sessionId, { messages: 1, clicks: 0 })
        await h.idle(host, sessionId)
        await host.replay(sessionId)
        await host.stop(sessionId)
      })
      const secrets = [
        'secret-bytes-3b9',
        'kit-instructions-4f1c',
        'kit-first-turn-9a2e',
        'Kit chat 6d2a',
        'v1-c3f0',
        token,
      ].filter(Boolean)
      for (const line of [...h.logs(host), ...out])
        for (const secret of secrets)
          expect({ line, secret, found: line.includes(secret) }).toEqual({
            line,
            secret,
            found: false,
          })
    })
  })
}
