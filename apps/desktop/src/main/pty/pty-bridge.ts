import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { PtyPlan } from '@grover/device-protocol'
import { PTY_TAIL_MAX, PTY_UNACKED_MAX, type PtySize, type PtySpawned } from '../../contracts/pty'
import type { IpcError } from '../../contracts/ipc'
import type { PtyAllowList } from './pty-allow-list'
import type { PtyBridge, PtyLive as Live } from './pty-api'
import { ptyEnv, type BaseEnv } from './pty-env'
import { ptyEvents, safeLog, type PtyLog } from './pty-events'
import { appendChat, GROVER_CANVAS_DIR, type PtyFolder, type PtyFolders } from './pty-folders'
import type { PtyOpen } from './pty-host-protocol'
import type { PtyLeftoverClear } from './pty-leftovers'
import { placePlan, type Redeemed } from './pty-plan'
import { joinTail, keepTail } from './pty-tail'
import { ptyTidy } from './pty-tidy'
import type { PtyHandle } from './pty-process'

// The main process's side of `pty@1`, with no Electron (`shell/bridge-handlers.ts` puts each call
// behind the main view's top frame and zod; `shell/bridge.ts` pushes the events to the main view).
//
//   spawn(grant) ─▶ busy? ─▶ redeem (device socket) ─▶ allow-list ─▶ folder + files ─▶ process
//   attach ─▶ the last 1 MB, then live data, counted until acked; past 1 MB unacked: pause
//   account change or sign-out ─▶ kill the previous account's PTYs · page gone ─▶ detach, run on
//
// A PTY belongs to the account the page was signed in as when it spawned it: every call for it
// from another account is `not_found`. One controller at a time: the page's latest attach.

/** The most PTYs live at once, spawns in flight included. */
export const PTY_MAX_LIVE = 4
/** How long the app's quit waits for every PTY to go. */
export const PTY_KILL_ALL_MS = 1_500

export type { PtyBridge, SignedOutReason } from './pty-api'

export interface PtyBridgeOptions {
  readonly allowList: PtyAllowList
  readonly redeem: (grant: string) => Promise<Redeemed>
  readonly folders: PtyFolders
  /** Starts the PTY's process; rejects when it never opens. */
  readonly start: (open: PtyOpen) => Promise<PtyHandle>
  /** Clears what each agent leaves outside its folder, before the folder is removed. */
  readonly leftovers?: PtyLeftoverClear
  readonly env?: BaseEnv
  readonly maxLive?: number
  readonly tailMax?: number
  readonly unackedMax?: number
  readonly uuid?: () => string
  readonly log?: PtyLog
}

const NOT_FOUND: IpcError = { code: 'not_found' }

const sleep = (ms: number): Promise<void> =>
  new Promise((r) => {
    const t = setTimeout(r, ms)
    t.unref?.()
  })

