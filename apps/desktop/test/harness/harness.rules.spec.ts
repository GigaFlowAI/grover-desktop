import { launchArgs, needsNoSandbox } from './launch'
import { entries } from '../../scripts/bundle.cjs'
import { MODULES, compose, createPorts, type DesktopModule } from '../../src/main/compose'
import { fakeTabs } from '../../src/fakes'

// the harness pieces the shell, tabs and device specs stand on.
describe('the e2e launcher', () => {
  it('--no-sandbox only in a container, or when asked', () => {
    expect(needsNoSandbox({}, false, 1000)).toBe(false)
    expect(needsNoSandbox({}, true, 1000)).toBe(true)
    expect(needsNoSandbox({}, false, 0)).toBe(true)
    expect(needsNoSandbox({ GROVER_DESKTOP_NO_SANDBOX: '1' }, false, 1000)).toBe(true)
    expect(needsNoSandbox({ GROVER_DESKTOP_NO_SANDBOX: '0' }, true, 0)).toBe(false)
  })

  it('the main file comes first, the flags after', () => {
    expect(launchArgs({ main: '/x/main.js', args: ['--foo'] })[0]).toBe('/x/main.js')
    expect(launchArgs({ main: '/x/main.js', args: ['--foo'] }).at(-1)).toBe('--foo')
  })
})

describe('the bundle script', () => {
  it('with no entry on disk there is nothing to bundle', () => {
    expect(entries([], () => false)).toEqual({})
  })

  it('it bundles the main and preload entries that exist', () => {
    expect(entries([], (p) => p === 'src/main/index.ts')).toEqual({ main: 'src/main/index.ts' })
    expect(entries([], () => true)).toEqual({
      main: 'src/main/index.ts',
      preload: 'src/preload/index.ts',
      'canvas-preload': 'src/preload/canvas.ts',
      // Each pty@1 PTY's utilityProcess entry.
      'pty-host': 'src/main/pty/pty-entry.ts',
    })
  })

  it('entries named on the command line replace the defaults', () => {
    expect(entries(['src/a/b.ts'])).toEqual({ b: 'src/a/b.ts' })
  })
})

describe('compose.ts is the one list of modules', () => {
  const deps = () => ({
    origin: 'https://app.example.test',
    identity: 'Grover-Desktop/0.0.0 (linux)',
    log: () => undefined,
    ports: createPorts(),
  })
  const mod = (name: string, order: string[]): DesktopModule => ({
    name,
    register: () => (order.push(`+${name}`), () => void order.push(`-${name}`)),
  })

  // Each module is one line of `MODULES`, so the list is not empty by design. What it protects
  // is that the list stays the one place modules are named: only known modules, each once,
  // in an order that gives a port's provider (tabs) before the modules that need it (shell, device).
  // A new module is a deliberate edit to KNOWN_MODULES here, in the change that adds it: the
  // capability registry after the shell's menu and before the device that sends its manifest; the
  // browser module, a person's own tabs, before the shell that binds it; the PTY module before the
  // shell whose bridge uses it, and before the device that answers its plans; updates
  // before the shell too, whose bridge offers the update to the page.
  const KNOWN_MODULES = [
    'tabs',
    'browser',
    'pty',
    'updates',
    'shell',
    'capabilities',
    'device',
  ] as const

  it('the list holds only known modules, each once, in the allowed order', () => {
    const names = MODULES.map((m) => m.name)
    expect(names.filter((n) => !(KNOWN_MODULES as readonly string[]).includes(n))).toEqual([])
    expect(new Set(names).size).toBe(names.length)
    const order = names.map((n) => KNOWN_MODULES.indexOf(n as (typeof KNOWN_MODULES)[number]))
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('registers in list order and stops in the opposite order', async () => {
    const order: string[] = []
    const app = await compose(deps(), [
      mod('tabs', order),
      mod('shell', order),
      mod('device', order),
    ])
    expect(app.names).toEqual(['tabs', 'shell', 'device'])
    await app.stop()
    expect(order).toEqual(['+tabs', '+shell', '+device', '-device', '-shell', '-tabs'])
  })

  it('a module takes the port an earlier one provided; a missing port is a wiring error naming it', async () => {
    const tabs = fakeTabs()
    let got: unknown
    const provider: DesktopModule = { name: 'tabs', register: (d) => d.ports.provide('tabs', tabs) }
    const user: DesktopModule = {
      name: 'shell',
      register: (d) => void (got = d.ports.need('tabs')),
    }
    await compose(deps(), [provider, user])
    expect(got).toBe(tabs)
    await expect(compose(deps(), [user, provider])).rejects.toThrow(/tabs/)
  })

  it('a module listed twice, or a port provided twice, is refused', async () => {
    const order: string[] = []
    await expect(compose(deps(), [mod('a', order), mod('a', order)])).rejects.toThrow(/twice/)
    const p = createPorts()
    p.provide('tabs', fakeTabs())
    expect(() => p.provide('tabs', fakeTabs())).toThrow(/already/)
  })
})

describe('compose rolls back and stops once', () => {
  const deps = {
    origin: 'https://app.example.test',
    identity: 'Grover-Desktop/0.0.0 (linux)',
    log: () => undefined,
    ports: createPorts(),
  }
  it('a module that throws stops the ones before it', async () => {
    const order: string[] = []
    const ok: DesktopModule = { name: 'a', register: () => () => void order.push('-a') }
    const bad: DesktopModule = {
      name: 'b',
      register: () => {
        throw new Error('boom')
      },
    }
    await expect(compose(deps, [ok, bad])).rejects.toThrow('boom')
    expect(order).toEqual(['-a'])
  })

  it('stop twice stops each module once', async () => {
    const order: string[] = []
    const m: DesktopModule = { name: 'a', register: () => () => void order.push('-a') }
    const app = await compose(deps, [m])
    await app.stop()
    await app.stop()
    expect(order).toEqual(['-a'])
  })
})
