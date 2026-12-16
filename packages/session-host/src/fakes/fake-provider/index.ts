import { Unsupported } from '@grover/agent-session'
import {
  NoBox,
  ProviderFull,
  providerCapabilities,
  STRONGEST_PROVIDER,
  type BoxFile,
  type BoxRef,
  type BoxSpec,
  type ExecOptions,
  type ExecResult,
  type ListedBox,
  type ProviderCapabilities,
  type ProviderPty,
  type PtyOpen,
  type Reach,
  type ReachChannel,
  type SandboxProvider,
  type SandboxProviderDescriptor,
  type SandboxProviderEntry,
} from '../../contracts/sandbox-provider'
import { EchoPty } from '../echo-pty'

// The fake sandbox provider (tests only; registered by the specs that need it, never in
// `providers/index.ts`). Boxes in memory; its capabilities are settable, so SandboxHost's spec and
// the provider kit run every fallback. Exec knows a handful of commands: `cat <file>`, `touch
// <file>`, `stat -c %a <file>`, `curl … <url>` (dials per `egress` and the spec's `egressAllow`),
// `id -un`, `env`, `true`, `false`, and `sh -c …` (which does nothing). Its recording is itself.

const ID = 'fake'

interface Box {
  readonly ref: BoxRef
  readonly labels: Readonly<Record<string, string>>
  readonly env: Readonly<Record<string, string>>
  readonly egressAllow: readonly string[]
  readonly files: Map<string, { readonly bytes: Uint8Array; readonly mode: number }>
  readonly ptys: Set<EchoPty>
  state: 'running' | 'paused'
}

const dec = new TextDecoder()

class FakeSandbox implements SandboxProvider {
  readonly keepAlive?: (ref: BoxRef, ms: number) => Promise<void>
  private readonly boxes = new Map<string, Box>()
  private seq = 0

  constructor(readonly capabilities: ProviderCapabilities) {
    if (capabilities.renew) this.keepAlive = (ref) => this.running(ref).then(() => undefined)
  }

  create(spec: BoxSpec): Promise<BoxRef> {
    const c = this.capabilities
    if (c.authInjection === 'file' && Object.keys(spec.env).length)
      return Promise.reject(new Unsupported('sandbox-provider', ID, 'put a credential in env'))
    if (c.maxConcurrent !== null && this.boxes.size >= c.maxConcurrent)
      return Promise.reject(new ProviderFull(`${ID}: ${c.maxConcurrent} boxes at once`))
    const ref = { provider: ID, id: `box-${++this.seq}` }
    this.boxes.set(ref.id, {
      ref,
      labels: { ...spec.labels },
      env: { ...spec.env },
      egressAllow: [...(spec.egressAllow ?? [])],
      files: new Map(),
      ptys: new Set(),
      state: 'running',
    })
    return Promise.resolve(ref)
  }

  async openPty(ref: BoxRef, o: PtyOpen): Promise<ProviderPty> {
    if (this.capabilities.pty === 'none')
      throw new Unsupported('sandbox-provider', ID, 'open a PTY')
    this.asUser(o.user)
    const box = await this.running(ref)
    const pty = new EchoPty(o.size)
    box.ptys.add(pty)
    return pty
  }

  async exec(ref: BoxRef, argv: readonly string[], o: ExecOptions = {}): Promise<ExecResult> {
    const user = this.asUser(o.user)
    const box = await this.running(ref)
    if (!o.background) return this.run(box, user, argv, o)
    setTimeout(() => void this.run(box, user, argv, o), 5)
    return { code: null, stdout: '', stderr: '' }
  }

  async writeFiles(ref: BoxRef, files: readonly BoxFile[]): Promise<void> {
    const box = await this.running(ref)
    for (const f of files)
      box.files.set(f.path, { bytes: new Uint8Array(f.bytes), mode: f.mode ?? 0o644 })
  }

  async reach(ref: BoxRef, port: number): Promise<Reach> {
    const reach = this.capabilities.reach
    if (reach === 'pty-only') throw new Unsupported('sandbox-provider', ID, 'be reached on a port')
    await this.running(ref)
    if (reach === 'public-url')
      return { kind: 'url', url: `https://${ref.id}-${port}.sandbox.example.test`, headers: {} }
    return { kind: 'channel', open: () => Promise.resolve(loopback()) }
  }