export function createPtyBridge(o: PtyBridgeOptions): PtyBridge {
  const maxLive = o.maxLive ?? PTY_MAX_LIVE
  const tailMax = o.tailMax ?? PTY_TAIL_MAX
  const unackedMax = o.unackedMax ?? PTY_UNACKED_MAX
  const uuid = o.uuid ?? randomUUID
  const env = o.env ?? process.env
  const live = new Map<string, Live>()
  let starting = 0
  /** The spawns in flight, for the quit to wait on. */
  const inFlight = new Set<Promise<unknown>>()
  /** A quit is killing every PTY: no spawn starts meanwhile. */
  let closing = false
  /** Counts the quits: a start that resolves after one began is killed, never left running. */
  let quits = 0
  let account: string | null = null
  const events = ptyEvents()
  const log = safeLog(o.log)
  /** Kept session folders a spawn is starting in (not live yet). */
  const startingIn = new Map<string, number>()
  /** The PTYs a quit is killing: none of them keeps a folder in use. */
  const quitting = new Set<string>()
  const keeps = (p: Live, cwd: string): boolean =>
    !p.ended && !quitting.has(p.id) && p.folder.kept === true && p.folder.workspace === cwd
  /** a kept folder another PTY works in, or one is starting in: its agent's state stays. */
  const inUse = (cwd: string, except: string): boolean =>
    (startingIn.get(cwd) ?? 0) > 0 ||
    [...live.values()].some((p) => p.id !== except && keeps(p, cwd))
  const tidy = ptyTidy({ folders: o.folders, leftovers: o.leftovers, log, inUse })
  /** The bound account's PTY, else null (another account's and an unknown one look the same). */
  const mine = (ptyId: string): Live | null => {
    const p = live.get(ptyId)
    return p && !p.ended && account !== null && p.owner === account ? p : null
  }
  const resume = (p: Live): void => {
    if (!p.paused) return
    p.paused = false
    p.handle.resume()
  }
  const detach = (p: Live): void => {
    p.attached = false
    p.unacked = 0
    resume(p) // with no controller the tail alone keeps the output, bounded
  }
  /** The PTY ended (its exit, a kill or its process going): forget it, then tidy it up. */
  const ended = (p: Live, code: number | null): void => {
    if (p.ended) return
    p.ended = true
    live.delete(p.id)
    if (account !== null && p.owner === account) events.exit.emit({ ptyId: p.id, code })
    void tidy.later(p.id, p.open, p.handle.pid)
    log('pty_ended', { pty: p.id })
  }
  const killOne = (p: Live): void => {
    p.handle.kill()
  }

  const startNow = async (
    plan: PtyPlan,
    file: string,
    size: PtySize,
    by: string,
    quit: number,
  ): Promise<PtySpawned | IpcError> => {
    const id = uuid()
    let folder: PtyFolder | null = null
    let handle: PtyHandle | null = null
    let open: PtyOpen | null = null
    try {
      folder = await o.folders.create(id, plan.session)
      if (folder.kept) startingIn.set(folder.workspace, (startingIn.get(folder.workspace) ?? 0) + 1)
      const f = folder
      const placed = placePlan(plan, f, (root, path) => o.folders.inside(f, root, path))
      if (!placed) throw new Error('a signal file leaves its folder')
      await o.folders.write(f, placed.files)
      await o.folders.folderFor(placed.signals.map((x) => x.file))
      const path = await o.allowList.path().catch(() => null)
      open = {
        file,
        args: placed.args,
        env: ptyEnv(env, { inherit: placed.inherit, env: placed.env }, path),
        cwd: f.workspace,
        size,
        signals: placed.signals,
      }
      handle = await o.start(open)
    } catch {
      handle = null
    }
    // No await from here to `live.set`: the folder is counted as in use throughout.
    if (folder?.kept) {
      const n = (startingIn.get(folder.workspace) ?? 1) - 1
      if (n > 0) startingIn.set(folder.workspace, n)
      else startingIn.delete(folder.workspace)
    }
    if (!folder || !handle || !open) {
      if (folder) await o.folders.remove(id).catch(() => undefined)
      log('pty_start_failed')
      return { ok: false, refused: 'grant' }
    }
    const h = handle
    if (closing || quit !== quits) {
      // The app began quitting while this one started.
      h.kill(true)
      tidy.now(id, open)
      return { ok: false, refused: 'busy' }
    }
    const p: Live = {
      id,
      owner: by,
      session: plan.session,
      open,
      folder,
      handle,
      size,
      tail: [],
      tailBytes: 0,
      attached: false,
      unacked: 0,
      paused: false,
      ended: false,
    }
    live.set(id, p)
    h.onData((bytes) => {
      if (p.ended) return
      const kept = keepTail(p.tail, p.tailBytes, bytes, tailMax)
      p.tail = kept.chunks
      p.tailBytes = kept.total
      // Only the bound account's page hears it, and only while attached.
      if (!p.attached || account === null || p.owner !== account) return
      p.unacked += bytes.byteLength
      events.data.emit({ ptyId: id, bytes })
      if (p.unacked >= unackedMax && !p.paused) {
        p.paused = true
        h.pause()
      }
    })
    h.onSignal((name) => {
      if (!p.ended && account !== null && p.owner === account)
        events.signal.emit({ ptyId: id, name })
    })
    void h.exited.then((code) => ended(p, code))
    // The page's account changed while this one started: it never runs unseen.
    if (account !== by) {
      killOne(p)
      return { code: 'invalid' }
    }
    log('pty_started', { pty: id })
    return { ok: true, ptyId: id, session: plan.session }
  }

  /** A sync answer as the promise the bridge's interface wants; a throw becomes a rejection. */
  const now = <T>(fn: () => T): Promise<T> => new Promise((res) => res(fn()))

  return {
    async probe(binary) {
      if (!o.allowList.allows(binary)) return { found: false }
      return o.allowList.probe(binary).catch(() => ({ found: false }))
    },

    async spawn(grant, size) {
      if (account === null) return { code: 'invalid' }
      const by = account
      // Busy is told before the grant is spent, so the page can free a PTY and use it again.
      if (closing || live.size + starting >= maxLive) return { ok: false, refused: 'busy' }
      const quit = quits
      starting++
      let done: () => void = () => undefined
      const tracked = new Promise<void>((r) => (done = r))
      inFlight.add(tracked)
      try {
        const redeemed = await o.redeem(grant).catch((): Redeemed => ({ ok: false }))
        if (!redeemed.ok) return { ok: false, refused: 'grant' }
        const file = await o.allowList.resolve(redeemed.plan.binary).catch(() => null)
        if (!file) {
          log('pty_not_allowed')
          return { ok: false, refused: 'not-allowed' }
        }
        if (account !== by) return { code: 'invalid' }
        return await startNow(redeemed.plan, file, size, by, quit)
      } finally {
        starting--
        inFlight.delete(tracked)
        done()
      }
    },

    attach: (ptyId) =>
      now(() => {
        const p = mine(ptyId)
        if (!p) return NOT_FOUND
        // One controller: a new attach replaces the old, whose count no longer holds the PTY.
        detach(p)
        p.attached = true
        return { tail: joinTail(p.tail, p.tailBytes) }
      }),

    write: (ptyId, bytes) =>
      now(() => {
        const p = mine(ptyId)
        if (!p) return NOT_FOUND
        p.handle.write(bytes)
        return null
      }),

    resize: (ptyId, size) =>
      now(() => {
        const p = mine(ptyId)
        if (!p) return NOT_FOUND
        p.size = size
        p.handle.resize(size)
        return null
      }),

    // chat lines into the session's feed file (pty-chat.ts).
    chat: (ptyId, text) => appendChat(o.folders, mine(ptyId)?.folder, text),

    kill: (ptyId) =>
      now(() => {
        const p = mine(ptyId)
        if (!p) return NOT_FOUND
        killOne(p)
        return null
      }),

    list: () =>
      now(() => {
        if (account === null) return []
        return [...live.values()]
          .filter((p) => !p.ended && p.owner === account)
          .map((p) => ({ ptyId: p.id, session: p.session, size: p.size }))
      }),

    canvasOf(session) {
      if (account === null) return null
      let found: string | null = null
      for (const p of live.values())
        if (!p.ended && p.owner === account && p.session === session && p.folder.kept)
          found = join(p.folder.workspace, GROVER_CANVAS_DIR)
      return found
    },

    ack: (ptyId, bytes) =>
      now(() => {
        const p = mine(ptyId)
        if (!p) return NOT_FOUND
        if (!p.attached) return null
        p.unacked = Math.max(0, p.unacked - bytes)
        if (p.unacked < unackedMax) resume(p)
        return null
      }),

    account: (next, reason) =>
      now(() => {
        account = next
        // Nothing of another account's PTY reaches this page, its live bytes included.
        for (const p of live.values()) if (p.owner !== next) detach(p)
        // A refused call that sent the page to sign in is no sign-out: the PTYs wait for it.
        if (next === null && reason === 'unauthorized') return null
        for (const p of [...live.values()]) if (p.owner !== next) killOne(p)
        return null
      }),

    onData: (fn) => events.data.on(fn),
    onExit: (fn) => events.exit.on(fn),
    onSignal: (fn) => events.signal.on(fn),

    dropPage() {
      // The next page says who is signed in before it reaches a PTY; the PTYs run on.
      account = null
      for (const p of live.values()) detach(p)
    },

    async killAll(deadlineMs = PTY_KILL_ALL_MS) {
      closing = true
      quits++
      const deadline = sleep(deadlineMs)
      const all = new Set<Live>()
      const killNow = (): void => {
        const fresh = [...live.values()].filter((p) => !all.has(p))
        for (const p of fresh) {
          all.add(p)
          quitting.add(p.id)
          p.handle.kill(true)
        }
        for (const p of fresh) tidy.now(p.id, p.open)
      }
      // The running ones at once, before anything is awaited; a spawn in flight finishes first
      // (one that opens now is killed as it does), within the same wait.
      killNow()
      await Promise.race([Promise.all([...inFlight]), deadline])
      killNow()
      await Promise.race([Promise.all([...all].map((p) => p.handle.exited)), deadline])
      for (const p of all) ended(p, null)
      for (const p of all) quitting.delete(p.id)
      // A quit that was cancelled leaves the app running: spawns work again.
      closing = false
    },

    liveIds: () => [...live.keys()],
  }
}
