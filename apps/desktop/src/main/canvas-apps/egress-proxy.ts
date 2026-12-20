import {
  STATUS_CODES,
  createServer,
  request,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import type { Socket } from 'node:net'
import { Transform, type Duplex, type TransformCallback } from 'node:stream'
import { EGRESS_LIMITS, type EgressVerdict } from '@grover/device-protocol'
import type { Log } from '../compose'
import {
  EGRESS_CONNECT_TIMEOUT_MS,
  absoluteTarget,
  bucketTake,
  checkTarget,
  connectTarget,
  egressProxyEnv,
  forwardHeaders,
  fullBucket,
  proxyAuthorized,
  underConnectionCap,
  upstreamRequestHeaders,
  verdictStatus,
  type Bucket,
} from './egress-proxy.rules'

// one HTTP proxy per canvas session in Electron main, on a loopback
// port, the only network a sandboxed app has (the seatbelt profile allows only this port).
//
//   auth       `Proxy-Authorization` carries the session's secret (in the app's env), so another
//              session's app or another local program can't use it; it closes when the session's
//              server stops (`stop`), so an orphan can't keep using it (L1).
//   forms      `CONNECT host:443` (a tunnel) and absolute-form `GET http://host/…`; nothing else.
//   checked    every CONNECT, every absolute-form request (each opens its own upstream connection;
//              a kept-alive client's next request is checked again from scratch): ports 80/443,
//              the name rule, the name resolved NOW, `egressVerdict` against the Mac's interface
//              addresses read NOW; then a dial to the checked address itself (no second lookup).
//   no follow  the proxy passes every response back as is and never follows a redirect; the app's
//              next request is checked like any other (step 8).
//   capped     50 upstream connections and 5 MB/s (both ways together) per session.
//
// Nothing logs a URL, a name or a byte of traffic: only the refusal reason and counts.

/** A check (lookups included) that takes longer is refused; its slot is held until then. */
export const EGRESS_CHECK_TIMEOUT_MS = 5_000

export interface EgressProxyDeps {
  /** Every address a name resolves to (A and AAAA). */
  readonly resolve: (name: string) => Promise<readonly string[]>
  /** The Mac's own addresses and on-link prefixes, read at each connection (step 3). */
  readonly hostAddresses: () => readonly string[]
  /** The network's own NAT64 prefixes (RFC 7050), decoded like 64:ff9b::/96. */
  readonly nat64Prefixes: () => Promise<readonly string[]>
  /** Dials one checked address (an IP literal: no lookup). */
  readonly connect: (address: string, port: number) => Socket
  readonly now: () => number
  readonly secret: () => string
  readonly log: Log
  /** Step 6's rate; EGRESS_LIMITS.bytesPerSecond unless a spec says otherwise. */
  readonly bytesPerSecond?: number
  /**
   * The loopback port to listen on: any free one (0) unless given. The cloud box's proxy
   * (session-host template egress-proxy.cjs) listens on its firewall's one open port, 980.
   */
  readonly port?: number
}

export interface EgressProxy {
  readonly sessionId: string
  readonly port: number
  /** HTTP_PROXY, HTTPS_PROXY (with the secret), NODE_USE_ENV_PROXY=1: merge into the app's env. */
  readonly env: Readonly<Record<string, string>>
  /** Upstream connections open now. */
  openConnections(): number
  /** Whether `stop` was called. */
  closed(): boolean
  /** Closes the listener and every connection through it. */
  stop(): Promise<void>
}

/** Step 6's byte budget, shared by every connection of one session. */
class Limiter {
  private bucket: Bucket
  constructor(
    private readonly now: () => number,
    private readonly rate: number,
  ) {
    this.bucket = fullBucket(now(), rate)
  }
  take(bytes: number): number {
    const r = bucketTake(this.bucket, this.now(), bytes, this.rate)
    this.bucket = r.bucket
    return r.waitMs
  }
}

class Throttle extends Transform {
  private timer: NodeJS.Timeout | null = null
  constructor(private readonly limiter: Limiter) {
    super()
  }
  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback): void {
    const wait = this.limiter.take(chunk.length)
    if (wait <= 0) return cb(null, chunk)
    this.timer = setTimeout(() => {
      this.timer = null
      cb(null, chunk)
    }, wait)
  }
  override _destroy(err: Error | null, cb: (error: Error | null) => void): void {
    if (this.timer) clearTimeout(this.timer)
    cb(err)
  }
}

