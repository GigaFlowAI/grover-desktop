import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createServer, type Server, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  CONTROL_SOCKET_PATH,
  controlRequestSchema,
  messagesStatusSchema,
  type ControlRequest,
} from '@grover/device-protocol'
import { FLAVOURS } from '../../../../build/flavour.cjs'
import { controlSocketPathFor, createControlClient } from './control'
import type { ListenerCheck } from './listener'

// the browser part's control client against a fake
// Messages part on a real Unix socket (in a temp folder: never the real one). One line each way;
// a part that refuses this peer (closes without a word) is "not answering", never an error that
// crashes the app; an answer with any extra field is refused.

const FIXTURES = join(
  __dirname,
  ...Array<string>(6).fill('..'),
  'packages',
  'device-protocol',
  'fixtures',
  'control',
)
const fixture = (f: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(FIXTURES, f), 'utf8')) as Record<string, unknown>

/** A fake listener check: this fake part passes it. */
const isPart: ListenerCheck = () => true

let dir = ''
let server: Server | null = null
const heard: unknown[] = []
afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()))
  server = null
  heard.length = 0
  rmSync(dir, { recursive: true, force: true })
})

/** A fake part: answers each request line with what `reply` says (null: closes, as on a refused peer). */
async function part(reply: (r: ControlRequest) => object | null): Promise<string> {
  dir = mkdtempSync(join(tmpdir(), 'grover-control-'))
  const path = join(dir, 'control.sock')
  server = createServer((s: Socket) => {
    s.setEncoding('utf8')
    let buf = ''
    s.on('data', (d: string) => {
      buf += d
      const nl = buf.indexOf('\n')
      if (nl < 0) return
      const req = controlRequestSchema.parse(JSON.parse(buf.slice(0, nl)))
      heard.push(JSON.parse(buf.slice(0, nl)))
      const a = reply(req)
      if (a === null) return void s.destroy()
      s.write(`${JSON.stringify({ v: 1, id: req.id, ...a })}\n`)
    })
  })
  await new Promise<void>((r) => server!.listen(path, r))
  return path
}

describe('the control client', () => {
  it('the socket lives under Application Support/Grover/messages', () => {
    expect(CONTROL_SOCKET_PATH).toBe('Library/Application Support/Grover/messages/control.sock')
  })

  it('each flavour has its own socket; the release one is the protocol’s', () => {
    expect(controlSocketPathFor(FLAVOURS.release.supportFolder)).toBe(CONTROL_SOCKET_PATH)
    expect(controlSocketPathFor(FLAVOURS.dev.supportFolder)).toBe(
      'Library/Application Support/Grover (Dev)/messages/control.sock',
    )
  })

  it('status is one line out and one strict answer back', async () => {
    const status = (fixture('answer-status.json') as { status: object }).status
    const path = await part(() => ({ ok: true, status }))
    const c = createControlClient({ path, listener: isPart, log: () => undefined })
    const a = await c.send('status')
    expect(a).toEqual({ v: 1, id: 1, ok: true, status })
    expect(heard).toEqual([{ v: 1, id: 1, cmd: 'status' }])
  })

  it('pair carries the code only; pair_begin gets a challenge', async () => {
    const path = await part((r) =>
      r.cmd === 'pair_begin'
        ? { ok: true, challenge: fixture('answer-challenge.json')['challenge'] }
        : { ok: false, error: 'pair_declined' },
    )
    const c = createControlClient({ path, listener: isPart, log: () => undefined })
    expect((await c.send('pair_begin'))?.ok).toBe(true)
    expect(await c.pair('k7m2-p9qx')).toMatchObject({ ok: false, error: 'pair_declined' })
    expect(heard[1]).toEqual({ v: 1, id: 2, cmd: 'pair', code: 'K7M2P9QX' })
  })

  it('a part that refuses this peer (closes) is null, logged', async () => {
    const path = await part(() => null)
    const logs: string[] = []
    const c = createControlClient({ path, listener: isPart, log: (e) => void logs.push(e) })
    expect(await c.send('status')).toBeNull()
    expect(logs).toHaveLength(1)
    expect(logs[0]).toMatch(/^control_(closed|unreachable)$/)
  })

  it('no part listening, or one that never answers, is null too', async () => {
    const quiet = await part(() => ({}))
    rmSync(quiet)
    const c = createControlClient({
      path: quiet,
      listener: isPart,
      log: () => undefined,
      timeoutMs: 200,
    })
    expect(await c.send('status')).toBeNull()
  })

  it('a listener that is not the part hears nothing', async () => {
    const path = await part(() => ({ ok: true, challenge: 'x' }))
    const logs: string[] = []
    let checks = 0
    const impostor: ListenerCheck = () => {
      checks += 1
      return false
    }
    const c = createControlClient({ path, listener: impostor, log: (e) => void logs.push(e) })
    expect(await c.send('pair_begin')).toBeNull()
    expect(await c.pair('K7M2P9QX')).toBeNull()
    expect(checks).toBe(2) // checked on each connection, before anything is written
    expect(heard).toEqual([])
    expect(logs).toEqual(['control_listener_refused', 'control_listener_refused'])
  })

  it('the check runs on the connected socket before the line goes out', async () => {
    const status = (fixture('answer-status.json') as { status: object }).status
    const path = await part(() => ({ ok: true, status }))
    const order: string[] = []
    const check: ListenerCheck = () => {
      order.push(`check, heard ${heard.length}`)
      return true
    }
    const c = createControlClient({ path, listener: check, log: () => undefined })
    expect((await c.send('status'))?.ok).toBe(true)
    expect(order).toEqual(['check, heard 0'])
    expect(heard).toHaveLength(1)
  })

  it('an answer with a field the schema lacks (content riding along) is refused', async () => {
    const status = (fixture('answer-status.json') as { status: object }).status
    const path = await part(() => ({ ok: true, status: { ...status, chats: ['Mom'] } }))
    const logs: string[] = []
    const c = createControlClient({ path, listener: isPart, log: (e) => void logs.push(e) })
    expect(await c.send('status')).toBeNull()
    expect(logs).toEqual(['control_bad_answer'])
  })

  it('a bad code never leaves the app', async () => {
    const path = await part(() => ({ ok: true }))
    const c = createControlClient({ path, listener: isPart, log: () => undefined })
    expect(await c.pair('not a code')).toBeNull()
    expect(heard).toEqual([])
  })

  it('the status has no field for content', () => {
    expect(Object.keys(messagesStatusSchema.shape).sort()).toEqual([
      'paused',
      'permissions',
      'protocol',
      'state',
      'version',
    ])
  })

  it('the fixtures the Swift part decodes are the ones read here', () => {
    expect(readdirSync(FIXTURES).sort()).toEqual(
      expect.arrayContaining(['answer-status.json', 'request-pair.json']),
    )
  })
})
