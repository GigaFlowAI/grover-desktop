import { WebSocket } from 'ws'
import { PTY_PLAN_FRAME, type JsonValue, type PtyPlanAnswerFrame } from '@grover/device-protocol'
import type { PlanChannel } from '../pty/pty-plan'
import {
  LOCAL_FRAME_MAX,
  LOCAL_PING_MS,
  LOCAL_SOCKET_PATH,
  readServerFrame,
  type HelloFrame,
  type RpcFrame,
} from '../../contracts/device'
import type { Timers } from '../capture/frames'
import { realTimers } from '../capture/frames'
import type { Log } from '../compose'
import { RefusedError, type Tokens } from './tokens'
import { identityHeaders } from '../user-agent'

// the one outbound `wss` connection to the API's
// local-connector socket. It only dials out: nothing listens. The first frame is `hello` (protocol,
// manifest, tools); keep-alive pings every 30 s; after a drop it reconnects after 1, 2, 4 … 60 s.
// A refused refresh ends the loop: the desktop stops answering until it pairs again.

/** how long a quit waits for the API to close the socket before cutting it. */
export const QUIT_CLOSE_MS = 1000
/** WebSocket's "going away": the endpoint is leaving. */
const GOING_AWAY = 1001

/** the wait before attempt `n` (0 = the first retry): 1, 2, 4 … 60 s. */
export function backoffMs(attempt: number): number {
  return Math.min(60_000, 1000 * 2 ** Math.max(0, attempt))
}

/** The socket's address: the API base with a `ws` scheme, at `/local/socket`. */
export function socketUrl(apiBase: string): string {
  const u = new URL(apiBase)
  u.protocol = u.protocol === 'https:' ? 'wss:' : 'ws:'
  return u.toString().replace(/\/$/, '') + LOCAL_SOCKET_PATH
}

export type SocketState = 'idle' | 'connecting' | 'open' | 'backoff' | 'reconnect'

export interface SocketDeps {
  readonly url: string
  /**
   * the desktop's name on the upgrade request. `ws` sends no `user-agent` of its own, and
   * the API's edge refuses a request without one.
   */
  readonly userAgent: string
  readonly tokens: Tokens
  readonly hello: () => HelloFrame
  /** A frame from the API (an `rpc` request or notification), with the generation it arrived on. */
  readonly onFrame: (frame: RpcFrame, generation: number) => void
  readonly onState: (state: SocketState) => void
  readonly log: Log
  readonly timers?: Timers
  readonly backoff?: (attempt: number) => number
  readonly pingMs?: number
}

export interface DeviceSocket {
  start(): void
  stop(): void
  /**
   * sends one last frame, closes the socket cleanly and stops for good. Resolves
   * once the socket closed, or after `waitMs` (then the line is cut).
   */
  quit(last: object, waitMs?: number): Promise<void>
  state(): SocketState
  /** The count of connections opened; an answer belongs to the one it was asked on. */
  generation(): number
  /** Sends one frame up; false when there is no open socket or the frame is over the limit. */
  send(frame: object, generation?: number): boolean
  /** Unsent bytes (frames are not queued behind a slow socket). */
  backlog(): number
  /** The network came back (or the computer woke): do not wait out the backoff. */
  retryNow(): void
  /** The features the API's `welcome` named for this connection; none before it or when down. */
  features(): readonly string[]
  /**
   * `pty@1`'s launch over this socket: ready only while it is open and the API's `welcome` named
   * `pty.plan` (protocol 1.4; a side sends a frame type only when both speak it).
   */
  planChannel(): PlanChannel
}

