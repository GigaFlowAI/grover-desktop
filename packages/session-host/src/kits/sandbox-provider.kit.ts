import { checkImplements, Unsupported } from '@grover/agent-session'
import {
  BOX_LABELS,
  BOX_USERS,
  NoBox,
  PROVIDER_METHODS,
  ProviderFull,
  providerCapabilities,
  providerEligible,
  providerFallbacks,
  sandboxProviderDescriptorSchema,
  STRONGEST_PROVIDER,
  type BoxRef,
  type BoxSpec,
  type SandboxProvider,
  type SandboxProviderEntry,
} from '../contracts/sandbox-provider'
import { KIT_DIAL, reader, until, type ProviderKitOptions } from './provider-kit-run'

export { providerKitOptions, type ProviderKitOptions } from './provider-kit-run'

// The SandboxProvider@1 conformance kit: every registered provider passes it
// (`sandbox-provider.kit.spec.ts` loops over the registry), recorded by default and live in the
// a Linux sandbox only. create → writeFiles → exec (as two uids when `users: multi`) →
// openPty round trip → reach → pause → resume (file kept; process kept iff `pause: memory`) →
// destroy leaves nothing in `list`; a capability's `none` throws Unsupported; the descriptor's
// capabilities are the instance's; dial-out per `egress`; the agent's env reaches it as its uid;
// file modes kept; background exec; keepAlive; live runs: no provider secret's value is in the box.

const enc = new TextEncoder()

