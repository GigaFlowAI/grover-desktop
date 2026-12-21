/* eslint max-lines: ["error", { "max": 310, "skipBlankLines": true, "skipComments": true }] -- 2026-12-16: the device channel's one wiring file; pty@1's plan channel joins it */
import { randomUUID } from 'node:crypto'
import type { DeviceStatus, TabId, TabView } from '../../contracts/bridge'
import type { Manifest } from '@grover/device-protocol'
import {
  NOTIFY,
  PROTOCOL,
  helloFrameSchema,
  manifestFrameSchema,
  frameNoticeSchema,
  quittingFrameSchema,
  framesRequestSchema,
  notificationFrame,
  toolsList,
  type DeviceNotification,
  type RpcFrame,
} from '../../contracts/device'
import type { TabsPort } from '../../contracts/tabs'
import type { PlanChannel } from '../pty/pty-plan'
import { createFrames, type Timers } from '../capture/frames'
import type { CanvasInputs } from '../canvas-apps/canvas-inputs'
import type { FolderReader } from '../folder/folder-reader'
import type { Log } from '../compose'
import { guardMessage, refusalFrame } from './capability-guard'
import { createChildPair, type ChildPairResult } from './child-pair'
import { createGate, createIdle } from './limits'
import { createManifestSender } from './manifest-sender'
import { noticeOf, tabNotification } from './notify'
import { createPairing, type PairResult } from './pairing'
import { createRpc } from './rpc'
import { createDeviceSocket, socketUrl, type SocketState } from './socket'
import { createTokens, type Fetch, type SecretStore } from './tokens'
import { createTools } from './tools'
import { createViewHost, workTabs, type ViewCookies } from './view'

// the device channel, wired. The desktop is a device
// on the cloud's local-connector socket whose tools are its tabs. This file only connects the
// parts; each rule lives in the file named for it. `DeviceEnv` is everything Electron or the
// network would give, so a spec runs the whole thing against `fakeDeviceSocket` and `fakeTabs`.

/** What the person sees: Reconnect, connected. */
export type DeviceState = 'unpaired' | 'connecting' | 'connected' | 'reconnect'

export interface DeviceEnv {
  readonly tabs: TabsPort
  readonly secrets: SecretStore
  readonly fetch: Fetch
  /** `https://<host>/api/v1`: pairing and refresh are here, the socket is at `/local/socket`. */
  readonly apiBase: string
  /** what the desktop calls itself on each request and the socket (`user-agent.ts`). */
  readonly userAgent: string
  /** The shell's version, `x.y.z`. */
  readonly version: string
  readonly platform: 'macos' | 'windows' | 'linux'
  readonly osVersion: string
  readonly deviceName: string
  /**
   * this machine's manifest, from the capability registry. Sent in `hello` and,
   * whole, in a `manifest` frame after `onManifest` fires (coalesced to one a second).
   */
  readonly manifest: () => Manifest
  readonly onManifest?: (fn: () => void) => () => void
  readonly log: Log
  readonly timers?: Timers
  readonly now?: () => number
  readonly backoff?: (attempt: number) => number
  readonly stepTimeoutMs?: number
  readonly idleMs?: number
  readonly pingMs?: number
  /** a view session's cookie store (Electron's in the app; memory in specs). */
  readonly cookies?: ViewCookies
  /** `folder.read`'s held methods; absent, they are not found. */
  readonly folder?: FolderReader
  /** `canvas.inputs`'s held method; absent, it is not found. */
  readonly inputs?: CanvasInputs
}

export interface Device {
  /** Loads the saved pairing and, when there is one, dials out. */
  start(): Promise<void>
  stop(): Promise<void>
  /**
   * the app is quitting: tells the API (`quitting`, so it fails this computer's
   * open work at once) and stops. A plain `stop`, or a dropped line, says nothing: tabs stay.
   */
  quit(): Promise<void>
  /** A `grover://pair?code=…` link from the shell. */
  pair(link: string): Promise<PairResult>
  status(): DeviceStatus
  state(): DeviceState
  onState(fn: (s: DeviceState) => void): () => void
  /** The network came back or the computer woke: reconnect now. */
  retryNow(): void
  /** a one-use code for a child device (the Messages part), for its PKCE challenge. */
  childPair(vendor: string, challenge: string): Promise<ChildPairResult>
  /** `pty@1`'s launch: a grant's `pty.plan` ask and its answer, on this socket (protocol 1.4). */
  planChannel(): PlanChannel
}

