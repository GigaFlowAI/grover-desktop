import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { createPtyBridge, type PtyBridgeOptions } from './pty-bridge'
import { createPtyFolders, ensureGroverHome } from './pty-folders'
import { bridgeUnderTest, fakeAllowList, fakePty, planFor, until, type FakePty } from './testing'

// each session works in its own folder
// in the Grover home, `~/.grover/sessions/<session>/`, kept past the PTY; the canvas is seeded
// there each Start, never through a link; only its `canvas/` is what `folder.read` serves; the
// config folder (settings, the token's MCP config) stays outside the home and goes as before.

const SESSION = 'as_3f2b1c0d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const GRANT = 'q3J9vB0xL2mN7pR4sT6uW8yZ1aC3eG5iK7oQ9dF2hJ4'
const SIZE = { cols: 80, rows: 24 }
const mode = (p: string): number => statSync(p).mode & 0o777

function homeBridge(session = SESSION, extra: Partial<PtyBridgeOptions> = {}) {
  const t = bridgeUnderTest()
  const home = join(t.dir, 'home', '.grover')
  const folders = createPtyFolders(join(t.dir, 'agent-ptys'), { groverHome: home })
  const ptys: FakePty[] = []
  let n = 0
  const plan = planFor({
    session,
    files: [
      {
        root: 'config',
        path: 'settings.json',
        text: '{"allow":"/__grover__/workspace"}',
      },
      { root: 'workspace', path: 'canvas.html', text: '<p>v3</p>' },
    ],
  })
  const bridge = createPtyBridge({
    allowList: fakeAllowList({ claude: '/login/bin/claude' }),
    redeem: () => Promise.resolve({ ok: true, plan }),
    folders,
    start: (open) => {
      const p = fakePty(open, 6000 + ptys.length)
      ptys.push(p)
      return Promise.resolve(p)
    },
    env: { HOME: join(t.dir, 'home'), PATH: '/usr/bin' },
    uuid: () => `pty-${++n}`,
    ...extra,
  })
  const folder = join(home, 'sessions', session)
  return { t, home, folders, bridge, ptys, plan, folder }
}

const spawned = async (h: ReturnType<typeof homeBridge>): Promise<string> => {
  await h.bridge.account('acct-dana')
  const r = await h.bridge.spawn(GRANT, SIZE)
  if (!('ok' in r) || !r.ok) throw new Error(`not spawned: ${JSON.stringify(r)}`)
  return r.ptyId
}

describe('the Grover home', () => {
  it('ensureGroverHome makes ~/.grover and its sessions folder, owner-only, when missing', async () => {
    const t = bridgeUnderTest()
    try {
      const home = join(t.dir, '.grover')
      expect(await ensureGroverHome(home)).toBe(join(home, 'sessions'))
      expect(mode(home)).toBe(0o700)
      expect(mode(join(home, 'sessions'))).toBe(0o700)
      // Again (it exists): still fine.
      expect(await ensureGroverHome(home)).toBe(join(home, 'sessions'))
    } finally {
      t.remove()
    }
  })

  it('a home that is a link is refused', async () => {
    const t = bridgeUnderTest()
    try {
      mkdirSync(join(t.dir, 'elsewhere'))
      symlinkSync(join(t.dir, 'elsewhere'), join(t.dir, '.grover'))
      await expect(ensureGroverHome(join(t.dir, '.grover'))).rejects.toThrow()
    } finally {
      t.remove()
    }
  })
})

