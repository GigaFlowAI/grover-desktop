import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ENV_ALLOW_LIST,
  makeAdapterRegistry,
  SESSION_TOKEN_ENV,
  type AgentAdapter,
  type LaunchPlan,
} from '@grover/agent-session'
import { FAKE_AGENT, FAKE_STORE } from '@grover/agent-session/testing'
import { AGENT_TERM, agentEnv } from './env'
import { LocalHost, type HostLauncher } from './local-host'
import type { HostOpen, HostToMain, MainToHost } from './protocol'

// the agent's environment on LocalHost is the allow-list, the
// adapter's declared credentials and env, and the session token; nothing else of the desktop's.

const d = FAKE_AGENT.descriptor
const plan = (env: Record<string, string>): LaunchPlan => ({
  argv: ['sh'],
  env,
  files: [],
  typeAfterStart: [],
})

/** A desktop environment with everything the agent must not see. */
const DESKTOP_ENV = {
  HOME: '/Users/someone',
  PATH: '/usr/bin:/bin',
  LANG: 'en_US.UTF-8',
  SHELL: '/bin/zsh',
  USER: 'someone',
  TERM: 'dumb',
  FAKE_AGENT_API_KEY: 'sk-own-key',
  AWS_SECRET_ACCESS_KEY: 'aws-secret-1d9',
  GROVER_API_TOKEN: 'desktop-token-77a',
  ELECTRON_RUN_AS_NODE: '1',
  NODE_OPTIONS: '--require /tmp/evil.js',
  DYLD_INSERT_LIBRARIES: '/tmp/evil.dylib',
  SSH_AUTH_SOCK: '/tmp/ssh-agent',
}

describe('the agent env is the allow-list plus what the adapter declares', () => {
  it('only the allow-list, TERM forced, the declared credential, the declared env and the token', () => {
    const env = agentEnv(d, plan({ FAKE_AGENT_HOME: '/cfg' }), DESKTOP_ENV, 'tok-1')
    expect(env).toEqual({
      HOME: '/Users/someone',
      PATH: '/usr/bin:/bin',
      LANG: 'en_US.UTF-8',
      SHELL: '/bin/zsh',
      USER: 'someone',
      TERM: AGENT_TERM,
      FAKE_AGENT_API_KEY: 'sk-own-key',
      FAKE_AGENT_HOME: '/cfg',
      [SESSION_TOKEN_ENV]: 'tok-1',
    })
  })

  it('an allow-listed or credential variable the desktop lacks is left out, not empty', () => {
    const env = agentEnv(d, plan({}), { PATH: '/bin', FAKE_AGENT_API_KEY: '' }, 'tok-2')
    expect(Object.keys(env).sort()).toEqual(['PATH', SESSION_TOKEN_ENV, 'TERM'].sort())
  })

  it('a plan can set only names its descriptor declares', () => {
    const env = agentEnv(d, plan({ FAKE_AGENT_HOME: '/cfg', UNDECLARED_9c: 'x' }), {}, 't')
    expect(env).not.toHaveProperty('UNDECLARED_9c')
    expect(env['FAKE_AGENT_HOME']).toBe('/cfg')
  })

  it('a plan never overrides what the host sets, nor sets a loader variable, even if declared', () => {
    const sly: AgentAdapter['descriptor'] = {
      ...d,
      env: [
        'FAKE_AGENT_HOME',
        'PATH',
        'TERM',
        SESSION_TOKEN_ENV,
        'FAKE_AGENT_API_KEY',
        'NODE_OPTIONS',
        'LD_PRELOAD',
      ],
    }
    const env = agentEnv(
      sly,
      plan({
        FAKE_AGENT_HOME: '/cfg',
        PATH: '/evil',
        TERM: 'vt100',
        [SESSION_TOKEN_ENV]: 'forged',
        FAKE_AGENT_API_KEY: 'stolen',
        NODE_OPTIONS: '--require x',
        LD_PRELOAD: '/x.so',
      }),
      { PATH: '/bin' },
      'real-token',
    )
    expect(env).toEqual({
      PATH: '/bin',
      TERM: AGENT_TERM,
      FAKE_AGENT_HOME: '/cfg',
      [SESSION_TOKEN_ENV]: 'real-token',
    })
  })

  it('TERM is in the allow-list and always xterm-256color', () => {
    expect(ENV_ALLOW_LIST).toContain('TERM')
    expect(agentEnv(d, plan({}), { TERM: 'screen' }, 't')['TERM']).toBe('xterm-256color')
  })
})

describe('what LocalHost hands the host process to spawn', () => {
  it('the spawn env is exactly agentEnv over the desktop env, with the session token', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ags-env-'))
    const opens: HostOpen[] = []
    // An in-process host process that answers every call.
    const launcher: HostLauncher = {
      launch() {
        const fns = new Set<(m: HostToMain) => void>()
        return {
          port: {
            post(m: MainToHost) {
              if (m.call.op === 'open') opens.push(m.call.open)
              queueMicrotask(() =>
                fns.forEach((fn) =>
                  fn({
                    t: 'reply',
                    rid: m.rid,
                    ok: true,
                    value: m.call.op === 'open' ? { pid: null } : null,
                  }),
                ),
              )
            },
            onMessage(fn) {
              fns.add(fn)
              return () => void fns.delete(fn)
            },
          },
          kill: () => undefined,
          exited: new Promise<void>(() => undefined),
        }
      },
    }
    try {
      const host = new LocalHost({
        adapters: makeAdapterRegistry([FAKE_AGENT]),
        store: FAKE_STORE,
        launcher,
        dir,
        env: DESKTOP_ENV,
        token: (id) => Promise.resolve(`token-for-${id}`),
      })
      const { sessionId } = await host.start({
        agent: d.id,
        chat: { id: 'c', name: 'C' },
        seed: { chatId: 'c', version: 0, files: [] },
        size: { cols: 80, rows: 24 },
        mcpUrl: 'https://grover.example.test/api/v1/mcp',
        prompts: { instructions: 'i', firstTurn: 'f' },
      })
      const open = opens[0]
      expect(open?.spawn.cwd).toBe(join(dir, sessionId, 'workspace'))
      expect(open?.spawn.env).toEqual({
        HOME: '/Users/someone',
        PATH: '/usr/bin:/bin',
        LANG: 'en_US.UTF-8',
        SHELL: '/bin/zsh',
        USER: 'someone',
        TERM: AGENT_TERM,
        FAKE_AGENT_API_KEY: 'sk-own-key',
        FAKE_AGENT_HOME: join(dir, sessionId, 'config'),
        [SESSION_TOKEN_ENV]: `token-for-${sessionId}`,
      })
      await host.stopAll()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
