import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readCanvasInputsAnswer, type FileLink } from '@grover/device-protocol'
import type { FileLinks } from './canvas-archive'
import { createCanvasInputs, type ToJpeg } from './canvas-inputs'
import { sipsArgs } from './to-jpeg'

// the desktop places an ask's chat
// files in a shared session's folder at `inputs/<ask>/<name>`, as the API places them in a box:
// folders 0700, files 0644, written whole, a HEIC as a JPEG, a deleted message's file taken out,
// nothing outside `inputs/`. The bucket download is a fake that writes the link's text.

const SESSION = 'as_11111111-2222-4333-8444-555555555555'
const ASK = '20261220-101500-a3f9'
const OLD = '20261219-170200-00b1'

let home: string
let folder: string
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'inputs-'))
  folder = join(home, 'sessions', SESSION)
  mkdirSync(join(folder, 'canvas'), { recursive: true })
})
afterEach(() => {
  jest.useRealTimers()
  rmSync(home, { recursive: true, force: true })
})

/** A download that writes the link itself as the file (or fails for a link that says `fail`). */
function fakeLinks(): FileLinks & { got: FileLink[] } {
  const got: FileLink[] = []
  return {
    got,
    download(link, dest) {
      got.push(link)
      if (link.link.includes('fail')) return Promise.resolve({ ok: false, why: 'status' })
      writeFileSync(dest, link.link, { mode: 0o600 })
      return Promise.resolve({ ok: true })
    },
  }
}

const toJpeg: ToJpeg = (from, to) => {
  writeFileSync(to, `jpeg of ${readFileSync(from, 'utf8')}`)
  return Promise.resolve(true)
}

function inputs(o: { toJpeg?: ToJpeg | null; canvasOf?: (s: string) => string | null } = {}) {
  const links = fakeLinks()
  const placer = createCanvasInputs({
    canvasOf: o.canvasOf ?? ((s) => (s === SESSION ? join(folder, 'canvas') : null)),
    links,
    toJpeg: o.toJpeg === undefined ? toJpeg : o.toJpeg,
  })
  const call = async (args: Record<string, unknown>) =>
    readCanvasInputsAnswer(await placer.call('canvas_inputs', args))
  return { call, links, placer }
}

const file = (name: string, link = `/api/v1/dev/files/${name}.sig`, ask = ASK) => ({
  ask,
  name,
  file: { link, bytes: link.length },
})