  async pause(ref: BoxRef): Promise<void> {
    if (this.capabilities.pause === 'none') throw new Unsupported('sandbox-provider', ID, 'pause')
    const box = await this.running(ref)
    box.state = 'paused'
    if (this.capabilities.pause !== 'memory') for (const p of box.ptys) p.lose()
  }

  resume(ref: BoxRef): Promise<void> {
    if (this.capabilities.pause === 'none')
      return Promise.reject(new Unsupported('sandbox-provider', ID, 'resume'))
    const box = this.boxes.get(ref.id)
    if (!box) return Promise.reject(new NoBox(ref))
    box.state = 'running'
    return Promise.resolve()
  }

  async destroy(ref: BoxRef): Promise<void> {
    const box = this.boxes.get(ref.id)
    if (!box) return
    for (const p of box.ptys) await p.kill()
    this.boxes.delete(ref.id)
  }

  list(labels: Readonly<Record<string, string>>): Promise<readonly ListedBox[]> {
    const wanted = Object.entries(labels)
    return Promise.resolve(
      [...this.boxes.values()]
        .filter((b) => wanted.every(([k, v]) => b.labels[k] === v))
        .map((b) => ({ ref: b.ref, state: b.state, labels: { ...b.labels } })),
    )
  }

  private run(box: Box, user: string, argv: readonly string[], o: ExecOptions): ExecResult {
    const [cmd, ...args] = argv
    const ok = (stdout: string): ExecResult => ({ code: 0, stdout, stderr: '' })
    const fail = (code: number, stderr: string): ExecResult => ({ code, stdout: '', stderr })
    switch (cmd) {
      case 'cat': {
        const f = box.files.get(args[0] ?? '')
        return f ? ok(dec.decode(f.bytes)) : fail(1, 'no such file')
      }
      case 'touch':
        box.files.set(args[0] ?? '', { bytes: new Uint8Array(), mode: 0o644 })
        return ok('')
      case 'stat': {
        const f = box.files.get(args.at(-1) ?? '')
        return f ? ok(`${f.mode.toString(8)}\n`) : fail(1, 'no such file')
      }
      case 'curl': {
        const host = new URL(args.at(-1) ?? '').host
        const egress = this.capabilities.egress
        const allowed =
          egress === 'open' || (egress === 'allow-list' && box.egressAllow.includes(host))
        return allowed ? ok('') : fail(7, `could not connect to ${host}`)
      }
      case 'id':
        return ok(`${user}\n`)
      case 'env':
        return ok(
          Object.entries({ ...box.env, ...o.env })
            .map(([k, v]) => `${k}=${v}\n`)
            .join(''),
        )
      case 'true':
      case 'sh':
        return ok('')
      case 'false':
        return fail(1, '')
      default:
        return fail(127, `${cmd ?? ''}: not found`)
    }
  }

  /** The uid a command runs as; Unsupported when the box has one user and another is asked for. */
  private asUser(user: string | undefined): string {
    if (user === undefined) return 'root'
    if (this.capabilities.users === 'single')
      throw new Unsupported('sandbox-provider', ID, `run as ${user}`)
    return user
  }

  private running(ref: BoxRef): Promise<Box> {
    const box = this.boxes.get(ref.id)
    if (!box) return Promise.reject(new NoBox(ref))
    if (box.state !== 'running') return Promise.reject(new Error(`${ID} box ${ref.id} is paused`))
    return Promise.resolve(box)
  }
}

/** A channel that answers each message with itself. */
function loopback(): ReachChannel {
  const listeners: ((text: string) => void)[] = []
  return {
    send: (text) => listeners.forEach((l) => l(text)),
    onMessage: (l) => void listeners.push(l),
    close: () => void listeners.splice(0),
  }
}

/** The fake provider's registry entry, at the strongest capabilities unless the spec sets some (offline either way). */
export function fakeProvider(
  capabilities: Partial<ProviderCapabilities> = {},
): SandboxProviderEntry {
  const descriptor: SandboxProviderDescriptor = {
    id: ID,
    title: 'Fake sandbox',
    implements: { contract: 'sandbox-provider', major: 1, minor: 0 },
    secrets: [],
    capabilities: { ...STRONGEST_PROVIDER, ...capabilities },
  }
  const make = () => new FakeSandbox(providerCapabilities(descriptor))
  return { descriptor, open: make, recorded: make }
}
