import {
  PTY_PLAN_ARG_MAX,
  PTY_PLAN_DIRS,
  PTY_PLAN_FRAME,
  type PtyPlanAskFrame,
} from '@grover/device-protocol'
import { rig, type Rig } from '../device/testing'
import { createPlanRedeemer, placeFolders, placePlan, type PlanChannel } from './pty-plan'
import type { PtyFolder } from './pty-folders'
import { bridgeUnderTest, planFor, until, type BridgeUnderTest } from './testing'

// A launch grant redeemed for its plan over the device socket: `pty.plan {rid, grant}` up, the
// answer with the same `rid` down. Anything but a well-formed plan in time is a refused grant, and
// nothing spawns. The plan's placeholder folders become the PTY's real ones.

jest.setTimeout(15_000)

const GRANT = 'q3J9vB0xL2mN7pR4sT6uW8yZ1aC3eG5iK7oQ9dF2hJ4'
const RID = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b'
const SIZE = { cols: 80, rows: 24 }

/** A channel a spec drives by hand. */
const channel = (o: { ready?: boolean; sends?: boolean } = {}) => {
  const sent: PtyPlanAskFrame[] = []
  const fns = new Set<(f: unknown) => void>()
  const downs = new Set<() => void>()
  const ch: PlanChannel = {
    ready: () => o.ready ?? true,
    send(f) {
      sent.push(f)
      return o.sends ?? true
    },
    onAnswer(fn) {
      fns.add(fn)
      return () => void fns.delete(fn)
    },
    onDown(fn) {
      downs.add(fn)
      return () => void downs.delete(fn)
    },
  }
  return {
    ch,
    sent,
    answer: (f: unknown) => fns.forEach((fn) => fn(f)),
    down: () => [...downs].forEach((fn) => fn()),
    listeners: () => fns.size + downs.size,
  }
}

describe('spawn redeems a launch grant over the device socket', () => {
  it('the ask carries a fresh rid and the grant; the answer with that rid is the plan', async () => {
    const c = channel()
    const redeem = createPlanRedeemer({ channel: () => c.ch, uuid: () => RID })
    const out = redeem(GRANT)
    expect(c.sent).toEqual([{ type: PTY_PLAN_FRAME, rid: RID, grant: GRANT }])
    c.answer({
      type: PTY_PLAN_FRAME,
      rid: '00000000-0000-4000-8000-000000000000',
      refused: 'grant',
    })
    c.answer({ type: PTY_PLAN_FRAME, rid: RID, plan: planFor() })
    await expect(out).resolves.toEqual({ ok: true, plan: planFor() })
    expect(c.listeners()).toBe(0)
  })

  it('no channel, a channel not ready (socket down, protocol without pty.plan) or a send that fails: refused, nothing waits', async () => {
    await expect(createPlanRedeemer({ channel: () => null })(GRANT)).resolves.toEqual({ ok: false })
    const down = channel({ ready: false })
    await expect(createPlanRedeemer({ channel: () => down.ch })(GRANT)).resolves.toEqual({
      ok: false,
    })
    expect(down.sent).toEqual([])
    const full = channel({ sends: false })
    await expect(createPlanRedeemer({ channel: () => full.ch })(GRANT)).resolves.toEqual({
      ok: false,
    })
    expect(full.listeners()).toBe(0)
    const throws = createPlanRedeemer({
      channel: () => {
        throw new Error('port not provided yet: ptyPlans')
      },
    })
    await expect(throws(GRANT)).resolves.toEqual({ ok: false })
  })

  it('no answer in time is a refused grant', async () => {
    const c = channel()
    await expect(createPlanRedeemer({ channel: () => c.ch, waitMs: 20 })(GRANT)).resolves.toEqual({
      ok: false,
    })
    expect(c.listeners()).toBe(0)
  })

  it('the socket closing while it waits refuses the grant at once, not after the wait', async () => {
    const c = channel()
    const out = createPlanRedeemer({ channel: () => c.ch, waitMs: 60_000 })(GRANT)
    expect(c.sent).toHaveLength(1)
    c.down()
    await expect(out).resolves.toEqual({ ok: false })
    expect(c.listeners()).toBe(0)
  })

  it('a malformed grant never leaves', async () => {
    const c = channel()
    await expect(createPlanRedeemer({ channel: () => c.ch })('short')).resolves.toEqual({
      ok: false,
    })
    expect(c.sent).toEqual([])
  })

  it('a plan whose prompt argument is 32,000 characters is redeemed; one longer is refused', async () => {
    for (const [n, ok] of [
      [PTY_PLAN_ARG_MAX, true],
      [PTY_PLAN_ARG_MAX + 1, false],
    ] as const) {
      const c = channel()
      const out = createPlanRedeemer({ channel: () => c.ch, uuid: () => RID })(GRANT)
      const plan = planFor({ argv: ['--append-system-prompt', 'a'.repeat(n)] })
      c.answer({ type: PTY_PLAN_FRAME, rid: RID, plan })
      await expect(out).resolves.toEqual(ok ? { ok: true, plan } : { ok: false })
    }
  })

  it.each([
    ['a refusal', { refused: 'grant' }],
    ['a plan with an unknown field', { plan: { ...planFor(), extra: 1 } }],
    ['a plan with a bad binary name', { plan: planFor({ binary: '../bin/sh' }) }],
    ['both a plan and a refusal', { plan: planFor(), refused: 'grant' }],
    ['neither', {}],
  ])('%s is a refused grant', async (_what, body) => {
    const c = channel()
    const out = createPlanRedeemer({ channel: () => c.ch, uuid: () => RID })(GRANT)
    c.answer({ type: PTY_PLAN_FRAME, rid: RID, ...body })
    await expect(out).resolves.toEqual({ ok: false })
  })

  it('the placeholder folders become the PTY’s real ones in argv, env values and file text', () => {
    const folder: PtyFolder = {
      id: 'p1',
      root: '/data/p1',
      workspace: '/data/p1/workspace',
      config: '/data/p1/config',
    }
    expect(placeFolders(`${PTY_PLAN_DIRS.config}/a ${PTY_PLAN_DIRS.config}/b`, folder)).toBe(
      '/data/p1/config/a /data/p1/config/b',
    )
    const placed = placePlan(planFor(), folder, (root, path) =>
      path.includes('..')
        ? null
        : `${root === 'config' ? folder.config : folder.workspace}/${path}`,
    )
    expect(placed).toEqual({
      args: ['--mcp-config', '/data/p1/config/mcp.json'],
      env: { CLAUDE_CONFIG_DIR: '/data/p1/config', GROVER_SESSION_TOKEN: 'tok-91b' },
      inherit: ['ANTHROPIC_API_KEY'],
      files: [{ root: 'config', path: 'mcp.json', text: '{"dir":"/data/p1/workspace"}' }],
      signals: [{ name: 'idle', file: '/data/p1/config/idle' }],
    })
  })
})

