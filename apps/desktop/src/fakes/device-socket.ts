import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import {
  LOCAL_FRAME_MAX,
  LOCAL_SOCKET_PATH,
  deviceFrameSchema,
  deviceNotificationSchema,
  type DeviceNotification,
  type HelloFrame,
  type ManifestFrame,
  type RpcFrame,
} from '../contracts/device'
import type { PtyPlanAskFrame } from '@grover/device-protocol'

// Grover's side of the device socket, for
// the device channel's specs and the e2e fixture. A real WebSocket server on 127.0.0.1 that the desktop dials
// out to (it never listens). It parses every frame the desktop sends with the contract's schemas
// and keeps what it heard; `call` plays the API's relay (`local_call`): one JSON-RPC request down
// in an `rpc` frame, the answer (or failure) back on the same `callId`.

/** A received WebSocket message as text. */
export function rawText(data: RawData): string {
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8')
  return Buffer.isBuffer(data) ? data.toString('utf8') : Buffer.from(data).toString('utf8')
}

export const SOCKET_PATH = `/api/v1${LOCAL_SOCKET_PATH}`

export interface FakeDeviceSocketOptions {
  /** Refuse an upgrade (401) when this says no, e.g. a missing bearer token. Default: accept. */
  accept?: (req: IncomingMessage) => boolean
  /** Plain HTTP routes (a pairing endpoint, say); return true when handled. Default: 404. */
  http?: (req: IncomingMessage, res: ServerResponse) => boolean
  /** The features a `welcome` names after each hello; absent, no `welcome` is sent (as before 1.4). */
  welcome?: readonly string[]
  /** Answers a `pty.plan` ask (the frame to send back), or null to stay silent. */
  plans?: (ask: PtyPlanAskFrame) => object | null
}

export type CallOutcome =
  | { readonly kind: 'answer'; readonly message: Record<string, unknown> }
  | { readonly kind: 'failure'; readonly failure: NonNullable<RpcFrame['failure']> }

export interface FakeDeviceSocket {
  /** `ws://127.0.0.1:<port>/api/v1/local/socket` */
  readonly url: string
  /** `http://127.0.0.1:<port>` */
  readonly httpUrl: string
  /** Upgrade requests that were accepted, newest last (headers for token checks). */
  readonly upgrades: readonly IncomingMessage[]
  /** Every `hello` the desktop sent (protocol, manifest, tools). */
  readonly hellos: readonly HelloFrame[]
  /** Every `manifest` frame the desktop sent after its hello. */
  readonly manifests: readonly ManifestFrame['manifest'][]
  /** Every `tab`, `step` and `frame` notification, in order. */
  readonly notifications: readonly DeviceNotification[]
  /** Frames the contract refused (a bug in the desktop), as sent. */
  readonly rejected: readonly unknown[]
  /** How many `quitting` frames the desktop sent. */
  quits(): number
  /** Every `pty.plan` ask the desktop sent. */
  readonly asks: readonly PtyPlanAskFrame[]
  /** Sends any frame down as it is (a late or stray answer, say). */
  sendRaw(frame: object): void
  connected(): boolean
  waitForHello(timeoutMs?: number): Promise<void>
  waitForNotification(
    method: DeviceNotification['method'],
    timeoutMs?: number,
  ): Promise<DeviceNotification>
  /** An rpc request down; resolves with the answer or failure, rejects on timeout or a drop. */
  call(method: string, params?: Record<string, unknown>, timeoutMs?: number): Promise<CallOutcome>
  /** `grover/frames { tab, fps }` down (a notification; there is no answer). */
  setFrames(tab: string, fps: number): void
  /** A notification down (no `id`), e.g. `notifications/initialized`. */
  notify(method: string, params?: Record<string, unknown>): void
  /** A drop: the connection ends without a close frame. */
  drop(): void
  close(): Promise<void>
}