describe('a session works in its kept folder', () => {
  it('Start makes the home if gone, works in ~/.grover/sessions/<session>, seeds canvas.html there', async () => {
    const h = homeBridge()
    try {
      const id = await spawned(h)
      const p = h.ptys[0] as FakePty
      expect(p.open.cwd).toBe(h.folder)
      expect(readFileSync(join(h.folder, 'canvas.html'), 'utf8')).toBe('<p>v3</p>')
      expect(mode(join(h.folder, 'canvas.html'))).toBe(0o600)
      for (const d of [h.home, join(h.home, 'sessions'), h.folder, join(h.folder, 'canvas')])
        expect(mode(d)).toBe(0o700)
      // The config folder (settings, the token's MCP config) is outside the home.
      const config = join(h.folders.dir, id, 'config')
      expect(readFileSync(join(config, 'settings.json'), 'utf8')).toBe(`{"allow":"${h.folder}"}`)
      expect(config.startsWith(h.home)).toBe(false)
      expect(p.open.args.join(' ')).not.toContain(h.home + '/sessions/' + SESSION + '/config')
    } finally {
      h.t.remove()
    }
  })

  it('the folder is never deleted at stop; the PTY’s own folder is', async () => {
    const h = homeBridge()
    try {
      const id = await spawned(h)
      writeFileSync(join(h.folder, 'canvas', 'index.html'), '<h1>Sunday rota</h1>')
      ;(h.ptys[0] as FakePty).exit(0)
      await until(() => !existsSync(join(h.folders.dir, id)))
      expect(readFileSync(join(h.folder, 'canvas', 'index.html'), 'utf8')).toBe(
        '<h1>Sunday rota</h1>',
      )
      // Nor at quit, nor by the launch sweep.
      await spawned(h)
      await h.bridge.killAll(200)
      h.folders.sweep(new Set())
      expect(existsSync(join(h.folder, 'canvas', 'index.html'))).toBe(true)
    } finally {
      h.t.remove()
    }
  })

  it('the next Start seeds the latest version over the last, keeping what the agent built', async () => {
    const h = homeBridge()
    try {
      await spawned(h)
      writeFileSync(join(h.folder, 'canvas', 'index.html'), '<h1>Sunday rota</h1>')
      writeFileSync(join(h.folder, 'canvas.html'), 'edited by the agent')
      await h.bridge.killAll(200)
      await spawned(h)
      expect(readFileSync(join(h.folder, 'canvas.html'), 'utf8')).toBe('<p>v3</p>')
      expect(existsSync(join(h.folder, 'canvas', 'index.html'))).toBe(true)
    } finally {
      h.t.remove()
    }
  })

  it('a seed file the agent swapped for a link is replaced, never written through', async () => {
    const h = homeBridge()
    try {
      await spawned(h)
      await h.bridge.killAll(200)
      const outside = join(h.t.dir, 'outside.txt')
      writeFileSync(outside, 'private notes')
      rmSync(join(h.folder, 'canvas.html'))
      symlinkSync(outside, join(h.folder, 'canvas.html'))
      await spawned(h)
      expect(readFileSync(outside, 'utf8')).toBe('private notes')
      expect(lstatSync(join(h.folder, 'canvas.html')).isFile()).toBe(true)
    } finally {
      h.t.remove()
    }
  })

  it('a folder the agent made where a seed file goes never blocks the next Start', async () => {
    const h = homeBridge()
    try {
      await spawned(h)
      await h.bridge.killAll(200)
      rmSync(join(h.folder, 'canvas.html'))
      mkdirSync(join(h.folder, 'canvas.html'))
      writeFileSync(join(h.folder, 'canvas.html', 'x'), 'x')
      await spawned(h)
      expect(readFileSync(join(h.folder, 'canvas.html'), 'utf8')).toBe('<p>v3</p>')
    } finally {
      h.t.remove()
    }
  })

  it('a session folder that is a link, or a session id no folder may be named, never starts', async () => {
    const linked = homeBridge()
    try {
      mkdirSync(join(linked.home, 'sessions'), { recursive: true })
      mkdirSync(join(linked.t.dir, 'elsewhere'))
      symlinkSync(join(linked.t.dir, 'elsewhere'), linked.folder)
      await linked.bridge.account('acct-dana')
      expect(await linked.bridge.spawn(GRANT, SIZE)).toEqual({ ok: false, refused: 'grant' })
      expect(linked.ptys).toHaveLength(0)
    } finally {
      linked.t.remove()
    }
    const bad = homeBridge('../escape')
    try {
      await bad.bridge.account('acct-dana')
      expect(await bad.bridge.spawn(GRANT, SIZE)).toEqual({ ok: false, refused: 'grant' })
      expect(existsSync(join(bad.home, 'escape'))).toBe(false)
    } finally {
      bad.t.remove()
    }
  })
})

describe('two PTYs of one session share its folder', () => {
  it('one ending keeps Claude Code’s state of the folder while the other works there', async () => {
    const asked: boolean[] = []
    const h = homeBridge(SESSION, {
      leftovers: {
        now: () => undefined,
        whenGone: (_open, _pid, inUse) => {
          asked.push(inUse?.() ?? false)
          return Promise.resolve()
        },
      },
    })
    try {
      await spawned(h)
      await spawned(h)
      ;(h.ptys[0] as FakePty).exit(0)
      await until(() => asked.length === 1)
      ;(h.ptys[1] as FakePty).exit(0)
      await until(() => asked.length === 2)
      expect(asked).toEqual([true, false])
    } finally {
      h.t.remove()
    }
  })

  it('a quit clears Claude Code’s state of a kept folder at once, one PTY or two', async () => {
    for (const count of [1, 2]) {
      const cleared: string[] = []
      const h = homeBridge(SESSION, {
        leftovers: {
          now: (open) => void cleared.push(open.cwd),
          whenGone: () => Promise.resolve(),
        },
      })
      try {
        for (let i = 0; i < count; i++) await spawned(h)
        await h.bridge.killAll(50)
        expect(cleared).toEqual(Array.from({ length: count }, () => h.folder))
      } finally {
        h.t.remove()
      }
    }
  })

  it('both Starts seed the folder, neither refused', async () => {
    const h = homeBridge()
    try {
      await h.bridge.account('acct-dana')
      const [a, b] = await Promise.all([h.bridge.spawn(GRANT, SIZE), h.bridge.spawn(GRANT, SIZE)])
      expect([a, b].every((r) => 'ok' in r && r.ok)).toBe(true)
      expect(readFileSync(join(h.folder, 'canvas.html'), 'utf8')).toBe('<p>v3</p>')
    } finally {
      h.t.remove()
    }
  })
})

describe('folder.read sees only the canvas folder', () => {
  it('canvasOf is the live session’s canvas/ folder for its account; null otherwise', async () => {
    const h = homeBridge()
    try {
      await spawned(h)
      expect(h.bridge.canvasOf(SESSION)).toBe(join(h.folder, 'canvas'))
      expect(h.bridge.canvasOf('as_other')).toBeNull()
      await h.bridge.account('acct-lee')
      expect(h.bridge.canvasOf(SESSION)).toBeNull()
    } finally {
      h.t.remove()
    }
  })

  it('a workspace that isn’t kept (no Grover home) has no canvas to read', async () => {
    const t = bridgeUnderTest({ plans: { [GRANT]: planFor({ session: SESSION }) } })
    try {
      await t.bridge.account('acct-dana')
      const r = await t.bridge.spawn(GRANT, SIZE)
      if (!('ok' in r) || !r.ok) throw new Error('not spawned')
      expect(t.bridge.canvasOf(SESSION)).toBeNull()
    } finally {
      t.remove()
    }
  })
})
