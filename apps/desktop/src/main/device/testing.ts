import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Manifest } from '@grover/device-protocol'
import {
  fakeDeviceSocket,
  type FakeDeviceSocketOptions,
  fakeTabs,
  type FakeDeviceSocket,
  type FakePage,
  type FakeTabs,
} from '../../fakes'
import { createDevice, type Device, type DeviceEnv } from './device'
import type { Fetch, SecretStore } from './tokens'

// what the device specs share. `fakeApi` is the
// API's pairing and refresh endpoints (one-use code, rotating refresh token), served from the same
// `fakeDeviceSocket` that plays the socket; `rig` is a whole device against both.

export const CODE = 'ABCD2345'
/** the name a rig's desktop calls itself. */
export const TEST_USER_AGENT = 'Grover-Desktop/0.1.0 (linux)'
export const VERIFIER = 'v'.repeat(43)
export const PAIR_LINK = `grover://pair?code=${CODE}&verifier=${VERIFIER}&host=ignored.example`

export function memorySecrets(): SecretStore & { value: string | null; writes: number } {
  const s = {
    value: null as string | null,
    writes: 0,
    get: () => Promise.resolve(s.value),
    set: (v: string) => ((s.value = v), s.writes++, Promise.resolve()),
    clear: () => ((s.value = null), Promise.resolve()),
  }
  return s
}

export interface FakeApi {
  readonly http: (req: IncomingMessage, res: ServerResponse) => boolean
  readonly accept: (req: IncomingMessage) => boolean
  readonly redeemed: { code: string; codeVerifier: string; device: unknown }[]
  readonly refreshes: string[]
  /** each request's path and the `user-agent` it carried (none: empty). */
  readonly userAgents: { path: string; userAgent: string }[]
  /** each child-pair ask, with the bearer it carried. */
  readonly childPairs: { vendor: string; challenge: string; authorization: string }[]
  /** Refuse every refresh from now on (the device ended on the API). */
  endDevice(): void
  /** Make the access token the socket accepts stale. */
  expireAccess(): void
}

export function fakeApi(): FakeApi {
  let n = 0
  let access = ''
  let refresh = ''
  let used = false
  let ended = false
  const old = new Set<string>()
  const redeemed: FakeApi['redeemed'] = []
  const refreshes: string[] = []
  const childPairs: FakeApi['childPairs'] = []
  const userAgents: FakeApi['userAgents'] = []
  const mint = (): { accessToken: string; accessExpiresAt: string; refreshToken: string } => {
    n++
    access = `access-${n}`
    refresh = `refresh-${n}`
    return {
      accessToken: access,
      accessExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
      refreshToken: refresh,
    }
  }
  const json = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  }
  const body = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>
  }
  return {
    redeemed,
    refreshes,
    childPairs,
    userAgents,
    endDevice: () => void (ended = true),
    expireAccess: () => void (access = 'stale'),
    accept: (req) => req.headers.authorization === `Bearer ${access}`,
    http(req, res) {
      const path = new URL(req.url ?? '/', 'http://x').pathname
      if (req.method !== 'POST') return false
      userAgents.push({ path, userAgent: req.headers['user-agent'] ?? '' })
      if (path === '/api/v1/local/pair') {
        void body(req).then((b) => {
          redeemed.push({
            code: String(b['code']),
            codeVerifier: String(b['codeVerifier']),
            device: b['device'],
          })
          if (b['code'] !== CODE || b['codeVerifier'] !== VERIFIER || used) {
            return json(res, 400, { message: 'refused' })
          }
          used = true
          json(res, 200, { deviceId: 'dev-1', ...mint() })
        })
        return true
      }
      if (path === '/api/v1/local/devices/child-pair') {
        void body(req).then((b) => {
          const authorization = req.headers.authorization ?? ''
          childPairs.push({
            vendor: String(b['vendor']),
            challenge: String(b['challenge']),
            authorization,
          })
          if (authorization !== `Bearer ${access}`) return json(res, 401, { message: 'refused' })
          json(res, 201, {
            code: 'K7M2P9QX',
            expiresAt: new Date(Date.now() + 600_000).toISOString(),
          })
        })
        return true
      }
      if (path === '/api/v1/local/token') {
        void body(req).then((b) => {
          const token = String(b['refreshToken'])
          refreshes.push(token)
          if (ended || token !== refresh) {
            if (old.has(token)) ended = true // used twice ends the device
            return json(res, 400, { message: 'refused' })
          }
          old.add(token)
          json(res, 200, mint())
        })
        return true
      }
      return false
    },
  }
}

/** a Linux or Windows desktop's manifest: `browser.tabs` and nothing else. */
export function tabsManifest(over: Partial<Manifest> = {}): Manifest {
  return {
    v: 1,
    platform: 'linux',
    osVersion: '6.1.0',
    appVersion: '0.1.0',
    capabilities: { 'browser.tabs': { version: 1, on: true, paused: false, permissions: {} } },
    ...over,
  }
}

export const nodeFetch: Fetch = async (url, init) => {
  const res = await fetch(url, init)
  return { status: res.status, json: () => res.json() }
}

export const CART: FakePage = {
  title: 'Cart',
  lines: [
    '- heading "Cart"',
    '- textbox "Password" [ref=e1]',
    '- button "Add Apple" [ref=e2]',
    '- link "Checkout" [ref=e3]',
  ],
}
export const CART_URL = 'https://shop.example/cart'

export interface Rig {
  readonly socket: FakeDeviceSocket
  readonly api: FakeApi
  readonly tabs: FakeTabs
  readonly secrets: ReturnType<typeof memorySecrets>
  readonly device: Device
  /** Pairs with the code link and waits for the hello. */
  pair(): Promise<void>
  close(): Promise<void>
}

export async function rig(
  over: Partial<DeviceEnv> = {},
  sock: Pick<FakeDeviceSocketOptions, 'welcome' | 'plans'> = {},
): Promise<Rig> {
  const api = fakeApi()
  const socket = await fakeDeviceSocket({ http: api.http, accept: api.accept, ...sock })
  const tabs = fakeTabs({ [CART_URL]: CART })
  const secrets = memorySecrets()
  const device = createDevice({
    tabs,
    secrets,
    fetch: nodeFetch,
    apiBase: `${socket.httpUrl}/api/v1`,
    userAgent: TEST_USER_AGENT,
    version: '0.1.0',
    platform: 'linux',
    osVersion: '6.1.0',
    deviceName: 'test',
    manifest: () => tabsManifest(),
    log: () => undefined,
    backoff: () => 20,
    ...over,
  })
  return {
    socket,
    api,
    tabs,
    secrets,
    device,
    async pair() {
      await device.start()
      const r = await device.pair(PAIR_LINK)
      if (!r.ok) throw new Error(`pairing failed: ${r.why}`)
      await socket.waitForHello()
    },
    async close() {
      await device.stop()
      await socket.close()
    },
  }
}
