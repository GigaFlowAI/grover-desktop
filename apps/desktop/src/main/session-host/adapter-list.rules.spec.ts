import { makeAdapterRegistry, type AgentAdapter } from '@grover/agent-session'
import { FAKE_AGENT } from '@grover/agent-session/testing'
import { sessionAdaptersSchema } from '../../contracts/bridge'
import {
  adapterInfo,
  adapterLister,
  probeEnv,
  probeShell,
  shellQuote,
  type ProbeResult,
} from './adapter-list'

// `session.listAdapters`, the registered adapters
// as this Mac sees them, from each one's own version print; nothing started, no network. An
// ineligible agent carries its Start chip, with the host kinds it greys.

const { mcp, credentials, ...rest } = FAKE_AGENT.descriptor
void mcp
const OFFLINE: AgentAdapter = {
  ...FAKE_AGENT,
  descriptor: {
    ...rest,
    id: 'offline-agent',
    name: 'Offline agent',
    credentials: [{ kind: 'own-login' }],
  },
}
void credentials
const ready: ProbeResult = { code: 0, stdout: 'fake 1.2.3\n' }

describe('one adapter as this computer sees it', () => {
  it('a usable version is installed, with its version; sign-in unknown (no probe in AgentAdapter@1)', () => {
    expect(adapterInfo(FAKE_AGENT.descriptor, ready)).toEqual({
      id: 'fake-agent',
      label: 'Fake agent',
      installed: true,
      version: '1.2.3',
      signIn: 'unknown',
    })
  })

  it('missing is not installed and names no version; too old names the version it found', () => {
    expect(adapterInfo(FAKE_AGENT.descriptor, { code: 127, stdout: '' })).toEqual({
      id: 'fake-agent',
      label: 'Fake agent',
      installed: false,
      signIn: 'unknown',
    })
    expect(adapterInfo(FAKE_AGENT.descriptor, { code: 0, stdout: '0.9.0' })).toMatchObject({
      installed: false,
      version: '0.9.0',
    })
    expect(adapterInfo(FAKE_AGENT.descriptor, { code: null, stdout: '' }).installed).toBe(false)
  })

  it("an agent with no MCP is greyed everywhere (can't reach Grover); no key greys only the sandbox", () => {
    const info = adapterInfo(OFFLINE.descriptor, ready)
    expect(info.blocked).toEqual([
      { key: 'cannot-start', text: "can't reach Grover", hosts: ['local', 'sandbox'] },
      { key: 'sandbox-needs-key', text: 'needs a key', hosts: ['sandbox'] },
    ])
    expect(sessionAdaptersSchema.safeParse([info]).success).toBe(true)
    // Tab-surface fallbacks never grey Start: they are the host frame's notices.
    expect(info.blocked?.map((b) => b.key)).not.toContain('nudges-timed')
  })
})

describe('the lister over the registry', () => {
  it('every registered adapter, each from its own detect argv; a probe that throws is missing', async () => {
    const asked: string[][] = []
    const lister = adapterLister(makeAdapterRegistry([FAKE_AGENT, OFFLINE]), (argv) => {
      asked.push([...argv])
      if (asked.length === 2) return Promise.reject(new Error('spawn failed'))
      return Promise.resolve(ready)
    })
    const list = await lister.list()
    expect(asked).toEqual([FAKE_AGENT.descriptor.detect.argv, OFFLINE.descriptor.detect.argv])
    expect(list.map((a) => [a.id, a.installed])).toEqual([
      ['fake-agent', true],
      ['offline-agent', false],
    ])
    expect(sessionAdaptersSchema.parse(list)).toEqual(list)
  })

  it('the production registry lists what is registered', async () => {
    const lister = adapterLister(makeAdapterRegistry(), () => Promise.resolve(ready))
    expect(await lister.list()).toHaveLength(makeAdapterRegistry().ids().length)
  })
})

describe('the version print runs locally, quoted, with a small environment', () => {
  it('each argument is quoted for the shell, quotes included', () => {
    expect(shellQuote('claude')).toBe("'claude'")
    expect(shellQuote("it's")).toBe("'it'\\''s'")
    expect(shellQuote('$(rm -rf ~)')).toBe("'$(rm -rf ~)'")
  })

  it('only what a login shell needs to find the agent; no token, key or loader variable', () => {
    expect(
      probeEnv({
        HOME: '/Users/dana',
        PATH: '/usr/bin',
        SHELL: '/bin/zsh',
        GROVER_SESSION_TOKEN: 't',
        ANTHROPIC_API_KEY: 'k',
        NODE_OPTIONS: '--require x',
      }),
    ).toEqual({ HOME: '/Users/dana', PATH: '/usr/bin', SHELL: '/bin/zsh' })
  })

  it('the person’s shell when it is an absolute path, else /bin/sh', () => {
    expect(probeShell('/bin/zsh')).toBe('/bin/zsh')
    expect(probeShell('zsh')).toBe('/bin/sh')
    expect(probeShell(undefined)).toBe('/bin/sh')
  })
})
