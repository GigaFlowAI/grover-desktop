import {
  createServer as createHttpServer,
  request,
  Agent,
  type Server as HttpServer,
} from 'node:http'
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { nodeEgressDeps } from './egress-node'
import { startEgressProxy, type EgressProxy, type EgressProxyDeps } from './egress-proxy'
import { egressProxies } from './egress-proxies'

// the proxy in
// process, with a fake resolver and a fake dialer. No real network: "upstreams" are two loopback
// servers the fake dialer reaches whatever public address the proxy checked, and the spec asserts
// which address that was.

const PUBLIC = '93.184.216.34'

let echo: Server
let web: HttpServer
let webSeen: { url: string; headers: Record<string, unknown> }[]
let dialed: { address: string; port: number }[]
let answers: Map<string, string[][]>
let host: string[]
const logs: { event: string; fields: unknown }[] = []
const running: EgressProxy[] = []

let testOver = false

/**
 * Waits for what a test needs to have happened, never for a time: `seen` is asked again each turn
 * of the event loop, and only Jest's own test timeout ends a wait that never comes true.
 */
async function until(seen: () => boolean, eachTurn?: () => void): Promise<void> {
  while (!seen()) {
    if (testOver) throw new Error('the test ended while waiting')
    eachTurn?.()
    await new Promise((r) => setImmediate(r))
  }
}

const portOf = (s: Server | HttpServer) => (s.address() as AddressInfo).port

function deps(over: Partial<EgressProxyDeps> = {}): EgressProxyDeps {
  return {
    resolve: (name) => {
      const queue = answers.get(name)
      if (!queue || queue.length === 0) return Promise.resolve([])
      return Promise.resolve(
        queue.length > 1 ? (queue.shift() as string[]) : (queue[0] as string[]),
      )
    },
    hostAddresses: () => host,
    nat64Prefixes: () => Promise.resolve([]),
    connect: (address, port) => {
      dialed.push({ address, port })
      return connect(port === 443 ? portOf(echo) : portOf(web), '127.0.0.1')
    },
    now: () => Date.now(),
    secret: () => 's3cret',
    log: (event, fields) => logs.push({ event, fields }),
    ...over,
  }
}

async function start(over: Partial<EgressProxyDeps> = {}): Promise<EgressProxy> {
  const p = await startEgressProxy('sess-1', deps(over))
  running.push(p)
  return p
}

const AUTH = `Basic ${Buffer.from('grover:s3cret').toString('base64')}`

/** Sends raw bytes to the proxy; resolves with the first response head and the open socket. */
function raw(port: number, text: string): Promise<{ head: string; socket: Socket }> {
  return new Promise((resolve, reject) => {
    const socket = connect(port, '127.0.0.1')
    let buf = ''
    socket.on('error', reject)
    socket.on('data', function onData(d) {
      buf += d.toString('latin1')
      if (buf.includes('\r\n\r\n')) {
        socket.off('data', onData)
        resolve({ head: buf, socket })
      }
    })
    socket.on('close', () => resolve({ head: buf, socket }))
    socket.write(text)
  })
}

const connectReq = (authority: string, auth: string | null = AUTH) =>
  `CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n${auth ? `Proxy-Authorization: ${auth}\r\n` : ''}\r\n`

const statusOf = (head: string) => Number(head.split(' ')[1])

function get(
  port: number,
  url: string,
  headers: Record<string, string>,
  agent?: Agent,
): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path: url, headers, ...(agent ? { agent } : {}) },
      (res) => {
        let body = ''
        res.on('data', (d) => (body += d))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
      },
    )
    req.on('error', reject)
    req.end()
  })
}

beforeEach(async () => {
  testOver = false
  dialed = []
  webSeen = []
  host = []
  answers = new Map([['example.com', [[PUBLIC]]]])
  logs.length = 0
  echo = createServer((s) => {
    s.pipe(s)
  })
  web = createHttpServer((req, res) => {
    webSeen.push({ url: req.url ?? '', headers: req.headers })
    req.resume()
    if (req.url === '/redirect') {
      res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' })
      res.end()
      return
    }
    res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': ['a=1', 'b=2'] })
    res.end(`hello ${req.url}`)
  })
  await Promise.all([
    new Promise<void>((r) => echo.listen(0, '127.0.0.1', r)),
    new Promise<void>((r) => web.listen(0, '127.0.0.1', r)),
  ])
})

afterEach(async () => {
  testOver = true
  jest.useRealTimers()
  await Promise.all(running.splice(0).map((p) => p.stop()))
  web.closeAllConnections()
  await Promise.all([new Promise((r) => echo.close(r)), new Promise((r) => web.close(r))])
})

