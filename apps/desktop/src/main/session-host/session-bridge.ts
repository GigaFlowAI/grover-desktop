import { HostRefused, type Attachment, type SessionHost, type TabDown } from '@grover/agent-session'
import {
  sessionAdaptersSchema,
  sessionReplaySchema,
  sessionStartedSchema,
  type SessionAdapter,
  type SessionData,
  type SessionReplay,
  type SessionSignedOutReason,
  type SessionSize,
  type SessionStart,
  type SessionStarted,
  type SessionState,
} from '../../contracts/bridge'
import type { IpcError } from '../../contracts/ipc'
import { createPageAccount, readOnly, type PageAccountHook } from './page-account'

// the main process's side of `session@1`, with no
// Electron (`shell/bridge-handlers.ts` puts each call behind the main view's top frame and zod;
// `shell/bridge.ts` pushes `onData` to the main view). The page is the session's owner on this
// Mac, so its attachment is always the `input` role; a page holds one attachment per session (a
// second attach replaces the first, attaches to one session run one at a time), and when the page
// goes (navigation, a crash) its attachments are dropped while the sessions run on.
// A session belongs to the Grover account the page was signed in as when it started: every call
// for it from another account is `not_found`, and a change of account ends the other account's
// sessions. Only SessionHost@1 is used here.

export interface SessionBridge {
  start(o: SessionStart): Promise<SessionStarted | IpcError>
  attach(sessionId: string): Promise<{ attachmentId: string } | IpcError>
  input(sessionId: string, attachmentId: string, bytes: Uint8Array): Promise<null | IpcError>
  resize(sessionId: string, attachmentId: string, size: SessionSize): Promise<null | IpcError>
  share(sessionId: string): Promise<SessionState | IpcError>
  pause(sessionId: string): Promise<SessionState | IpcError>
  stop(sessionId: string): Promise<null | IpcError>
  nudges(sessionId: string, on: boolean): Promise<SessionState | IpcError>
  /**
   * The page's signed-in account; a change stops every session another account started. 1.8.0: a
   * null `unauthorized` (a refused session) stops none; the sessions wait for their account.
   */
  account(account: string | null, reason?: SessionSignedOutReason): Promise<null | IpcError>
  /** 1.7.0, the registered adapters as this computer sees them (local, read-only). */
  listAdapters(): Promise<SessionAdapter[] | IpcError>
  /** 1.7.0: a nudge's counts, for a session the page's account started. */
  nudge(sessionId: string, change: { messages: number; clicks: number }): Promise<null | IpcError>
  /** 1.7.0: the session's replay, for a session the page's account started. */
  replay(sessionId: string): Promise<SessionReplay | IpcError>
  /** The byte stream: every frame of this page's attachments, tagged with its session. */
  onData(fn: (data: SessionData) => void): () => void
  /** The page went: its attachments are dropped; its sessions keep running. */
  dropPage(): void
  /** the account `account` last set (unknown once the page went), read-only for others. */
  readonly pageAccount: PageAccountHook
}

/**
 * what answers `listAdapters` (the sessions module's, over the adapter registry): it reads
 * each adapter's own version print and starts nothing.
 */
export interface SessionAdapterLister {
  list(): Promise<SessionAdapter[]>
}

export interface SessionBridgeOptions {
  /** LocalHost, or null where this computer runs none: then every call answers `unsupported`. */
  readonly host: SessionHost | null
  /** The app's origin: the agent's MCP endpoint must be on it. */
  readonly origin: string
  /** The adapters as this computer sees them; none: `listAdapters` answers an empty list. */
  readonly adapters?: SessionAdapterLister | null
}

const enc = new TextEncoder()
const NOT_FOUND: IpcError = { code: 'not_found' }

/** A SessionHost@1 refusal as the bridge answers it: an unknown or ended session is `not_found`. */
function answerFor(e: unknown): IpcError {
  if (e instanceof HostRefused && (e.code === 'no-session' || e.code === 'ended')) return NOT_FOUND
  return { code: 'invalid' }
}

const START_REFUSALS = ['unknown-agent', 'not-eligible', 'busy', 'needs-key'] as const
type StartRefusal = (typeof START_REFUSALS)[number]
const isStartRefusal = (code: string): code is StartRefusal =>
  (START_REFUSALS as readonly string[]).includes(code)

const sameOrigin = (url: string, origin: string): boolean => {
  try {
    return new URL(url).origin === origin
  } catch {
    return false
  }
}

const unsupportedBridge = (): SessionBridge => {
  const unsupported = (): Promise<IpcError> => Promise.resolve({ code: 'unsupported' })
  const page = createPageAccount()
  return {
    start: unsupported,
    attach: unsupported,
    input: unsupported,
    resize: unsupported,
    share: unsupported,
    pause: unsupported,
    stop: unsupported,
    nudges: unsupported,
    account(a) {
      page.set({ known: true, account: a })
      return unsupported()
    },
    listAdapters: unsupported,
    nudge: unsupported,
    replay: unsupported,
    onData: () => () => undefined,
    dropPage: () => page.set({ known: false }),
    pageAccount: readOnly(page),
  }
}

