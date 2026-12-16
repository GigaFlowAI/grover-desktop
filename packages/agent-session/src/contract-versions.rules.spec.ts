import {
  ADAPTER_FALLBACKS,
  adapterCapabilities,
  adapterFallbacks,
  type AgentAdapter,
  type AgentAdapterDescriptor,
} from './contracts/agent-adapter'
import { checkImplements, CONTRACT_NAMES, ContractRefused, CONTRACTS } from './contracts/implements'
import { makeRegistry } from './contracts/registry'
import type { SessionHost } from './contracts/session-host'
import { storeCapabilities } from './contracts/workspace-store'
import { makeAdapterRegistry } from './adapters'
import { SESSION_HOST_METHODS } from './kits/session-host.kit'
import { FAKE_AGENT } from './testing'

// each pluggable interface is a versioned contract; an implementation declares
// `implements {contract, major, minor}`; a registry refuses an unknown major; a minor only adds
// optional capabilities, and one left out reads as its weakest value, which has a fallback.

const codeOf = (f: () => unknown): string => {
  try {
    f()
    return 'ok'
  } catch (e) {
    if (e instanceof ContractRefused) return e.code
    throw e
  }
}

const withImplements = (i: unknown): AgentAdapter => ({
  ...FAKE_AGENT,
  descriptor: { ...FAKE_AGENT.descriptor, implements: i } as AgentAdapterDescriptor,
})

const MINIMAL: AgentAdapterDescriptor = {
  id: 'minimal',
  name: 'Minimal',
  via: 'Minimal',
  implements: { contract: 'agent-adapter', major: 1, minor: 0 },
  detect: { argv: ['minimal', '--version'], versionRange: '>=1.0.0', install: 'Install it' },
  credentials: [{ kind: 'own-login' }],
}

describe('contract versions', () => {
  it('the four contracts are versioned, each read at major 1', () => {
    expect([...CONTRACT_NAMES].sort()).toEqual([
      'agent-adapter',
      'sandbox-provider',
      'session-host',
      'workspace-store',
    ])
    for (const name of CONTRACT_NAMES) expect(CONTRACTS[name].majors).toEqual({ 1: 0 })
  })

  it('a declaration is checked by contract name and major; an older minor is fine', () => {
    expect(
      checkImplements('agent-adapter', { contract: 'agent-adapter', major: 1, minor: 0 }),
    ).toEqual({ contract: 'agent-adapter', major: 1, minor: 0 })
    expect(
      codeOf(() =>
        checkImplements('agent-adapter', { contract: 'workspace-store', major: 1, minor: 0 }),
      ),
    ).toBe('wrong-contract')
    expect(
      codeOf(() =>
        checkImplements('agent-adapter', { contract: 'agent-adapter', major: 2, minor: 0 }),
      ),
    ).toBe('unknown-major')
    expect(
      codeOf(() => checkImplements('agent-adapter', { contract: 'agent-adapter', major: 1 })),
    ).toBe('malformed')
  })

  it('a minor newer than this build’s is refused: a contract’s minor lands before anything declares it', () => {
    const next = (CONTRACTS['workspace-store'].majors[1] ?? 0) + 1
    expect(
      codeOf(() =>
        checkImplements('workspace-store', { contract: 'workspace-store', major: 1, minor: next }),
      ),
    ).toBe('newer-minor')
  })

  it('two majors register side by side, each read by its own schema, each minor by its own major', () => {
    const versions = { 1: 0, 2: 1 }
    const seen: string[] = []
    const schema = (major: number) => (d: unknown) => {
      seen.push(`${(d as { id: string }).id}@${major}`)
    }
    const entry = (id: string, major: number, minor = 0) => ({
      descriptor: { id, implements: { contract: 'agent-adapter' as const, major, minor } },
    })
    const validate = { 1: schema(1), 2: schema(2) }
    const r = makeRegistry('agent-adapter', [entry('one', 1), entry('two', 2, 1)], {
      validate,
      versions,
    })
    expect(r.ids()).toEqual(['one', 'two'])
    expect(seen).toEqual(['one@1', 'two@2'])
    // Major 1's newest minor is 0 even though major 2 is at 1.
    expect(
      codeOf(() => makeRegistry('agent-adapter', [entry('one', 1, 1)], { validate, versions })),
    ).toBe('newer-minor')
    expect(
      codeOf(() => makeRegistry('agent-adapter', [entry('three', 3)], { validate, versions })),
    ).toBe('unknown-major')
    // Every major the build reads has its schema.
    expect(() =>
      makeRegistry('agent-adapter', [], { validate: { 1: schema(1) }, versions }),
    ).toThrow(/agent-adapter@2 has no schema/)
  })

  it('a registry refuses an implementation of an unknown major or of another contract', () => {
    expect(
      codeOf(() =>
        makeAdapterRegistry([withImplements({ contract: 'agent-adapter', major: 2, minor: 0 })]),
      ),
    ).toBe('unknown-major')
    expect(
      codeOf(() =>
        makeAdapterRegistry([withImplements({ contract: 'sandbox-provider', major: 1, minor: 0 })]),
      ),
    ).toBe('wrong-contract')
  })

  it('an adapter that leaves every capability out reads the weakest of each, each with its fallback', () => {
    expect(adapterCapabilities(MINIMAL)).toEqual({
      instructions: 'first-turn',
      firstTurn: 'typed',
      mcp: null,
      toolLimit: 'none',
      idle: { signal: 'output-quiet', quietMs: 8_000 },
      nudgeInput: 'plain',
      credentials: [{ kind: 'own-login' }],
      headless: null,
    })
    expect(adapterFallbacks(MINIMAL).map((r) => r.fallback)).toEqual([
      'cannot-start',
      'tools-not-limited',
      'instructions-first-message',
      'first-turn-typed',
      'nudges-timed',
      'plain-input',
      'sandbox-needs-key',
    ])
  })

  it('each fallback says where a person sees it: the Start menu, or a chip on the tab', () => {
    const start = Object.values(ADAPTER_FALLBACKS).filter((f) => f.surface === 'start')
    expect(start.map((f) => f.fallback).sort()).toEqual(['cannot-start', 'sandbox-needs-key'])
    for (const f of Object.values(ADAPTER_FALLBACKS)) expect(['tab', 'start']).toContain(f.surface)
  })

  it('a store that leaves its capabilities out is single-file with no history', () => {
    expect(
      storeCapabilities({
        id: 'bare',
        implements: { contract: 'workspace-store', major: 1, minor: 0 },
      }),
    ).toEqual({ files: 'single', history: 'none' })
  })

  it('SessionHost@1 is exactly the ten methods, plus what it implements and its kind', () => {
    // A key added to or missing from SessionHost fails to compile here.
    const members: Record<keyof SessionHost, true> = {
      implements: true,
      kind: true,
      start: true,
      attach: true,
      write: true,
      nudge: true,
      resize: true,
      share: true,
      pause: true,
      setNudges: true,
      stop: true,
      replay: true,
    }
    expect(
      Object.keys(members)
        .filter((k) => k !== 'implements' && k !== 'kind')
        .sort(),
    ).toEqual([...SESSION_HOST_METHODS].sort())
  })
})
