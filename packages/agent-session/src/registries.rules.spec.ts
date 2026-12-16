import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { ADAPTERS, makeAdapterRegistry } from './adapters'
import {
  SESSION_TOKEN_ENV,
  type AgentAdapter,
  type AgentAdapterDescriptor,
} from './contracts/agent-adapter'
import { IMPLEMENTATION_ID, RegistryError } from './contracts/registry'
import { HOST_KINDS } from './contracts/tab-protocol'
import { makeStoreRegistry, STORES } from './stores'
import { FAKE_AGENT, FAKE_STORE } from './testing'

// one registry each for adapters and stores here (providers: @grover/session-host), keyed by
// an id of `^[a-z][a-z0-9-]{0,30}$`, duplicates refused; each implementation is one folder named by
// its id; session hosts are a closed pair with no registry.

const codeOf = (f: () => unknown): string => {
  try {
    f()
    return 'ok'
  } catch (e) {
    if (e instanceof RegistryError) return e.code
    throw e
  }
}

const adapterWith = (patch: Partial<AgentAdapterDescriptor>): AgentAdapter => ({
  ...FAKE_AGENT,
  descriptor: { ...FAKE_AGENT.descriptor, ...patch },
})

const folders = (dir: string): string[] =>
  readdirSync(dir).filter((n) => statSync(join(dir, n)).isDirectory())

describe('registries', () => {
  it('an id is lowercase words joined by dashes, at most 31 characters', () => {
    for (const ok of ['claude-code', 'cloud-vm', 'a', 'git-mirror'])
      expect(IMPLEMENTATION_ID.test(ok)).toBe(true)
    for (const bad of ['', 'Claude', '2fast', 'has space', 'a_b', 'x'.repeat(32), '-a'])
      expect(IMPLEMENTATION_ID.test(bad)).toBe(false)
    expect(codeOf(() => makeAdapterRegistry([adapterWith({ id: 'Not-An-Id' })]))).toBe('bad-id')
  })

  it('a duplicate id is refused', () => {
    expect(codeOf(() => makeAdapterRegistry([FAKE_AGENT, FAKE_AGENT]))).toBe('duplicate')
    expect(codeOf(() => makeStoreRegistry([FAKE_STORE, FAKE_STORE]))).toBe('duplicate')
  })

  it('a descriptor that does not match its contract is refused at registration', () => {
    expect(
      codeOf(() => makeAdapterRegistry([adapterWith({ toolLimit: 'sometimes' as 'none' })])),
    ).toBe('malformed')
  })

  it('a descriptor may not declare an env name the host sets, a credential, the token or a loader variable', () => {
    for (const name of [
      'PATH',
      'HOME',
      SESSION_TOKEN_ENV,
      'FAKE_AGENT_API_KEY',
      'LD_PRELOAD',
      'LD_LIBRARY_PATH',
      'DYLD_INSERT_LIBRARIES',
      'NODE_OPTIONS',
      'BASH_ENV',
      'PYTHONSTARTUP',
    ])
      expect({
        name,
        code: codeOf(() => makeAdapterRegistry([adapterWith({ env: [name] })])),
      }).toEqual({
        name,
        code: 'malformed',
      })
    expect(codeOf(() => makeAdapterRegistry([adapterWith({ env: ['FAKE_AGENT_HOME'] })]))).toBe(
      'ok',
    )
  })

  it('an MCP config format is an id, so a new format is not a contract change', () => {
    const mcp = FAKE_AGENT.descriptor.mcp
    if (!mcp) throw new Error('the fake agent declares MCP')
    const withFormat = (configFormat: string) =>
      codeOf(() => makeAdapterRegistry([adapterWith({ mcp: { ...mcp, configFormat } })]))
    expect(withFormat('some-later-format')).toBe('ok')
    expect(withFormat('Not An Id')).toBe('malformed')
  })

  it('the production entry carries no kit machinery', async () => {
    const entry: Record<string, unknown> = await import('./index')
    for (const name of ['kitRun', 'kitTargets', 'KIT_LIVE_ENV', 'KitRunRefused', 'readMcpConfig'])
      expect({ name, exported: name in entry }).toEqual({ name, exported: false })
  })

  it('looking up an id nobody registered names the ones that are', () => {
    const r = makeAdapterRegistry([FAKE_AGENT])
    expect(r.get('nope')).toBeUndefined()
    expect(() => r.require('nope')).toThrow(/registered: fake-agent/)
    expect(r.require('fake-agent')).toBe(FAKE_AGENT)
  })

  it('the production lists hold no fake; each registered id is its own folder, and each folder is registered', () => {
    expect(ADAPTERS.map((a) => a.descriptor.id)).toEqual(folders(join(__dirname, 'adapters')))
    expect(STORES.map((s) => s.descriptor.id)).toEqual(folders(join(__dirname, 'stores')))
    for (const id of [...makeAdapterRegistry().ids(), ...makeStoreRegistry().ids()])
      expect(id).not.toMatch(/^fake/)
  })

  it('session hosts are a closed pair with no registry', () => {
    expect(HOST_KINDS).toEqual(['local', 'sandbox'])
    const index = readFileSync(join(__dirname, 'index.ts'), 'utf8')
    expect(index).not.toMatch(/HOSTS\b|makeHostRegistry|hosts\//)
  })
})
