import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  agentSessionHeartbeatFrameSchema,
  deviceFrameSchema,
  helloFrameSchema,
  LOCAL_FRAME_MAX,
  manifestFrameSchema,
  quittingFrameSchema,
  readDeviceFrame,
  readServerFrame,
  serverFrameSchema,
} from './frames'
import * as protocol from './index'
import {
  PTY_PLAN_ARG_MAX,
  PTY_PLAN_DIRS,
  PTY_PLAN_ENV_MAX,
  ptyGrantSchema,
  ptyPlanAnswerFrameSchema,
  ptyPlanAskFrameSchema,
  ptyPlanSchema,
} from './pty-plan'

const FIXTURES = join(__dirname, '..', 'fixtures')
const read = (p: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(FIXTURES, p), 'utf8')) as Record<string, unknown>
const list = (dir: string): string[] => readdirSync(join(FIXTURES, dir)).map((f) => join(dir, f))
const DESKTOP = { vendor: 'grover-desktop' }
const up = (minor: string): string[] =>
  readdirSync(join(FIXTURES, minor, 'up')).flatMap((v) => list(join(minor, 'up', v)))

describe('hello and updates, one mechanism', () => {
  it('hello is { type, protocol, manifest, tools, name? }: no platform, helperVersion, osVersion, permissions or paused', () => {
    expect(Object.keys(helloFrameSchema.shape).sort()).toEqual(
      ['manifest', 'name', 'protocol', 'tools', 'type'].sort(),
    )
    const hello = read('1.0/up/grover-desktop/hello-macos.json')
    for (const old of [
      { platform: 'macos' },
      { helperVersion: '1.4.0' },
      { osVersion: '15.2' },
      { permissions: {} },
      { paused: false },
    ])
      expect(helloFrameSchema.safeParse({ ...hello, ...old }).success).toBe(false)
  })

  it('the manifest frame carries the whole manifest and replaces the paused frame', () => {
    expect(Object.keys(manifestFrameSchema.shape).sort()).toEqual(['manifest', 'type'])
    expect(
      manifestFrameSchema.parse(read('1.0/up/imessage/manifest.json')).manifest.capabilities[
        'texts.read'
      ]?.paused,
    ).toBe(true)
    expect(deviceFrameSchema.safeParse({ type: 'paused', paused: true }).success).toBe(false)
    expect(deviceFrameSchema.options.map((o) => o.shape.type.value).sort()).toEqual(
      [
        'agent_session.heartbeat',
        'changed',
        'hello',
        'manifest',
        'pty.plan',
        'quitting',
        'rpc',
      ].sort(),
    )
  })

  it.each([
    ...up('1.0'),
    ...up('1.1'),
    ...up('1.2'),
    ...up('1.3'),
    ...up('1.4'),
    ...up('1.5'),
    ...up('1.6'),
  ])('%s is a frame a device sends (strict)', (f) => {
    expect(deviceFrameSchema.safeParse(read(f)).error).toBeUndefined()
  })

  it('the heartbeat names one session and nothing else, and is read as itself', () => {
    const beat = read('1.4/up/grover-desktop/agent-session-heartbeat.json')
    expect(Object.keys(agentSessionHeartbeatFrameSchema.shape).sort()).toEqual([
      'sessionId',
      'type',
    ])
    expect(agentSessionHeartbeatFrameSchema.safeParse({ ...beat, token: 'x' }).success).toBe(false)
    expect(agentSessionHeartbeatFrameSchema.safeParse({ ...beat, sessionId: '' }).success).toBe(
      false,
    )
    expect(readDeviceFrame(beat as never, DESKTOP)).toEqual({ ok: true, frame: beat, ignored: [] })
    // Tolerant receive: an extra field is stripped; a beat with no session is unreadable.
    expect(readDeviceFrame({ ...beat, at: 1 }, DESKTOP)).toEqual({
      ok: true,
      frame: beat,
      ignored: [],
    })
    expect(readDeviceFrame({ type: 'agent_session.heartbeat' }, DESKTOP)).toEqual({
      ok: false,
      why: 'unreadable',
    })
  })

  it.each([
    ...list('1.0/down'),
    ...list('1.1/down'),
    ...list('1.2/down'),
    ...list('1.3/down'),
    ...list('1.4/down'),
    ...list('1.5/down'),
    ...list('1.6/down'),
  ])('%s is a frame a server sends (strict)', (f) => {
    expect(serverFrameSchema.safeParse(read(f)).error).toBeUndefined()
  })

  it('quitting is a frame of its own, with nothing in it, read as itself', () => {
    expect(quittingFrameSchema.safeParse({ type: 'quitting', why: 'x' }).success).toBe(false)
    expect(readDeviceFrame(read('1.1/up/grover-desktop/quitting.json') as never, DESKTOP)).toEqual({
      ok: true,
      frame: { type: 'quitting' },
      ignored: [],
    })
    // Tolerant receive: a newer app's extra field is stripped, never a reason to drop the frame.
    expect(readDeviceFrame({ type: 'quitting', at: 1 }, DESKTOP)).toMatchObject({
      ok: true,
      frame: { type: 'quitting' },
    })
  })

  it('a manifest frame reads as the new state of the device, pause included', () => {
    const r = readDeviceFrame(read('1.0/up/imessage/manifest.json') as never, {
      vendor: 'imessage',
    })
    expect(r.ok && r.frame.type).toBe('manifest')
    if (r.ok && r.frame.type === 'manifest')
      expect(Object.values(r.frame.manifest.capabilities).every((c) => c?.paused)).toBe(true)
  })
})