describe('a grant refused on the device socket spawns nothing', () => {
  let t: BridgeUnderTest
  afterEach(() => t.remove())

  it('a grant the API refuses (used, late, another device, an ended row) answers grant; nothing spawns', async () => {
    t = bridgeUnderTest({ plans: {} })
    await t.bridge.account('acct-dana')
    expect(await t.bridge.spawn(GRANT, SIZE)).toEqual({ ok: false, refused: 'grant' })
    expect(t.grants).toEqual([GRANT])
    expect(t.ptys).toEqual([])
    expect(t.folders.sweep(new Set())).toBe(0)
  })
})

describe('the device socket carries pty.plan (protocol 1.4)', () => {
  let r: Rig | undefined
  afterEach(async () => {
    await r?.close()
    r = undefined
  })

  it('with pty.plan negotiated, the ask goes up the device socket and its answer comes back', async () => {
    r = await rig(
      {},
      {
        welcome: ['hello', 'welcome', 'rpc', 'pty.plan'],
        plans: (ask) => ({ type: PTY_PLAN_FRAME, rid: ask.rid, plan: planFor() }),
      },
    )
    await r.pair()
    const ch = r.device.planChannel()
    await until(() => ch.ready())
    const out = await createPlanRedeemer({ channel: () => ch })(GRANT)
    expect(out).toEqual({ ok: true, plan: planFor() })
    expect(r.socket.asks).toEqual([{ type: PTY_PLAN_FRAME, rid: expect.any(String), grant: GRANT }])
    expect(r.socket.rejected).toEqual([])
  })

  it('the API refusing the grant on the socket is a refused grant', async () => {
    r = await rig(
      {},
      {
        welcome: ['hello', 'welcome', 'rpc', 'pty.plan'],
        plans: (ask) => ({ type: PTY_PLAN_FRAME, rid: ask.rid, refused: 'grant' }),
      },
    )
    await r.pair()
    const ch = r.device.planChannel()
    await until(() => ch.ready())
    await expect(createPlanRedeemer({ channel: () => ch })(GRANT)).resolves.toEqual({ ok: false })
  })

  it('an API whose welcome lacks pty.plan (or sends none) is never asked', async () => {
    r = await rig({}, { welcome: ['hello', 'welcome', 'rpc'] })
    await r.pair()
    await new Promise((res) => setTimeout(res, 100))
    const ch = r.device.planChannel()
    expect(ch.ready()).toBe(false)
    await expect(createPlanRedeemer({ channel: () => ch })(GRANT)).resolves.toEqual({ ok: false })
    expect(r.socket.asks).toEqual([])
  })
})