export function createDeviceSocket(d: SocketDeps): DeviceSocket {
  const timers = d.timers ?? realTimers
  const backoff = d.backoff ?? backoffMs
  const pingMs = d.pingMs ?? LOCAL_PING_MS
  let state: SocketState = 'idle'
  let ws: WebSocket | null = null
  let running = false
  let attempt = 0
  let generation = 0
  let loop = 0 // bumped by start and stop: a connect begun before it must not go on
  let retry: unknown = null
  let pinger: unknown = null
  let ponged = true
  let forceRefresh = false
  let features: readonly string[] = []
  const planListeners = new Set<(frame: PtyPlanAnswerFrame) => void>()
  const downListeners = new Set<() => void>()

  const openFeatures = (): readonly string[] =>
    ws && ws.readyState === WebSocket.OPEN ? features : []
  function sendFrame(frame: object, gen?: number): boolean {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false
    if (gen !== undefined && gen !== generation) return false // that socket is gone
    const text = JSON.stringify(frame)
    if (Buffer.byteLength(text) > LOCAL_FRAME_MAX) return false
    ws.send(text)
    return true
  }

  const set = (s: SocketState): void => {
    if (state === s) return
    state = s
    d.onState(s)
  }
  const clearTimers = (): void => {
    if (retry !== null) timers.clearTimeout(retry)
    if (pinger !== null) timers.clearTimeout(pinger)
    retry = pinger = null
  }

  const later = (): void => {
    if (!running) return
    set('backoff')
    const wait = backoff(attempt++)
    retry = timers.setTimeout(() => void connect(), wait)
  }

  const ping = (): void => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    if (!ponged) {
      d.log('socket_ping_lost')
      ws.terminate() // the line is dead; 'close' follows and reconnects
      return
    }
    ponged = false
    ws.ping()
    pinger = timers.setTimeout(ping, pingMs)
  }

  async function connect(): Promise<void> {
    retry = null
    if (!running) return
    const epoch = loop
    set('connecting')
    let token: string
    try {
      token = await d.tokens.accessToken(forceRefresh)
      forceRefresh = false
    } catch (e) {
      if (e instanceof RefusedError) {
        running = false
        set('reconnect') // stop answering until the person pairs again
        return
      }
      if (epoch !== loop) return
      d.log('socket_token_failed')
      return later()
    }
    if (!running || epoch !== loop) return
    const mine = ++generation
    features = []
    const sock = new WebSocket(d.url, {
      headers: { authorization: `Bearer ${token}`, ...identityHeaders(d.userAgent) },
      maxPayload: LOCAL_FRAME_MAX,
      perMessageDeflate: false,
    })
    ws = sock
    sock.on('error', () => undefined) // 'close' follows
    sock.on('unexpected-response', (_req, res) => {
      if (res.statusCode === 401) forceRefresh = true // an old access token: refresh first
      d.log('socket_refused', { status: res.statusCode ?? 0 })
      res.resume()
      sock.terminate() // with a listener `ws` leaves the request open; 'close' then retries
    })
    sock.on('open', () => {
      attempt = 0
      ponged = true
      set('open')
      sock.send(JSON.stringify(d.hello()))
      pinger = timers.setTimeout(ping, pingMs)
    })
    sock.on('pong', () => {
      ponged = true
    })
    sock.on('message', (data) => {
      const raw = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as Buffer)
      let json: JsonValue
      try {
        json = JSON.parse(raw.toString('utf8')) as JsonValue
      } catch {
        return d.log('socket_frame_unreadable')
      }
      // read tolerantly: unknown fields are stripped, and any other frame type from the
      // API (a welcome, one this build doesn't know) needs no answer from a tab device.
      const frame = readServerFrame(json)
      if (!frame.ok) return
      if (frame.frame.type === 'rpc') d.onFrame(frame.frame, mine)
      // What both sides speak on this connection: a side sends a frame type only then.
      else if (frame.frame.type === 'welcome') features = [...frame.frame.features]
      else if (frame.frame.type === PTY_PLAN_FRAME && ws === sock)
        for (const l of [...planListeners]) l(frame.frame)
    })
    sock.on('close', () => {
      if (ws !== sock) return
      ws = null
      features = []
      for (const l of [...downListeners]) l()
      clearTimers()
      later()
    })
  }

  return {
    start() {
      if (running) return
      running = true
      loop++
      attempt = 0
      void connect()
    },
    stop() {
      running = false
      loop++
      clearTimers()
      const sock = ws
      ws = null
      sock?.terminate()
      for (const l of [...downListeners]) l()
      set('idle')
    },
    quit(last, waitMs = QUIT_CLOSE_MS) {
      running = false
      loop++
      clearTimers()
      const sock = ws
      ws = null // its 'close' no longer reconnects
      for (const l of [...downListeners]) l()
      if (!sock || sock.readyState !== WebSocket.OPEN) {
        sock?.terminate()
        set('idle')
        return Promise.resolve()
      }
      const text = JSON.stringify(last)
      if (Buffer.byteLength(text) <= LOCAL_FRAME_MAX) sock.send(text)
      return new Promise<void>((resolve) => {
        const cut = timers.setTimeout(() => {
          sock.terminate()
          resolve()
        }, waitMs)
        sock.once('close', () => {
          timers.clearTimeout(cut)
          resolve()
        })
        sock.close(GOING_AWAY) // after the frame: a close is sent behind what was queued
      }).then(() => set('idle'))
    },
    state: () => state,
    generation: () => generation,
    send: sendFrame,
    backlog: () => ws?.bufferedAmount ?? 0,
    features: openFeatures,
    planChannel(): PlanChannel {
      return {
        ready: () => state === 'open' && openFeatures().includes(PTY_PLAN_FRAME),
        send: (frame) => sendFrame(frame),
        onAnswer(fn) {
          planListeners.add(fn)
          return () => void planListeners.delete(fn)
        },
        onDown(fn) {
          downListeners.add(fn)
          return () => void downListeners.delete(fn)
        },
      }
    },
    retryNow() {
      if (!running || state !== 'backoff') return
      if (retry !== null) timers.clearTimeout(retry)
      void connect()
    },
  }
}