describe('the pre-protocol frames are gone; the manifest is the only gate', () => {
  // What the Swift helper and the desktop's first dev builds sent before protocol 1.0.
  const oldHello = {
    type: 'hello',
    helperVersion: '0.1.0',
    osVersion: '14.5',
    permissions: { full_disk_access: 'granted', automation_messages: 'unknown' },
    paused: false,
    tools: [],
  }

  it('a pre-protocol hello is unreadable, whoever sends it: it never becomes a manifest', () => {
    for (const sender of [{ vendor: 'imessage' }, DESKTOP])
      for (const hello of [oldHello, { ...oldHello, platform: 'macos', vendor: 'grover-desktop' }])
        expect(readDeviceFrame(hello, sender)).toEqual({ ok: false, why: 'unreadable' })
  })

  it('the old Pause frame is a type this build doesn’t know: ignored, never a pause', () => {
    expect(readDeviceFrame({ type: 'paused', paused: true }, { vendor: 'imessage' })).toEqual({
      ok: false,
      why: 'unknown_type',
      type: 'paused',
    })
  })

  it('the package exports no pre-protocol name', () => {
    expect(Object.keys(protocol).filter((k) => /legacy/i.test(k))).toEqual([])
  })
})

describe('pty.plan, a launch grant redeemed for a plan (1.4)', () => {
  const ask = read('1.4/up/grover-desktop/pty-plan.json')
  const answer = read('1.4/down/pty-plan.json')
  const refused = read('1.4/down/pty-plan-refused.json')

  it('the ask is { type, rid, grant }; a grant is base64url of 32 to 128 characters', () => {
    expect(ptyPlanAskFrameSchema.parse(ask)).toEqual(ask)
    expect(ptyGrantSchema.safeParse('a'.repeat(31)).success).toBe(false)
    expect(ptyGrantSchema.safeParse('a'.repeat(129)).success).toBe(false)
    expect(ptyGrantSchema.safeParse(`${'a'.repeat(42)}=`).success).toBe(false)
    expect(ptyPlanAskFrameSchema.safeParse({ ...ask, extra: 1 }).success).toBe(false)
  })

  it('an answer carries exactly one of plan and refused', () => {
    expect(ptyPlanAnswerFrameSchema.safeParse(answer).success).toBe(true)
    expect(ptyPlanAnswerFrameSchema.safeParse(refused).success).toBe(true)
    expect(ptyPlanAnswerFrameSchema.safeParse({ ...answer, refused: 'grant' }).success).toBe(false)
    expect(
      ptyPlanAnswerFrameSchema.safeParse({ type: 'pty.plan', rid: answer['rid'] }).success,
    ).toBe(false)
    expect(serverFrameSchema.safeParse({ ...answer, refused: 'grant' }).success).toBe(false)
  })

  it('a plan is strict: binary and env names are bounded, file roots are workspace or config', () => {
    const plan = ptyPlanSchema.parse(answer['plan'])
    expect(plan.signals).toEqual([{ name: 'idle', file: 'idle' }])
    expect(ptyPlanSchema.safeParse({ ...plan, binary: '/usr/bin/claude' }).success).toBe(false)
    expect(ptyPlanSchema.safeParse({ ...plan, env: { 'lower-case': 'x' } }).success).toBe(false)
    expect(ptyPlanSchema.safeParse({ ...plan, inherit: ['A=B'] }).success).toBe(false)
    const tooMany = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`E${i}`, 'x']))
    expect(ptyPlanSchema.safeParse({ ...plan, env: tooMany }).success).toBe(false)
    expect(
      ptyPlanSchema.safeParse({ ...plan, files: [{ root: 'home', path: 'x', text: '' }] }).success,
    ).toBe(false)
    expect(ptyPlanSchema.safeParse({ ...plan, prompt: 'hi' }).success).toBe(false)
    // A file and a signal stay inside their root: never absolute, `..`, `.`, empty, `\` or NUL.
    for (const bad of ['/etc/passwd', '../x', 'a/../../x', './x', 'a//b', 'a\\b', 'a\0b', ''])
      for (const p of [
        { ...plan, files: [{ root: 'config', path: bad, text: '' }] },
        { ...plan, signals: [{ name: 'idle', file: bad }] },
      ])
        expect(ptyPlanSchema.safeParse(p).success).toBe(false)
    expect(
      ptyPlanSchema.safeParse({ ...plan, files: [{ root: 'config', path: 'a/b.json', text: '' }] })
        .success,
    ).toBe(true)
    expect(PTY_PLAN_DIRS).toEqual({
      workspace: '/__grover__/workspace',
      config: '/__grover__/config',
    })
  })

  it('one argv entry may be 32,000 characters (it was 8,000); one env value stays at 8,000', () => {
    const plan = ptyPlanSchema.parse(answer['plan'])
    expect(PTY_PLAN_ARG_MAX).toBe(32_000)
    expect(PTY_PLAN_ENV_MAX).toBe(8_000)
    const arg = (n: number) => ({ ...plan, argv: ['--append-system-prompt', 'a'.repeat(n)] })
    expect(ptyPlanSchema.safeParse(arg(8_001)).success).toBe(true)
    expect(ptyPlanSchema.safeParse(arg(PTY_PLAN_ARG_MAX)).success).toBe(true)
    expect(ptyPlanSchema.safeParse(arg(PTY_PLAN_ARG_MAX + 1)).success).toBe(false)
    const env = (n: number) => ({ ...plan, env: { GROVER_X: 'a'.repeat(n) } })
    expect(ptyPlanSchema.safeParse(env(PTY_PLAN_ENV_MAX)).success).toBe(true)
    expect(ptyPlanSchema.safeParse(env(PTY_PLAN_ENV_MAX + 1)).success).toBe(false)
    // The whole frame stays far under the socket's 2 MB frame limit.
    const frame = { ...answer, plan: arg(PTY_PLAN_ARG_MAX) }
    expect(readServerFrame(frame as never)).toMatchObject({ ok: true })
    expect(JSON.stringify(frame).length).toBeLessThan(LOCAL_FRAME_MAX / 10)
  })

  it('both sides read pty.plan tolerantly: unknown fields stripped, malformed unreadable', () => {
    expect(readDeviceFrame({ ...ask, at: 1 }, DESKTOP)).toEqual({
      ok: true,
      frame: ask,
      ignored: [],
    })
    expect(readDeviceFrame({ ...ask, grant: 'short' }, DESKTOP)).toEqual({
      ok: false,
      why: 'unreadable',
    })
    const plan = answer['plan'] as Record<string, unknown>
    const read1 = readServerFrame({ ...answer, plan: { ...plan, newer: true }, at: 1 })
    expect(read1).toEqual({ ok: true, frame: answer, ignored: [] })
    expect(readServerFrame(refused as never)).toEqual({ ok: true, frame: refused, ignored: [] })
    expect(readServerFrame({ ...answer, refused: 'grant' })).toEqual({
      ok: false,
      why: 'unreadable',
    })
    expect(readServerFrame({ ...refused, refused: 'other' })).toEqual({
      ok: false,
      why: 'unreadable',
    })
  })
})

describe('the computer’s own name on hello', () => {
  const hello = read('1.0/up/grover-desktop/hello-macos.json')
  const nameOf = (name: unknown) => {
    const r = readDeviceFrame({ ...hello, name } as never, DESKTOP)
    return r.ok && r.frame.type === 'hello' ? (r.frame.name ?? null) : 'refused'
  }

  it('a name is read; one that doesn’t fit is dropped, never the hello', () => {
    expect(nameOf('Dana’s MacBook Pro')).toBe('Dana’s MacBook Pro')
    expect(nameOf(undefined)).toBeNull()
    expect(nameOf('')).toBeNull()
    expect(nameOf('x'.repeat(81))).toBeNull()
    expect(nameOf(7)).toBeNull()
  })
})
