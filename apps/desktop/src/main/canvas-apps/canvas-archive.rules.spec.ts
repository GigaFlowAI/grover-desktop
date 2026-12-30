import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { S3_DOMAIN } from '@grover/device-protocol'
import {
  createFileLinks,
  downloadDeadline,
  type LinkFetch,
  type LinkResponse,
} from './canvas-archive'

// the desktop's download of a presigned link
// to the files bucket. Only a link `fileLinkTarget` accepts is fetched, never through a redirect;
// the body is exactly the link's bytes; a failure leaves nothing behind; nothing logs a link or a
// path.

const ORIGIN = 'http://localhost:3000'
const S3 = `https://grover-files.s3.us-east-1.${S3_DOMAIN}/t_1/f.png?X-Amz-Signature=abc`

const body = (...chunks: string[]): AsyncIterable<Uint8Array> => ({
  async *[Symbol.asyncIterator]() {
    for (const c of chunks) {
      await Promise.resolve()
      yield new TextEncoder().encode(c)
    }
  },
})

const answer = (o: Partial<LinkResponse> & { length?: string } = {}): LinkResponse => ({
  status: o.status ?? 200,
  headers: { get: (n) => (n === 'content-length' ? (o.length ?? null) : null) },
  body: o.body === undefined ? body('hello') : o.body,
})

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'file-links-'))
})
afterEach(() => {
  jest.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

function links(fetch: LinkFetch) {
  const logged: { event: string; fields?: object }[] = []
  const l = createFileLinks({
    fetch,
    origin: ORIGIN,
    log: (event, fields) => logged.push({ event, ...(fields ? { fields } : {}) }),
  })
  return { l, logged }
}

describe('a presigned link downloaded by the desktop', () => {
  it('the file is written whole at dest, 0600, through a GET that never follows a redirect', async () => {
    const seen: { url: string; init: Parameters<LinkFetch>[1] }[] = []
    const { l } = links((url, init) => {
      seen.push({ url, init })
      return Promise.resolve(answer({ length: '5' }))
    })
    const dest = join(dir, 'photo.png')
    expect(await l.download({ link: S3, bytes: 5 }, dest)).toEqual({ ok: true })
    expect(readFileSync(dest, 'utf8')).toBe('hello')
    expect(statSync(dest).mode & 0o777).toBe(0o600)
    expect(seen).toHaveLength(1)
    expect(seen[0]!.url).toBe(S3)
    expect(seen[0]!.init.method).toBe('GET')
    expect(seen[0]!.init.redirect).toBe('error')
    // The stored bytes as they are: a length is the stored length.
    expect(seen[0]!.init.headers).toEqual({ 'accept-encoding': 'identity' })
    expect(readdirSync(dir)).toEqual(['photo.png'])
  })

  it('the fake store’s local link is fetched on the desktop’s own origin', async () => {
    const urls: string[] = []
    const { l } = links((url) => {
      urls.push(url)
      return Promise.resolve(answer())
    })
    const r = await l.download({ link: '/api/v1/dev/files/abc.def', bytes: 5 }, join(dir, 'a'))
    expect(r).toEqual({ ok: true })
    expect(urls).toEqual([`${ORIGIN}/api/v1/dev/files/abc.def`])
  })

  it('a link to any other host is refused before anything is fetched', async () => {
    const fetch = jest.fn<ReturnType<LinkFetch>, Parameters<LinkFetch>>()
    const { l, logged } = links(fetch)
    for (const link of ['https://evil.example/f', '/api/v1/auth/me', 'http://169.254.169.254/'])
      expect(await l.download({ link, bytes: 1 }, join(dir, 'x'))).toEqual({
        ok: false,
        why: 'refused',
      })
    expect(fetch).not.toHaveBeenCalled()
    expect(readdirSync(dir)).toEqual([])
    expect(logged.every((e) => e.event === 'file_link_refused')).toBe(true)
  })

  it.each([
    ['an expired link (403)', answer({ status: 403 }), 'status'],
    ['a content-length that disagrees', answer({ length: '6' }), 'length'],
    ['a body past its bytes', answer({ body: body('hel', 'lo!') }), 'length'],
    ['a body that ends short', answer({ body: body('hell') }), 'length'],
    ['no body', answer({ body: null }), 'length'],
  ] as const)('%s fails and leaves nothing behind', async (_why, res, why) => {
    const { l, logged } = links(() => Promise.resolve(res))
    expect(await l.download({ link: S3, bytes: 5 }, join(dir, 'f'))).toEqual({ ok: false, why })
    expect(readdirSync(dir)).toEqual([])
    expect(logged).toEqual([{ event: 'file_link_failed', fields: { why } }])
  })

  it('a redirect or a network failure reads unreachable', async () => {
    const { l } = links(() => Promise.reject(new TypeError('fetch failed: redirect mode is error')))
    expect(await l.download({ link: S3, bytes: 5 }, join(dir, 'f'))).toEqual({
      ok: false,
      why: 'unreachable',
    })
    expect(readdirSync(dir)).toEqual([])
  })

  it('a body that stalls past the deadline is stopped: timeout', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] })
    const abortedAt: Record<number, boolean> = {}
    const stalled: LinkFetch = (_url, init) =>
      Promise.resolve(
        answer({
          body: {
            async *[Symbol.asyncIterator]() {
              yield new TextEncoder().encode('he')
              const stopped = new Promise((_ok, fail) =>
                init.signal.addEventListener('abort', () => fail(new Error('aborted'))),
              )
              // The deadline passes only once the body is stalled, however slow the machine.
              jest.advanceTimersByTime(49)
              abortedAt[49] = init.signal.aborted
              jest.advanceTimersByTime(1)
              abortedAt[50] = init.signal.aborted
              await stopped
            },
          },
        }),
      )
    const { l } = links(stalled)
    expect(await l.download({ link: S3, bytes: 5 }, join(dir, 'f'), { deadlineMs: 50 })).toEqual({
      ok: false,
      why: 'timeout',
    })
    expect(abortedAt).toEqual({ 49: false, 50: true })
    expect(readdirSync(dir)).toEqual([])
  })

  it('a file already at dest is replaced whole; a link planted there is replaced, never followed', async () => {
    const outside = join(dir, 'outside.txt')
    const { l } = links(() => Promise.resolve(answer()))
    const dest = join(dir, 'f')
    symlinkSync(outside, dest)
    expect(await l.download({ link: S3, bytes: 5 }, dest)).toEqual({ ok: true })
    expect(statSync(dest).isFile()).toBe(true)
    expect(readFileSync(dest, 'utf8')).toBe('hello')
    expect(readdirSync(dir).sort()).toEqual(['f'])
  })

  it('nothing logged names a link or a path', async () => {
    const { l, logged } = links(() => Promise.resolve(answer({ status: 403 })))
    await l.download({ link: S3, bytes: 5 }, join(dir, 'secret-name.png'))
    await l.download({ link: 'https://evil.example/x', bytes: 5 }, join(dir, 'y'))
    const text = JSON.stringify(logged)
    expect(text).not.toContain(S3_DOMAIN)
    expect(text).not.toContain('evil')
    expect(text).not.toContain('secret-name')
    expect(text).not.toContain(dir)
  })

  it('the default deadline grows with the file: 30 s, plus a second a MiB', () => {
    expect(downloadDeadline(0)).toBe(30_000)
    expect(downloadDeadline(5)).toBe(31_000)
    expect(downloadDeadline(200 * 1024 * 1024)).toBe(230_000)
  })

  it('a long body is written whole, chunk after chunk', async () => {
    const chunks = Array.from({ length: 50 }, (_v, i) => String(i % 10).repeat(1000))
    const { l } = links(() => Promise.resolve(answer({ body: body(...chunks) })))
    const dest = join(dir, 'big')
    expect(await l.download({ link: S3, bytes: 50_000 }, dest)).toEqual({ ok: true })
    expect(readFileSync(dest, 'utf8')).toBe(chunks.join(''))
  })
})