export async function fakeDeviceSocket(o: FakeDeviceSocketOptions = {}): Promise<FakeDeviceSocket> {
  const upgrades: IncomingMessage[] = []
  const hellos: HelloFrame[] = []
  const manifests: ManifestFrame['manifest'][] = []
  const notifications: DeviceNotification[] = []
  const rejected: unknown[] = []
  const asks: PtyPlanAskFrame[] = []
  let quits = 0
  const waiters = new Set<() => void>()
  const pending = new Map<
    string,
    { resolve: (o: CallOutcome) => void; reject: (e: Error) => void }
  >()
  let socket: WebSocket | null = null
  let id = 0

  const http: Server = createServer((req, res) => {
    if (o.http?.(req, res)) return
    res.writeHead(404).end()
  })
  const wss = new WebSocketServer({ noServer: true, maxPayload: LOCAL_FRAME_MAX })
  http.on('upgrade', (req, sock, head) => {
    const path = new URL(req.url ?? '/', 'http://x').pathname
    if (path !== SOCKET_PATH || (o.accept && !o.accept(req))) {
      sock.write(`HTTP/1.1 ${path === SOCKET_PATH ? 401 : 404} Refused\r\n\r\n`)
      sock.destroy()
      return
    }
    upgrades.push(req)
    wss.handleUpgrade(req, sock, head, (ws) => attach(ws))
  })

  const poke = (): void => waiters.forEach((w) => w())
  const until = <T>(find: () => T | undefined, what: string, ms: number): Promise<T> =>
    new Promise((resolve, reject) => {
      const check = (): boolean => {
        const v = find()
        if (v === undefined) return false
        waiters.delete(check)
        clearTimeout(timer)
        resolve(v)
        return true
      }
      const timer = setTimeout(() => {
        waiters.delete(check)
        reject(new Error(`fakeDeviceSocket: timed out waiting for ${what}`))
      }, ms)
      if (!check()) waiters.add(check)
    })

  function attach(ws: WebSocket): void {
    socket?.terminate() // one device socket at a time, as the API keeps
    socket = ws
    ws.on('error', () => undefined) // an oversize frame errors the socket; 'close' follows
    ws.on('message', (data) => {
      let raw: unknown
      try {
        raw = JSON.parse(rawText(data))
      } catch {
        rejected.push(rawText(data))
        return
      }
      // Strict, as a sender must be: the protocol's own device frames.
      const frame = deviceFrameSchema.safeParse(raw)
      if (!frame.success) rejected.push(raw)
      else if (frame.data.type === 'hello') {
        hellos.push(frame.data)
        if (o.welcome)
          ws.send(
            JSON.stringify({
              type: 'welcome',
              protocol: frame.data.protocol,
              features: o.welcome,
              capabilities: {},
            }),
          )
      } else if (frame.data.type === 'pty.plan') {
        asks.push(frame.data)
        const answer = o.plans?.(frame.data)
        if (answer) ws.send(JSON.stringify(answer))
      } else if (frame.data.type === 'manifest') manifests.push(frame.data.manifest)
      else if (frame.data.type === 'quitting') quits++
      else if (frame.data.type === 'rpc') onRpc(frame.data, raw)
      else rejected.push(raw) // the desktop sends no `changed` (the Messages part does)
      poke()
    })
    ws.on('close', () => {
      if (socket === ws) socket = null
      for (const p of pending.values()) p.reject(new Error('fakeDeviceSocket: the socket dropped'))
      pending.clear()
      poke()
    })
    poke()
  }

  function onRpc(frame: RpcFrame, raw: unknown): void {
    const waiting = pending.get(frame.callId)
    if (waiting && frame.failure) {
      pending.delete(frame.callId)
      waiting.resolve({ kind: 'failure', failure: frame.failure })
    } else if (
      waiting &&
      frame.message &&
      'id' in frame.message &&
      ('result' in frame.message || 'error' in frame.message)
    ) {
      pending.delete(frame.callId)
      waiting.resolve({ kind: 'answer', message: frame.message })
    } else {
      const n = deviceNotificationSchema.safeParse(frame.message)
      if (n.success) notifications.push(n.data)
      else rejected.push(raw)
    }
  }

  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const port = (http.address() as AddressInfo).port

  const send = (frame: RpcFrame): void => {
    if (!socket) throw new Error('fakeDeviceSocket: no device is connected')
    socket.send(JSON.stringify(frame))
  }

  return {
    url: `ws://127.0.0.1:${port}${SOCKET_PATH}`,
    httpUrl: `http://127.0.0.1:${port}`,
    upgrades,
    hellos,
    manifests,
    notifications,
    rejected,
    quits: () => quits,
    asks,
    sendRaw(frame) {
      socket?.send(JSON.stringify(frame))
    },
    connected: () => socket !== null,
    waitForHello: (ms = 5000) =>
      until(() => (hellos.length > 0 ? true : undefined), 'a hello', ms).then(() => undefined),
    waitForNotification: (method, ms = 5000) =>
      until(() => notifications.find((n) => n.method === method), `a ${method}`, ms),
    call(method, params, timeoutMs = 5000) {
      if (!socket) return Promise.reject(new Error('fakeDeviceSocket: no device is connected'))
      const callId = randomUUID()
      const result = new Promise<CallOutcome>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(callId)
          reject(new Error(`fakeDeviceSocket: no answer to ${method}`))
        }, timeoutMs)
        pending.set(callId, {
          resolve: (v) => (clearTimeout(timer), resolve(v)),
          reject: (e) => (clearTimeout(timer), reject(e)),
        })
      })
      send({
        type: 'rpc',
        callId,
        message: { jsonrpc: '2.0', id: ++id, method, ...(params ? { params } : {}) },
      })
      return result
    },
    notify(method, params) {
      send({
        type: 'rpc',
        callId: randomUUID(),
        message: { jsonrpc: '2.0', method, ...(params ? { params } : {}) },
      })
    },
    setFrames(tab, fps) {
      send({
        type: 'rpc',
        callId: randomUUID(),
        message: { jsonrpc: '2.0', method: 'grover/frames', params: { tab, fps } },
      })
    },
    drop: () => socket?.terminate(),
    async close() {
      socket?.terminate()
      wss.close()
      http.closeAllConnections()
      await new Promise<void>((resolve) => http.close(() => resolve()))
    },
  }
}