export function sandboxProviderKit(entry: SandboxProviderEntry, o: ProviderKitOptions): void {
  const d = entry.descriptor
  const caps = providerCapabilities(d)
  const t = o.timeoutMs
  const dial = o.dial ?? KIT_DIAL
  const SPEC = (labels: Record<string, string> = {}): BoxSpec => ({
    template: 'grover-agent-session',
    size: { cpus: 1, memoryMb: 1024 },
    env: {},
    egressAllow: [new URL(dial.allowed).host],
    runMs: 10 * 60 * 1000,
    labels: { [BOX_LABELS.session]: 's-kit', [BOX_LABELS.chat]: 'chat-kit', ...labels },
  })
  const curl = (url: string): string[] => ['curl', '-sS', '-o', '/dev/null', '-m', '10', url]

  describe(`${o.label ?? d.id}: the SandboxProvider@1 kit`, () => {
    let p: SandboxProvider
    let made: BoxRef[]
    beforeEach(() => {
      p = o.open()
      made = []
    })
    afterEach(async () => {
      for (const ref of made) await p.destroy(ref).catch(() => undefined)
    })
    const create = async (spec: BoxSpec = SPEC()): Promise<BoxRef> => {
      const ref = await p.create(spec)
      made.push(ref)
      return ref
    }

    it('the descriptor is valid SandboxProvider@1 and the instance has every method', () => {
      expect(() => sandboxProviderDescriptorSchema.parse(d)).not.toThrow()
      expect(checkImplements('sandbox-provider', d.implements).major).toBe(1)
      for (const m of PROVIDER_METHODS) expect(typeof p[m]).toBe('function')
      expect(typeof p.keepAlive === 'function').toBe(caps.renew)
    })

    it('the descriptor’s capabilities are the instance’s', () => {
      expect(p.capabilities).toEqual(caps)
    })

    it('the provider can host a session: its capabilities leave the host core somewhere to run', () => {
      expect(providerEligible(caps)).toBe(true)
    })

    it(
      'the box dials out as `egress` says: anywhere, only to its allow-list, or nowhere',
      async () => {
        const ref = await create()
        const allowed = (await p.exec(ref, curl(dial.allowed))).code === 0
        const other = (await p.exec(ref, curl(dial.other))).code === 0
        expect({ allowed, other }).toEqual({
          allowed: caps.egress !== 'none',
          other: caps.egress === 'open',
        })
      },
      t,
    )

    it(
      'writeFiles keeps each file’s mode (0600 for a secret), and 0644 when none is given',
      async () => {
        const ref = await create()
        await p.writeFiles(ref, [
          { path: '/tmp/kit/secret.txt', bytes: enc.encode('s'), mode: 0o600 },
          { path: '/tmp/kit/plain.txt', bytes: enc.encode('p') },
        ])
        const mode = async (path: string) =>
          (await p.exec(ref, ['stat', '-c', '%a', path])).stdout.trim()
        expect(await mode('/tmp/kit/secret.txt')).toBe('600')
        expect(await mode('/tmp/kit/plain.txt')).toBe('644')
      },
      t,
    )

    it(
      'exec in the background resolves once started, and the command still runs',
      async () => {
        const ref = await create()
        const started = await p.exec(ref, ['touch', '/tmp/kit/background'], { background: true })
        expect(started.code).toBeNull()
        await until(async () => (await p.exec(ref, ['cat', '/tmp/kit/background'])).code === 0)
      },
      t,
    )

    it(
      'keepAlive renews a running box when the provider renews',
      async () => {
        const ref = await create()
        if (!caps.renew) return void expect(typeof p.keepAlive).toBe('undefined')
        if (!p.keepAlive) throw new Error('renew is declared but keepAlive is missing')
        await p.keepAlive(ref, 60_000)
        expect((await p.list(SPEC().labels)).map((b) => b.state)).toEqual(['running'])
        await p.destroy(ref)
        await expect(p.keepAlive(ref, 60_000)).rejects.toBeInstanceOf(NoBox)
      },
      t,
    )

    it('every capability below its strongest has a fallback', () => {
      const got = providerFallbacks(caps).map((f) => f.capability)
      for (const k of Object.keys(STRONGEST_PROVIDER) as (keyof typeof STRONGEST_PROVIDER)[])
        expect({ k, fallback: got.includes(k) }).toEqual({
          k,
          fallback: caps[k] !== STRONGEST_PROVIDER[k],
        })
    })

    it(
      'create → writeFiles → exec reads the file back, and the box is listed by its labels',
      async () => {
        const ref = await create()
        expect(ref.provider).toBe(d.id)
        expect(await p.list({ [BOX_LABELS.session]: 's-kit' })).toEqual([
          { ref, state: 'running', labels: SPEC().labels },
        ])
        expect(await p.list({ [BOX_LABELS.session]: 'someone-else' })).toEqual([])
        await p.writeFiles(ref, [
          { path: '/tmp/kit/dir/note.txt', bytes: enc.encode('kept'), mode: 0o600 },
        ])
        const read = await p.exec(ref, ['cat', '/tmp/kit/dir/note.txt'])
        expect(read).toMatchObject({ code: 0, stdout: 'kept' })
      },
      t,
    )

    it(
      'exec runs as the host’s uid and the agent’s when users are multi; a single-user box refuses',
      async () => {
        const ref = await create()
        const as = (user: string) => p.exec(ref, ['id', '-un'], { user })
        if (caps.users === 'multi') {
          expect((await as(BOX_USERS.host)).stdout.trim()).toBe(BOX_USERS.host)
          expect((await as(BOX_USERS.agent)).stdout.trim()).toBe(BOX_USERS.agent)
        } else await expect(as(BOX_USERS.agent)).rejects.toBeInstanceOf(Unsupported)
      },
      t,
    )

    it(
      'a PTY round trip, or Unsupported when the provider has no PTY',
      async () => {
        const ref = await create()
        const open = () =>
          p.openPty(ref, { argv: ['cat'], env: {}, cwd: '/tmp', size: { cols: 80, rows: 24 } })
        if (caps.pty === 'none')
          return void (await expect(open()).rejects.toBeInstanceOf(Unsupported))
        const pty = await open()
        const seen = reader(pty)
        pty.write(enc.encode('ping-kit\n'))
        await until(() => seen().includes('ping-kit'))
        pty.resize({ cols: 100, rows: 30 })
        await pty.kill()
        expect(await pty.exited).toMatchObject({ how: 'exit' })
      },
      t,
    )

    it(
      'reach gives a URL or a channel, or Unsupported when the relay can only read the PTY',
      async () => {
        const ref = await create()
        if (caps.reach === 'pty-only')
          return void (await expect(p.reach(ref, 7000)).rejects.toBeInstanceOf(Unsupported))
        const r = await p.reach(ref, 7000)
        expect(r.kind).toBe(caps.reach === 'public-url' ? 'url' : 'channel')
      },
      t,
    )

    it(
      'pause and resume keep the files, and the processes only when the pause keeps memory',
      async () => {
        const ref = await create()
        if (caps.pause === 'none') {
          await expect(p.pause(ref)).rejects.toBeInstanceOf(Unsupported)
          await expect(p.resume(ref)).rejects.toBeInstanceOf(Unsupported)
          return
        }
        await p.writeFiles(ref, [{ path: '/tmp/kit/kept.txt', bytes: enc.encode('kept') }])
        const pty =
          caps.pty === 'native'
            ? await p.openPty(ref, {
                argv: ['cat'],
                env: {},
                cwd: '/tmp',
                size: { cols: 80, rows: 24 },
              })
            : null
        await p.pause(ref)
        expect((await p.list(SPEC().labels)).map((b) => b.state)).toEqual(['paused'])
        await p.resume(ref)
        expect((await p.list(SPEC().labels)).map((b) => b.state)).toEqual(['running'])
        expect((await p.exec(ref, ['cat', '/tmp/kit/kept.txt'])).stdout).toBe('kept')
        if (!pty) return
        if (caps.pause === 'memory') {
          const seen = reader(pty)
          pty.write(enc.encode('after-resume\n'))
          await until(() => seen().includes('after-resume'))
          await pty.kill()
        } else expect(await pty.exited).toEqual({ how: 'lost' })
      },
      t,
    )

    it(
      'destroy leaves nothing in list and the other box alone, twice is fine, and the box is gone',
      async () => {
        const a = await create(SPEC({ [BOX_LABELS.session]: 's-kit-a' }))
        const two = caps.maxConcurrent === null || caps.maxConcurrent >= 2
        const b = two ? await create(SPEC({ [BOX_LABELS.session]: 's-kit-b' })) : null
        await p.destroy(a)
        await p.destroy(a)
        expect((await p.list({ [BOX_LABELS.chat]: 'chat-kit' })).map((x) => x.ref)).toEqual(
          b ? [b] : [],
        )
        if (b) await p.destroy(b)
        expect(await p.list({ [BOX_LABELS.chat]: 'chat-kit' })).toEqual([])
        await expect(p.exec(a, ['true'])).rejects.toBeInstanceOf(NoBox)
      },
      t,
    )

    it(
      'the agent’s env reaches the box as the agent’s uid; a provider that injects by file refuses it',
      async () => {
        const spec = { ...SPEC(), env: { KIT_AGENT_KEY: 'kit-value-5a1' } }
        if (caps.authInjection === 'file')
          return void (await expect(p.create(spec)).rejects.toBeInstanceOf(Unsupported))
        const ref = await create(spec)
        expect(ref.provider).toBe(d.id)
        const user = caps.users === 'multi' ? { user: BOX_USERS.agent } : {}
        const env = (await p.exec(ref, ['env'], user)).stdout
        expect(env.split('\n')).toContain('KIT_AGENT_KEY=kit-value-5a1')
      },
      t,
    )

    it(
      'past its own limit of boxes a provider says it is full',
      async () => {
        const cap = caps.maxConcurrent
        if (cap === null || cap > 3) return
        for (let i = 0; i < cap; i++) await create(SPEC({ [BOX_LABELS.session]: `s-kit-${i}` }))
        await expect(p.create(SPEC({ [BOX_LABELS.session]: 's-kit-over' }))).rejects.toBeInstanceOf(
          ProviderFull,
        )
      },
      t,
    )

    it(
      'live runs only: no value of the provider’s secrets is in the box',
      async () => {
        if (!o.secrets) return
        const ref = await create()
        const env = (await p.exec(ref, ['env'])).stdout
        const files = (await p.exec(ref, ['sh', '-c', 'cat /proc/*/environ 2>/dev/null; true']))
          .stdout
        for (const name of d.secrets) {
          const v = o.secrets(name)
          if (v)
            expect({ name, inBox: env.includes(v) || files.includes(v) }).toEqual({
              name,
              inBox: false,
            })
        }
      },
      t,
    )
  })
}