function refuseSocket(socket: Socket, status: number, extra = ''): void {
  if (socket.destroyed) return
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_CODES[status] ?? ''}\r\n${extra}Connection: close\r\nContent-Length: 0\r\n\r\n`,
  )
}

function refuseResponse(
  res: ServerResponse,
  status: number,
  headers: Record<string, string> = {},
): void {
  if (res.headersSent) return void res.destroy()
  res.writeHead(status, { ...headers, connection: 'close', 'content-length': '0' })
  res.end()
}

/** The most a client may send before its tunnel opens. */
const EARLY_MAX = 64 * 1024

const AUTH_CHALLENGE = { 'proxy-authenticate': 'Basic realm="grover"' }

/** Starts one session's proxy on `127.0.0.1:<free port>` (or `deps.port`). */
export async function startEgressProxy(
  sessionId: string,
  deps: EgressProxyDeps,
): Promise<EgressProxy> {
  const secret = deps.secret()
  const limiter = new Limiter(deps.now, deps.bytesPerSecond ?? EGRESS_LIMITS.bytesPerSecond)
  const clients = new Set<Socket>()
  const upstreams = new Set<Socket>()
  let open = 0
  let stopped = false

  const refused = (form: string, reason: string) =>
    deps.log('egress.refused', { sessionId, form, reason })

  /** Reserves a connection slot, or null at the cap; the returned function frees it once. */
  const reserve = (): (() => void) | null => {
    if (!underConnectionCap(open)) return null
    open++
    let freed = false
    return () => {
      if (!freed) {
        freed = true
        open--
      }
    }
  }

  /** Steps 1–5 for one connection, refused past EGRESS_CHECK_TIMEOUT_MS. */
  const check = (host: string, port: number): Promise<EgressVerdict> => {
    let timer: NodeJS.Timeout | undefined
    const late = new Promise<EgressVerdict>((resolve) => {
      timer = setTimeout(
        () => resolve({ ok: false, reason: 'timeout', address: null }),
        EGRESS_CHECK_TIMEOUT_MS,
      )
    })
    return Promise.race([checkTarget(host, port, deps), late]).finally(() => clearTimeout(timer))
  }

  const dial = (address: string, port: number): Socket => {
    const up = deps.connect(address, port)
    upstreams.add(up)
    up.once('close', () => upstreams.delete(up))
    up.setTimeout(EGRESS_CONNECT_TIMEOUT_MS, () => up.destroy(new Error('egress: connect timeout')))
    up.once('connect', () => up.setTimeout(0))
    return up
  }

  const server = createServer()
  server.on('connection', (socket: Socket) => {
    clients.add(socket)
    socket.once('close', () => clients.delete(socket))
  })
  server.on('clientError', (_err: Error, socket: Duplex) => {
    socket.destroy()
  })
  // An `Upgrade` (WebSocket over plain HTTP, h2c) is refused: TLS WebSockets go through CONNECT.
  server.on('upgrade', (_req: IncomingMessage, socket: Duplex) => {
    refused('upgrade', 'upgrade')
    refuseSocket(socket as Socket, 403)
  })

  server.on('connect', (req: IncomingMessage, duplex: Duplex, head: Buffer) => {
    const client = duplex as Socket
    client.on('error', () => client.destroy())
    if (stopped) return void client.destroy()
    if (!proxyAuthorized(req.headers['proxy-authorization'], secret)) {
      refused('connect', 'auth')
      return refuseSocket(client, 407, 'Proxy-Authenticate: Basic realm="grover"\r\n')
    }
    const read = connectTarget(req.url ?? '')
    if (!read.ok) {
      refused('connect', read.reason)
      return refuseSocket(client, read.status)
    }
    const free = reserve()
    if (!free) {
      refused('connect', 'cap')
      return refuseSocket(client, 503)
    }
    // The slot stays taken until the check settles, even if the client goes: closing and
    // reopening can't stack more lookups than the cap. A client that ends (the server keeps it
    // half-open) or closes before the tunnel opens is gone.
    // Bytes the client sends before the tunnel opens are held (up to EARLY_MAX), which also reads
    // the socket so its end is seen.
    let gone = false
    const leave = () => (gone = true)
    const early: Buffer[] = []
    let earlyBytes = 0
    const onEarly = (d: Buffer) => {
      earlyBytes += d.length
      if (earlyBytes > EARLY_MAX) client.destroy()
      else early.push(d)
    }
    client.on('data', onEarly).once('end', leave).once('close', leave)
    void check(read.target.host, read.target.port).then((v) => {
      if (stopped || gone || client.destroyed) {
        client.destroy()
        return free()
      }
      client.once('close', free)
      if (!v.ok) {
        refused('connect', v.reason)
        free()
        return refuseSocket(client, verdictStatus(v))
      }
      const up = dial(v.address, read.target.port)
      up.once('close', () => {
        free()
        client.destroy()
      })
      up.once('error', () => {
        if (!client.destroyed && client.bytesWritten === 0) refuseSocket(client, 502)
        else client.destroy()
      })
      client.once('close', () => up.destroy())
      up.once('connect', () => {
        if (gone || client.destroyed) return void up.destroy()
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
        const outbound = new Throttle(limiter)
        const inbound = new Throttle(limiter)
        outbound.on('error', () => up.destroy())
        inbound.on('error', () => client.destroy())
        client.off('data', onEarly)
        for (const chunk of [head, ...early]) if (chunk.length > 0) outbound.write(chunk)
        client.pipe(outbound).pipe(up)
        up.pipe(inbound).pipe(client)
      })
    })
  })

  server.on('request', (req: IncomingMessage, res: ServerResponse) => {
    if (stopped) return void res.destroy()
    if (!proxyAuthorized(req.headers['proxy-authorization'], secret)) {
      refused('absolute', 'auth')
      return refuseResponse(res, 407, AUTH_CHALLENGE)
    }
    const read = absoluteTarget(req.url ?? '', req.headers.host)
    if (!read.ok) {
      refused('absolute', read.reason)
      return refuseResponse(res, read.status)
    }
    const free = reserve()
    if (!free) {
      refused('absolute', 'cap')
      return refuseResponse(res, 503)
    }
    let gone = false
    res.once('close', () => (gone = true))
    const target = read.target
    void check(target.host, target.port).then((v) => {
      if (stopped || gone) return free()
      res.once('close', free)
      if (!v.ok) {
        refused('absolute', v.reason)
        return refuseResponse(res, verdictStatus(v))
      }
      const headers = upstreamRequestHeaders(req.headers, target.hostHeader)
      // No agent: this request gets its own connection to the checked address, closed after.
      const upReq = request({
        method: req.method ?? 'GET',
        path: target.path,
        headers,
        setHost: false,
        createConnection: () => dial(v.address, target.port),
      })
      upReq.on('error', () => refuseResponse(res, 502))
      upReq.on('response', (upRes) => {
        // Passed back as is, redirects included: never followed here (step 8).
        res.writeHead(upRes.statusCode ?? 502, forwardHeaders(upRes.headers))
        const inbound = new Throttle(limiter)
        inbound.on('error', () => res.destroy())
        upRes.on('error', () => res.destroy())
        upRes.pipe(inbound).pipe(res)
      })
      res.once('close', () => upReq.destroy())
      const outbound = new Throttle(limiter)
      outbound.on('error', () => upReq.destroy())
      req.pipe(outbound).pipe(upReq)
    })
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(deps.port ?? 0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  server.maxConnections = EGRESS_LIMITS.connections * 2
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  deps.log('egress.started', { sessionId, port })

  return {
    sessionId,
    port,
    env: egressProxyEnv(port, secret),
    openConnections: () => open,
    closed: () => stopped,
    stop: () =>
      new Promise<void>((resolve) => {
        if (stopped) return resolve()
        stopped = true
        for (const s of upstreams) s.destroy()
        for (const s of clients) s.destroy()
        server.close(() => {
          deps.log('egress.stopped', { sessionId })
          resolve()
        })
      }),
  }
}
