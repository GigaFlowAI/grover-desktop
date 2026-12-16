import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TabDown } from '@grover/agent-session'
import type { HostCall, HostToMain } from './protocol'

// the utilityProcess entry, loaded the way Electron runs it:
// with `process.parentPort` (stubbed here) carrying main's calls in and its answers and frames out,
// over real node-pty. When its session ends the process exits on its own.

jest.setTimeout(30_000)

type Listener = (e: { data: unknown }) => void

const posted: HostToMain[] = []
const listeners = new Set<Listener>()
const parentPort = {
  postMessage: (m: unknown) => void posted.push(m as HostToMain),
  on: (_e: 'message', l: Listener) => void listeners.add(l),
  off: (_e: 'message', l: Listener) => void listeners.delete(l),
}
const dir = mkdtempSync(join(tmpdir(), 'ags-entry-'))
let exit: jest.SpyInstance

beforeAll(async () => {
  Object.assign(process, { parentPort })
  exit = jest.spyOn(process, 'exit').mockImplementation((() => undefined) as never)
  await jest.isolateModulesAsync(async () => {
    await import('./host-entry')
  })
})

afterAll(() => {
  delete (process as unknown as { parentPort?: unknown }).parentPort
  exit.mockRestore()
  rmSync(dir, { recursive: true, force: true })
})

const until = async (what: () => boolean, ms = 10_000): Promise<void> => {
  for (const end = Date.now() + ms; !what(); await new Promise((r) => setTimeout(r, 10)))
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms`)
}

let rid = 0
async function send(call: HostCall): Promise<unknown> {
  const id = ++rid
  for (const l of listeners) l({ data: { t: 'call', rid: id, call } })
  await until(() => posted.some((m) => m.t === 'reply' && m.rid === id))
  const r = posted.find((m) => m.t === 'reply' && m.rid === id)
  if (r?.t === 'reply' && !r.ok) throw new Error(r.code)
  return r?.t === 'reply' && r.ok ? r.value : null
}

const screen = (): string =>
  posted
    .flatMap((m) => (m.t === 'frame' ? [m.frame] : []))
    .map((f: TabDown) => (f.kind === 'bytes' ? new TextDecoder().decode(f.bytes) : ''))
    .join('')

describe('the host process entry, on its parent port', () => {
  it('opens a PTY session, takes an attach and input, answers with frames, and exits after stop', async () => {
    expect(listeners.size).toBe(1)
    const opened = (await send({
      op: 'open',
      open: {
        spawn: {
          argv: ['sh', '-c', 'exec cat'],
          env: { PATH: process.env['PATH'] ?? '/bin' },
          cwd: dir,
          size: { cols: 80, rows: 24 },
        },
        info: { kind: 'local', label: 'your Mac', remoteInput: false, notices: [] },
        idle: { signal: 'output-quiet', quietMs: 5_000 },
        nudgeInput: 'bracketed-paste',
        idleFile: null,
      },
    })) as { pid: number | null }
    expect(typeof opened.pid).toBe('number')
    const { id } = (await send({ op: 'attach', role: 'input' })) as { id: string }
    await send({ op: 'write', attachment: id, bytes: new TextEncoder().encode('entry-echo-41\r') })
    await until(() => screen().includes('entry-echo-41'))
    expect(
      posted.filter((m) => m.t === 'frame').every((m) => m.t === 'frame' && m.attachment === id),
    ).toBe(true)
    await send({ op: 'stop' })
    await until(() => exit.mock.calls.length > 0, 5_000)
    expect(exit).toHaveBeenCalledWith(0)
  })

  it('a lever is refused by the production entry', async () => {
    await expect(send({ op: 'lever', lever: 'idle' })).rejects.toThrow()
  })
})