export { MANIFEST_MIN_MS } from './manifest-sender'

export { socketUrl } from './socket'

export function createDevice(env: DeviceEnv): Device {
  const { tabs, log } = env
  // every request to the API carries the desktop's name.
  const api = { fetch: env.fetch, apiBase: env.apiBase, userAgent: env.userAgent }
  const tokens = createTokens({ ...api, secrets: env.secrets, log })
  const pairing = createPairing({
    ...api,
    tokens,
    log,
    device: {
      name: env.deviceName,
      platform: env.platform,
      osVersion: env.osVersion,
      helperVersion: env.version,
    },
  })

  // the view host answers `browser.view`; its pages are no work tabs:
  // the tools, notices and idle timers below see only the work tabs (`work`).
  // A view page's events never reach `onTabEvent` (no `tab` notice); its frames stop on
  // their own once it is gone.
  const viewHost = createViewHost({ tabs, log, ...(env.cookies ? { cookies: env.cookies } : {}) })
  const work = workTabs(tabs, (tab) => viewHost.isViewTab(tab))

  const views = new Map<TabId, TabView>()
  const stepping = new Map<TabId, number>()
  const idling = new Set<TabId>()
  const listeners = new Set<(s: DeviceState) => void>()
  let current: DeviceState = 'unpaired'
  let unsubscribe: (() => void) | null = null

  const sock = createDeviceSocket({
    url: socketUrl(env.apiBase),
    userAgent: env.userAgent,
    tokens,
    log,
    ...(env.timers ? { timers: env.timers } : {}),
    ...(env.backoff ? { backoff: env.backoff } : {}),
    ...(env.pingMs ? { pingMs: env.pingMs } : {}),
    hello: () =>
      helloFrameSchema.parse({
        type: 'hello',
        protocol: PROTOCOL,
        manifest: env.manifest(),
        tools: toolsList(),
      }),
    onFrame: (frame, generation) => void onFrame(frame, generation),
    onState: (s) => {
      if (s !== 'open') frames.stopAll() // no socket, no watchers: the API asks again
      derive(s)
    },
  })

  function derive(s: SocketState = sock.state()): void {
    const next: DeviceState =
      tokens.state() === 'reconnect' || s === 'reconnect'
        ? 'reconnect'
        : tokens.state() === 'unpaired'
          ? 'unpaired'
          : s === 'open'
            ? 'connected'
            : 'connecting'
    if (next === current) return
    current = next
    listeners.forEach((l) => l(next))
  }
  tokens.onRefused(() => {
    sock.stop()
    frames.stopAll()
    derive()
  })

  const up = (n: DeviceNotification, generation?: number): boolean =>
    sock.send(notificationFrame(randomUUID(), n), generation)

  // a changed manifest goes up whole, at most once a second (the next hello carries it
  // when the socket is down).
  const manifests = createManifestSender({
    ...(env.timers ? { timers: env.timers } : {}),
    ...(env.now ? { now: env.now } : {}),
    send: () => {
      if (sock.state() === 'open')
        sock.send(manifestFrameSchema.parse({ type: 'manifest', manifest: env.manifest() }))
    },
  })
  const manifestChanged = (): void => manifests.changed()
  let stopManifest: (() => void) | null = null
  const childPairing = createChildPair({ ...api, tokens, log })

  const frames = createFrames({
    tabs,
    log,
    ...(env.timers ? { timers: env.timers } : {}),
    acting: (tab) => (stepping.get(tab) ?? 0) > 0,
    backlog: () => sock.backlog(),
    send: (f) =>
      up({
        jsonrpc: '2.0',
        method: NOTIFY.frame,
        params: frameNoticeSchema.parse(f),
      }),
  })

  const tools = createTools({ tabs: work, log, touched: (tab) => idle.touch(tab) })
  const gate = createGate({
    ...(env.stepTimeoutMs ? { timeoutMs: env.stepTimeoutMs } : {}),
    ...(env.timers ? { timers: env.timers } : {}),
  })
  const rpc = createRpc({
    tools,
    gate,
    log,
    version: env.version,
    view: viewHost,
    ...(env.folder ? { folder: env.folder } : {}),
    ...(env.inputs ? { inputs: env.inputs } : {}),
    notify: (n) => void up(n),
    stepping: (tab, on) => {
      const n = (stepping.get(tab) ?? 0) + (on ? 1 : -1)
      if (n > 0) stepping.set(tab, n)
      else stepping.delete(tab)
    },
  })

  /** a tab with no step for 30 minutes is closed and reported `failed` (`idle`). */
  const idle = createIdle({
    ...(env.timers ? { timers: env.timers } : {}),
    ...(env.idleMs ? { ms: env.idleMs } : {}),
    onIdle: async (tab) => {
      const view = views.get(tab)
      idling.add(tab)
      try {
        await tabs.close(tab)
      } finally {
        idling.delete(tab)
      }
      forget(tab)
      if (view) up(tabNotification(view, 'failed', (s) => tools.masker(tab)?.text(s) ?? s, 'idle'))
    },
  })

  /** Stops listening, sending frames and timing tabs out (the socket is the caller's). */
  function halt(): void {
    viewHost.stop()
    manifests.stop()
    stopManifest?.()
    stopManifest = null
    unsubscribe?.()
    unsubscribe = null
    frames.stopAll()
    idle.stop()
  }

  function forget(tab: TabId): void {
    views.delete(tab)
    stepping.delete(tab)
    idle.forget(tab)
    frames.stop(tab)
    tools.forget(tab)
  }

  async function onFrame(frame: RpcFrame, generation: number): Promise<void> {
    if (tokens.state() !== 'paired') return // stopped answering
    const m = frame.message
    if (m?.['method'] === NOTIFY.frames) {
      const asked = framesRequestSchema.safeParse((m as { params?: unknown }).params)
      // a view page's frames come the same way, only while the cloud's view host asks.
      if (asked.success && (views.has(asked.data.tab) || viewHost.isViewTab(asked.data.tab)))
        frames.request(asked.data)
      return
    }
    // a call whose capability is not ready in this device's own manifest runs nothing.
    const refused = guardMessage(env.manifest(), m)
    if (refused) {
      log('call_refused_by_manifest')
      sock.send(refusalFrame(frame.callId, refused), generation)
      manifestChanged()
      return
    }
    let answer: Record<string, unknown> | null
    try {
      answer = await rpc.handle(m, frame.callId)
    } catch {
      log('rpc_failed')
      return
    }
    // The answer goes back on the socket that asked; if it dropped meanwhile it is not resent.
    if (!answer) return
    const sent = sock.send({ type: 'rpc', callId: frame.callId, message: answer }, generation)
    if (!sent && sock.state() === 'open' && sock.generation() === generation) {
      // Still connected, so it was too big: say so instead of leaving the API waiting.
      sock.send(
        {
          type: 'rpc',
          callId: frame.callId,
          message: {
            jsonrpc: '2.0',
            id: answer['id'] ?? null,
            error: { code: -32000, message: 'answer too large' },
          },
        },
        generation,
      )
    }
  }

  function onTabEvent(e: Parameters<Parameters<TabsPort['events']>[0]>[0]): void {
    if (e.type === 'changed') {
      if (!views.has(e.tab.id)) idle.touch(e.tab.id)
      views.set(e.tab.id, e.tab)
    }
    if (e.type !== 'changed' && idling.has(e.id)) return // reported as idle by `onIdle`
    const n = noticeOf(e, views, (tab, s) => tools.masker(tab)?.text(s) ?? s)
    if (e.type !== 'changed') forget(e.id)
    if (n) up(n)
  }

  return {
    async start() {
      await tokens.load()
      unsubscribe ??= work.events(onTabEvent)
      stopManifest ??= env.onManifest?.(manifestChanged) ?? null
      for (const v of await work.list()) {
        views.set(v.id, v)
        idle.touch(v.id)
      }
      if (tokens.state() === 'paired') sock.start()
      derive()
    },
    stop() {
      halt()
      sock.stop()
      return Promise.resolve()
    },
    async quit() {
      halt()
      await sock.quit(quittingFrameSchema.parse({ type: 'quitting' }))
    },
    async pair(link) {
      const r = await pairing.pair(link)
      if (r.ok) {
        sock.stop() // a new pairing replaces the old one on the API
        sock.start()
      }
      derive()
      return r
    },
    status: () => {
      const id = tokens.deviceId()
      return {
        paired: tokens.state() === 'paired',
        connected: sock.state() === 'open',
        ...(id ? { deviceId: id } : {}),
      }
    },
    state: () => current,
    onState(fn) {
      listeners.add(fn)
      return () => void listeners.delete(fn)
    },
    retryNow: () => sock.retryNow(),
    childPair: (vendor, challenge) => childPairing.ask(vendor, challenge),
    planChannel: () => sock.planChannel(),
  }
}