describe('CONNECT', () => {
  it('step 5, a public name tunnels to the address it checked', async () => {
    const p = await start()
    const { head, socket } = await raw(p.port, connectReq('example.com:443'))
    expect(statusOf(head)).toBe(200)
    expect(dialed).toEqual([{ address: PUBLIC, port: 443 }])
    const back = await new Promise<string>((resolve) => {
      socket.once('data', (d) => resolve(d.toString()))
      socket.write('ping')
    })
    expect(back).toBe('ping')
    expect(p.openConnections()).toBe(1)
    socket.destroy()
  })

  it('step 1, a name resolving to loopback is refused and never dialed', async () => {
    answers.set('evil.example.org', [['127.0.0.1']])
    const p = await start()
    const { head } = await raw(p.port, connectReq('evil.example.org:443'))
    expect(statusOf(head)).toBe(403)
    expect(dialed).toEqual([])
    expect(logs).toContainEqual({
      event: 'egress.refused',
      fields: { sessionId: 'sess-1', form: 'connect', reason: 'not-public' },
    })
  })

  it.each([
    ['[::ffff:169.254.169.254]:443', 403],
    ['[64:ff9b::a9fe:a9fe]:80', 403],
    ['[::1]:443', 403],
    ['169.254.169.254:80', 403],
    ['example.com:22', 403],
    ['example.com:8443', 403],
    ['nas.local:443', 403],
    ['nope.example.org:443', 403],
  ])('steps 1–5, %s answers %d and dials nothing', async (authority, status) => {
    const p = await start()
    const { head } = await raw(p.port, connectReq(authority))
    expect(statusOf(head)).toBe(status)
    expect(dialed).toEqual([])
  })

  it('no secret or a wrong one is 407', async () => {
    const p = await start()
    const none = await raw(p.port, connectReq('example.com:443', null))
    expect(statusOf(none.head)).toBe(407)
    const wrong = await raw(
      p.port,
      connectReq('example.com:443', `Basic ${Buffer.from('grover:nope').toString('base64')}`),
    )
    expect(statusOf(wrong.head)).toBe(407)
    expect(dialed).toEqual([])
  })

  it('step 7, every CONNECT resolves again (rebinding after a first public answer)', async () => {
    answers.set('rebind.example.org', [[PUBLIC], ['10.0.0.5']])
    const p = await start()
    const first = await raw(p.port, connectReq('rebind.example.org:443'))
    expect(statusOf(first.head)).toBe(200)
    first.socket.destroy()
    const second = await raw(p.port, connectReq('rebind.example.org:443'))
    expect(statusOf(second.head)).toBe(403)
    expect(dialed).toEqual([{ address: PUBLIC, port: 443 }])
  })

  it("step 3, the Mac's addresses are read at each connection", async () => {
    answers.set('lan.example.org', [['2a02:1234:5678:9a00::1']])
    const p = await start()
    const first = await raw(p.port, connectReq('lan.example.org:443'))
    expect(statusOf(first.head)).toBe(200)
    first.socket.destroy()
    host = ['2a02:1234:5678:9a00::20/64']
    const second = await raw(p.port, connectReq('lan.example.org:443'))
    expect(statusOf(second.head)).toBe(403)
  })

  it("step 2, an address in the network's NAT64 prefix is checked as its IPv4", async () => {
    const p = await start({ nat64Prefixes: () => Promise.resolve(['2001:67c:2b0:db32::/96']) })
    const { head } = await raw(p.port, connectReq('[2001:67c:2b0:db32::a00:5]:443'))
    expect(statusOf(head)).toBe(403)
    expect(dialed).toEqual([])
  })

  it('step 6, a client closing during the lookup keeps its slot until the check settles', async () => {
    let calls = 0
    const pending: (() => void)[] = []
    const p = await start({
      resolve: () => {
        calls++
        return new Promise((r) => pending.push(() => r([PUBLIC])))
      },
    })
    const sockets = await Promise.all(
      Array.from(
        { length: 50 },
        () =>
          new Promise<Socket>((resolve) => {
            const s = connect(p.port, '127.0.0.1', () => {
              s.write(connectReq('slow.example.org:443'))
              resolve(s)
            })
          }),
      ),
    )
    await until(() => pending.length === 50)
    // Each client's end reaches the proxy before the next connection does.
    const closed = sockets.map((s) => new Promise((r) => s.once('close', r)))
    for (const s of sockets) s.destroy()
    await Promise.all(closed)
    const over = await raw(p.port, connectReq('slow.example.org:443'))
    expect(statusOf(over.head)).toBe(503)
    expect(calls).toBe(50)
    expect(p.openConnections()).toBe(50)
    for (const release of pending) release()
    await until(() => p.openConnections() === 0)
    expect(dialed).toEqual([])
  })

  it("step 6, the tunnel is held to the session's rate", async () => {
    // Only the throttle's own waits move the clock; the sockets are real.
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] })
    const p = await start({ bytesPerSecond: 200_000 })
    const { socket } = await raw(p.port, connectReq('example.com:443'))
    const size = 200_000
    const began = Date.now()
    let got = 0
    socket.on('data', (d) => (got += d.length))
    socket.write(Buffer.alloc(size, 1))
    await until(
      () => got >= size,
      () => jest.advanceTimersToNextTimer(),
    )
    // 200 KB out and 200 KB back at 200 KB/s with a one-second burst: a second (waits round up).
    expect(Date.now() - began).toBeGreaterThanOrEqual(1000)
    expect(Date.now() - began).toBeLessThanOrEqual(1010)
    socket.destroy()
  })

  it('step 6, the 51st connection at once is 503', async () => {
    const p = await start()
    const open = await Promise.all(
      Array.from({ length: 50 }, () => raw(p.port, connectReq('example.com:443'))),
    )
    expect(open.map((o) => statusOf(o.head))).toEqual(new Array(50).fill(200))
    expect(p.openConnections()).toBe(50)
    const over = await raw(p.port, connectReq('example.com:443'))
    expect(statusOf(over.head)).toBe(503)
    open[0]?.socket.destroy()
    await until(() => p.openConnections() === 49)
    const again = await raw(p.port, connectReq('example.com:443'))
    expect(statusOf(again.head)).toBe(200)
    for (const o of [...open, again]) o.socket.destroy()
  })
})