export function createSessionBridge(o: SessionBridgeOptions): SessionBridge {
  const host = o.host
  if (!host) return unsupportedBridge()
  const listeners = new Set<(d: SessionData) => void>()
  /** This page's attachment to each session. */
  const attached = new Map<string, Attachment>()
  /** The account that started each session. */
  const owners = new Map<string, string>()
  /** Each session's attaches, one after another. */
  const chains = new Map<string, Promise<unknown>>()
  let account: string | null = null
  const page = createPageAccount()
  const emit = (d: SessionData): void => {
    for (const l of listeners) {
      try {
        l(d)
      } catch {
        // one listener's failure never stops the stream
      }
    }
  }
  const guard = async <R>(f: () => Promise<R>): Promise<R | IpcError> => {
    try {
      return await f()
    } catch (e) {
      return answerFor(e)
    }
  }
  /** The call is for a session the page's account started, else `not_found` (before the host). */
  const owned = <R>(sessionId: string, f: () => Promise<R>): Promise<R | IpcError> =>
    account !== null && owners.get(sessionId) === account ? guard(f) : Promise.resolve(NOT_FOUND)
  /** The page's own attachment: input and resize go only through it. */
  const mine = (sessionId: string, attachmentId: string): boolean =>
    attached.get(sessionId)?.id === attachmentId
  const forget = (sessionId: string): void => {
    attached.get(sessionId)?.detach()
    attached.delete(sessionId)
  }
  const stopSession = async (sessionId: string): Promise<void> => {
    owners.delete(sessionId)
    await host.stop(sessionId) // the page's attachment hears the exit frame first
    forget(sessionId)
  }

  const attachNow = async (sessionId: string): Promise<{ attachmentId: string }> => {
    forget(sessionId)
    let attachmentId = ''
    const early: TabDown[] = []
    const send = (frame: TabDown): void => {
      if (!attachmentId) return void early.push(frame)
      // A replaced or dropped attachment says nothing more.
      if (attached.get(sessionId)?.id !== attachmentId) return
      emit({ sessionId, attachmentId, frame: frame as SessionData['frame'] })
      if (frame.kind === 'text' && frame.frame.type === 'exit') attached.delete(sessionId)
    }
    const a = await host.attach(sessionId, 'input', send)
    attachmentId = a.id
    attached.set(sessionId, a)
    for (const f of early.splice(0)) send(f)
    return { attachmentId: a.id }
  }

  return {
    async start(s) {
      if (account === null || !sameOrigin(s.mcpUrl, o.origin)) return { code: 'invalid' }
      const by = account
      let started: Awaited<ReturnType<SessionHost['start']>>
      try {
        started = await host.start({
          agent: s.agent,
          chat: s.chat,
          seed: {
            chatId: s.seed.chatId,
            version: s.seed.version,
            files: s.seed.files.map((f) => ({ path: f.path, bytes: enc.encode(f.text) })),
          },
          size: s.size,
          mcpUrl: s.mcpUrl,
          // No prompt text yet: the host renders it from the chat.
          prompts: { instructions: '', firstTurn: '' },
        })
      } catch (e) {
        if (e instanceof HostRefused && isStartRefusal(e.code)) return { ok: false, why: e.code }
        return { code: 'invalid' }
      }
      const answer = sessionStartedSchema.safeParse({
        ok: true,
        sessionId: started.sessionId,
        host: started.host,
      })
      // An answer the page can't read: the session never runs unseen.
      if (!answer.success || account !== by) {
        await host.stop(started.sessionId).catch(() => undefined)
        return { code: 'invalid' }
      }
      owners.set(started.sessionId, by)
      return answer.data
    },
    attach: (sessionId) =>
      owned(sessionId, () => {
        const next = (chains.get(sessionId) ?? Promise.resolve())
          .catch(() => undefined)
          .then(() => attachNow(sessionId))
        chains.set(sessionId, next)
        return next
      }),
    input: (sessionId, attachmentId, bytes) =>
      owned(sessionId, async () => {
        if (!mine(sessionId, attachmentId)) return NOT_FOUND
        await host.write(sessionId, attachmentId, bytes)
        return null
      }),
    resize: (sessionId, attachmentId, size) =>
      owned(sessionId, async () => {
        if (!mine(sessionId, attachmentId)) return NOT_FOUND
        await host.resize(sessionId, attachmentId, size)
        return null
      }),
    share: (sessionId) => owned(sessionId, () => host.share(sessionId)),
    pause: (sessionId) => owned(sessionId, () => host.pause(sessionId)),
    stop: (sessionId) =>
      owned(sessionId, async () => {
        await stopSession(sessionId)
        return null
      }),
    nudges: (sessionId, on) => owned(sessionId, () => host.setNudges(sessionId, on)),
    async listAdapters() {
      if (!o.adapters) return []
      try {
        // An answer the page can't read is no answer: nothing is half-listed.
        const listed = sessionAdaptersSchema.safeParse(await o.adapters.list())
        return listed.success ? listed.data : { code: 'invalid' }
      } catch {
        return { code: 'invalid' }
      }
    },
    nudge: (sessionId, change) =>
      owned(sessionId, async () => {
        await host.nudge(sessionId, change)
        return null
      }),
    replay: (sessionId) =>
      owned(sessionId, async () => {
        const r = sessionReplaySchema.safeParse({
          serialized: (await host.replay(sessionId)).serialized,
        })
        return r.success ? r.data : { code: 'invalid' as const }
      }),
    async account(next, reason) {
      account = next
      page.set({ known: true, account: next })
      // a refused session is no sign-out; only a sign-out or another account ends them.
      if (next === null && reason === 'unauthorized') return null
      const others = [...owners].filter(([, by]) => by !== next).map(([id]) => id)
      await Promise.all(others.map((id) => stopSession(id).catch(() => undefined)))
      return null
    },
    onData(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
    dropPage() {
      // The next page says who is signed in before it reaches a session; the sessions run on.
      account = null
      page.set({ known: false })
      for (const id of [...attached.keys()]) forget(id)
    },
    pageAccount: readOnly(page),
  }
}