describe('canvas.inputs on the desktop', () => {
  it('each file lands at inputs/<ask>/<name> under the session folder, folders 0700, files 0644', async () => {
    const { call } = inputs()
    const r = await call({
      session: SESSION,
      place: [file('IMG_2041.png'), file('Lease.pdf')],
      remove: [],
    })
    expect(r).toEqual({
      ok: true,
      value: {
        placed: [
          { ask: ASK, name: 'IMG_2041.png' },
          { ask: ASK, name: 'Lease.pdf' },
        ],
        failed: [],
        removed: [],
      },
    })
    const dir = join(folder, 'inputs', ASK)
    expect(readdirSync(dir).sort()).toEqual(['IMG_2041.png', 'Lease.pdf'])
    expect(readFileSync(join(dir, 'Lease.pdf'), 'utf8')).toBe('/api/v1/dev/files/Lease.pdf.sig')
    expect(statSync(join(folder, 'inputs')).mode & 0o777).toBe(0o700)
    expect(statSync(dir).mode & 0o777).toBe(0o700)
    expect(statSync(join(dir, 'Lease.pdf')).mode & 0o777).toBe(0o644)
    // Nothing else is touched: canvas/ is as it was.
    expect(readdirSync(join(folder, 'canvas'))).toEqual([])
  })

  it('a HEIC arrives as a JPEG under its .jpg name; with no converter it is named failed', async () => {
    const heic = { ...file('IMG_7.jpg', '/api/v1/dev/files/heic.sig'), convert: 'jpeg' }
    const r = await inputs().call({ session: SESSION, place: [heic], remove: [] })
    expect(r).toMatchObject({ ok: true, value: { placed: [{ name: 'IMG_7.jpg' }] } })
    expect(readFileSync(join(folder, 'inputs', ASK, 'IMG_7.jpg'), 'utf8')).toBe(
      'jpeg of /api/v1/dev/files/heic.sig',
    )
    expect(readdirSync(join(folder, 'inputs', ASK))).toEqual(['IMG_7.jpg'])

    rmSync(join(folder, 'inputs'), { recursive: true })
    const none = await inputs({ toJpeg: null }).call({
      session: SESSION,
      place: [heic],
      remove: [],
    })
    expect(none).toMatchObject({ ok: true, value: { placed: [], failed: [{ name: 'IMG_7.jpg' }] } })
    expect(readdirSync(join(folder, 'inputs', ASK))).toEqual([])
  })

  it('sips runs with the two paths as arguments only', () => {
    expect(sipsArgs('/a/in', '/a/out')).toEqual([
      '-s',
      'format',
      'jpeg',
      '/a/in',
      '--out',
      '/a/out',
    ])
  })

  it('a download that fails is named failed and leaves nothing; the rest still land', async () => {
    const r = await inputs().call({
      session: SESSION,
      place: [file('a.png', '/api/v1/dev/files/fail.sig'), file('b.png')],
      remove: [],
    })
    expect(r).toMatchObject({
      ok: true,
      value: { placed: [{ name: 'b.png' }], failed: [{ name: 'a.png' }] },
    })
    expect(readdirSync(join(folder, 'inputs', ASK))).toEqual(['b.png'])
  })

  it('a deleted message’s file is taken out, and its ask folder once empty', async () => {
    const { call } = inputs()
    await call({ session: SESSION, place: [file('old.png', undefined, OLD)], remove: [] })
    await call({ session: SESSION, place: [file('keep.png')], remove: [] })
    const r = await call({
      session: SESSION,
      place: [],
      remove: [
        { ask: OLD, name: 'old.png' },
        { ask: ASK, name: 'never-there.png' },
      ],
    })
    expect(r).toMatchObject({
      ok: true,
      value: { removed: [{ name: 'old.png' }, { name: 'never-there.png' }] },
    })
    expect(existsSync(join(folder, 'inputs', OLD))).toBe(false)
    expect(readdirSync(join(folder, 'inputs', ASK))).toEqual(['keep.png'])
  })

  it('a file placed again replaces the one there; a link planted at its name is replaced, never followed', async () => {
    const outside = join(home, 'outside.txt')
    writeFileSync(outside, 'mine')
    mkdirSync(join(folder, 'inputs', ASK), { recursive: true })
    symlinkSync(outside, join(folder, 'inputs', ASK, 'a.png'))
    const r = await inputs().call({ session: SESSION, place: [file('a.png')], remove: [] })
    expect(r).toMatchObject({ ok: true, value: { placed: [{ name: 'a.png' }] } })
    expect(statSync(join(folder, 'inputs', ASK, 'a.png')).isFile()).toBe(true)
    expect(readFileSync(outside, 'utf8')).toBe('mine')
  })

  it('an inputs folder or an ask folder that is a link refuses: nothing is written through it', async () => {
    const elsewhere = join(home, 'elsewhere')
    mkdirSync(elsewhere)
    symlinkSync(elsewhere, join(folder, 'inputs'))
    expect(await inputs().call({ session: SESSION, place: [file('a.png')], remove: [] })).toEqual({
      ok: false,
      code: 'no_folder',
    })
    rmSync(join(folder, 'inputs'))
    mkdirSync(join(folder, 'inputs'))
    symlinkSync(elsewhere, join(folder, 'inputs', ASK))
    const r = await inputs().call({
      session: SESSION,
      place: [file('a.png')],
      remove: [{ ask: ASK, name: 'x' }],
    })
    // Nothing is taken out through the link either, so it is not named removed (tried again).
    expect(r).toMatchObject({
      ok: true,
      value: { placed: [], failed: [{ name: 'a.png' }], removed: [] },
    })
    expect(readdirSync(elsewhere)).toEqual([])
  })

  it('a session with no live folder here answers no_folder; a call that names a path does not parse', async () => {
    const { call, links } = inputs({ canvasOf: () => null })
    expect(await call({ session: SESSION, place: [file('a.png')], remove: [] })).toEqual({
      ok: false,
      code: 'no_folder',
    })
    const { call: call2 } = inputs()
    expect(
      await call2({ session: SESSION, place: [{ ...file('a.png'), name: '../../x' }], remove: [] }),
    ).toEqual({ ok: false, code: 'invalid' })
    expect(links.got).toEqual([])
    expect(existsSync(join(home, 'x'))).toBe(false)
  })

  it('time spent: files left when the deadline passes are named failed', async () => {
    // The clock moves only here, 40 ms a download, so a busy machine can't spend the 60 ms.
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] })
    const given: (number | undefined)[] = []
    const links: FileLinks = {
      download: (_link, dest, o) => {
        given.push(o?.deadlineMs)
        jest.advanceTimersByTime(40)
        writeFileSync(dest, 'x')
        return Promise.resolve({ ok: true })
      },
    }
    const placer = createCanvasInputs({
      canvasOf: () => join(folder, 'canvas'),
      links,
      toJpeg: null,
      deadlineMs: 60,
    })
    const r = readCanvasInputsAnswer(
      await placer.call('canvas_inputs', {
        session: SESSION,
        place: [file('a.png'), file('b.png'), file('c.png')],
        remove: [],
      }),
    )
    // a lands at 40 ms; b's download ends at 80, past the deadline; c is never started.
    expect(r).toMatchObject({
      ok: true,
      value: { placed: [{ name: 'a.png' }], failed: [{ name: 'b.png' }, { name: 'c.png' }] },
    })
    expect(given).toEqual([60, 20])
    expect(readdirSync(join(folder, 'inputs', ASK))).toEqual(['a.png'])
  })
})