describe('absolute-form', () => {
  it('step 5, GET is sent to the checked address with its Host, never the secret', async () => {
    const p = await start()
    const r = await get(p.port, 'http://example.com/hello?x=1', {
      host: 'example.com',
      'proxy-authorization': AUTH,
      'proxy-connection': 'keep-alive',
    })
    expect(r.status).toBe(200)
    expect(r.body).toBe('hello /hello?x=1')
    expect(r.headers['set-cookie']).toEqual(['a=1', 'b=2'])
    expect(dialed).toEqual([{ address: PUBLIC, port: 80 }])
    expect(webSeen).toHaveLength(1)
    expect(webSeen[0]?.url).toBe('/hello?x=1')
    expect(webSeen[0]?.headers['host']).toBe('example.com')
    expect(webSeen[0]?.headers['proxy-authorization']).toBeUndefined()
    expect(webSeen[0]?.headers['proxy-connection']).toBeUndefined()
  })

  it('a chunked GET body goes on chunked, so it is one request upstream', async () => {
    const p = await start()
    // Once the upstream connection closes, no second request can still arrive on it.
    const upstreamClosed = new Promise((r) => web.once('connection', (s) => s.once('close', r)))
    const smuggled = 'GET /admin HTTP/1.1\r\nHost: other.example\r\n\r\n'
    const body = `${smuggled.length.toString(16)}\r\n${smuggled}\r\n0\r\n\r\n`
    const { head } = await raw(
      p.port,
      `GET http://example.com/a HTTP/1.1\r\nHost: example.com\r\nTransfer-Encoding: chunked\r\nProxy-Authorization: ${AUTH}\r\n\r\n${body}`,
    )
    expect(statusOf(head)).toBe(200)
    await upstreamClosed
    expect(webSeen.map((w) => w.url)).toEqual(['/a'])
    expect(webSeen[0]?.headers['transfer-encoding']).toBe('chunked')
  })

  it('step 8, a redirect is passed back, never followed', async () => {
    const p = await start()
    const r = await get(p.port, 'http://example.com/redirect', {
      host: 'example.com',
      'proxy-authorization': AUTH,
    })
    expect(r.status).toBe(302)
    expect(r.headers['location']).toBe('http://169.254.169.254/latest/meta-data/')
    expect(dialed).toHaveLength(1)
    // The app following it is a new request, refused from step 1.
    const next = await get(p.port, 'http://169.254.169.254/latest/meta-data/', {
      host: '169.254.169.254',
      'proxy-authorization': AUTH,
    })
    expect(next.status).toBe(403)
    expect(dialed).toHaveLength(1)
  })

  it.each([
    ['http://example.com/', { host: 'localhost' }, 403],
    ['http://example.com/', { host: 'other.example.com' }, 403],
    ['http://example.com:8080/', { host: 'example.com:8080' }, 403],
    ['http://localhost/', { host: 'localhost' }, 403],
    ['http://127.0.0.1/', { host: '127.0.0.1' }, 403],
    ['http://[::ffff:7f00:1]/', { host: '[::ffff:7f00:1]' }, 403],
    ['https://example.com/', { host: 'example.com' }, 403],
    ['http://u:p@example.com/', { host: 'example.com' }, 400],
    ['/origin-form', { host: 'example.com' }, 400],
  ])('steps 5, 7, %s %j answers %d and dials nothing', async (url, headers, status) => {
    const p = await start()
    const r = await get(p.port, url, { ...headers, 'proxy-authorization': AUTH })
    expect(r.status).toBe(status)
    expect(dialed).toEqual([])
  })

  it('no secret is 407 with a Basic challenge', async () => {
    const p = await start()
    const r = await get(p.port, 'http://example.com/', { host: 'example.com' })
    expect(r.status).toBe(407)
    expect(r.headers['proxy-authenticate']).toBe('Basic realm="grover"')
    expect(dialed).toEqual([])
  })

  it("step 7, a kept-alive client's next request is checked from scratch", async () => {
    answers.set('rebind.example.org', [[PUBLIC], ['192.168.1.1']])
    const p = await start()
    const agent = new Agent({ keepAlive: true, maxSockets: 1 })
    const h = { host: 'rebind.example.org', 'proxy-authorization': AUTH }
    const first = await get(p.port, 'http://rebind.example.org/a', h, agent)
    const second = await get(p.port, 'http://rebind.example.org/b', h, agent)
    agent.destroy()
    expect([first.status, second.status]).toEqual([200, 403])
    expect(dialed).toEqual([{ address: PUBLIC, port: 80 }])
  })

  it('an Upgrade request is refused', async () => {
    const p = await start()
    const { head } = await raw(
      p.port,
      `GET http://example.com/ws HTTP/1.1\r\nHost: example.com\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nProxy-Authorization: ${AUTH}\r\n\r\n`,
    )
    expect(statusOf(head)).toBe(403)
    expect(dialed).toEqual([])
  })
})

describe('stop and the per-session registry', () => {
  it('stop closes the listener and every tunnel', async () => {
    const p = await start()
    const { head, socket } = await raw(p.port, connectReq('example.com:443'))
    expect(statusOf(head)).toBe(200)
    const closed = new Promise((r) => socket.once('close', r))
    await p.stop()
    await closed
    await expect(
      new Promise((resolve, reject) => {
        const s = connect(p.port, '127.0.0.1')
        s.once('connect', () => {
          s.destroy()
          resolve('connected')
        })
        s.once('error', reject)
      }),
    ).rejects.toMatchObject({ code: 'ECONNREFUSED' })
  })

  it('the real dialer connects to an IP literal and never looks a name up', async () => {
    const real = nodeEgressDeps(() => undefined)
    const ok = real.connect('127.0.0.1', portOf(echo))
    await new Promise((resolve, reject) => {
      ok.once('connect', resolve)
      ok.once('error', reject)
    })
    ok.destroy()
    const named = real.connect('localhost', portOf(echo))
    await expect(
      new Promise((resolve, reject) => {
        named.once('connect', resolve)
        named.once('error', reject)
      }),
    ).rejects.toThrow('egress: no second lookup')
  })

  it('a proxy stopped directly is started again by the registry', async () => {
    const all = egressProxies(deps())
    const a = await all.start('a')
    await a.stop()
    expect(a.closed()).toBe(true)
    const again = await all.start('a')
    expect(again).not.toBe(a)
    expect(again.closed()).toBe(false)
    await all.stopAll()
  })

  it('one proxy per session, each with its own port and secret', async () => {
    let n = 0
    const all = egressProxies(deps({ secret: () => `secret-${++n}` }))
    const a = await all.start('a')
    expect(await all.start('a')).toBe(a)
    const b = await all.start('b')
    expect(a.port).not.toBe(b.port)
    expect(a.env['HTTPS_PROXY']).toBe(`http://grover:secret-1@127.0.0.1:${a.port}`)
    expect(b.env['HTTPS_PROXY']).toBe(`http://grover:secret-2@127.0.0.1:${b.port}`)
    expect(a.env['NODE_USE_ENV_PROXY']).toBe('1')
    expect(all.list().sort((x, y) => x.sessionId.localeCompare(y.sessionId))).toEqual([
      { sessionId: 'a', port: a.port },
      { sessionId: 'b', port: b.port },
    ])
    // Session b's secret doesn't open session a's proxy.
    const cross = await raw(
      a.port,
      connectReq('example.com:443', `Basic ${Buffer.from('grover:secret-2').toString('base64')}`),
    )
    expect(statusOf(cross.head)).toBe(407)
    await all.stop('a')
    expect(all.list()).toEqual([{ sessionId: 'b', port: b.port }])
    await all.stopAll()
    expect(all.list()).toEqual([])
  })
})
