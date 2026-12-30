import { z } from 'zod'

// how a channel is named, who may call it, and
// how its arguments and answer are parsed. Imports only zod. Electron is not named here: the main
// process passes `handle`'s result to `ipcMain.handle` and the preload passes `ipcRenderer.invoke`
// to `callChannel`, so every rule below runs in a plain Node spec.

/** `grover:<area>.<method>@<major>`; a channel's schema never changes inside a major. */
export type ChannelName = `grover:${string}.${string}@${number}`
const CHANNEL = /^grover:([a-z][a-z0-9]*)\.([a-z][A-Za-z0-9]*)@([1-9][0-9]*)$/

export function channelName(area: string, method: string, major: number): ChannelName {
  const name = `grover:${area}.${method}@${major}`
  if (!CHANNEL.test(name)) throw new Error(`not a channel name: ${name}`)
  return name as ChannelName
}

export function parseChannelName(
  name: string,
): { area: string; method: string; major: number } | null {
  const m = CHANNEL.exec(name)
  return m ? { area: m[1] ?? '', method: m[2] ?? '', major: Number(m[3]) } : null
}

/**
 * what a channel answers instead of its value when it cannot. Never a throw across the
 * boundary. `origin`: the caller may not use the channel; `unsupported`: the capability is not in
 * this shell; `invalid`: arguments, answer or handler failed; `not_found`: the tab is unknown;
 * `busy` (1.6.0, `browser@1`): the area is at its cap and nothing can make room.
 * No channel's answer may be an object with a `code` key, so a caller can tell the two apart.
 */
export const ipcErrorSchema = z.strictObject({
  code: z.enum(['origin', 'unsupported', 'invalid', 'not_found', 'busy']),
})
export type IpcError = z.infer<typeof ipcErrorSchema>
export type IpcAnswer<R> = R | IpcError

/** Bytes are never one: the check would read each of them as a field (2 s for a 4 MB piece). */
export function isIpcError(v: unknown): v is IpcError {
  return !(v instanceof Uint8Array) && ipcErrorSchema.safeParse(v).success
}

/** the arguments (one value) and the answer of a channel, each parsed on both sides. */
export interface ChannelSchema<A, R> {
  readonly args: z.ZodType<A>
  readonly answer: z.ZodType<R>
}

/** What the main process knows about the frame that sent a message. */
export interface IpcSender {
  /** `event.senderFrame.url` */
  readonly url: string
  /** `event.senderFrame === event.sender.mainFrame` */
  readonly isMainFrame: boolean
}

/** whether a sender may call a channel. */
export type Allow = (sender: IpcSender) => boolean

/** The app's main frame, at exactly the app's origin: no iframe, no tab view, no other page. */
export const allowMainFrameOf =
  (origin: string): Allow =>
  (s) => {
    if (!s.isMainFrame) return false
    try {
      return new URL(s.url).origin === origin
    } catch {
      return false
    }
  }

export const allowNobody: Allow = () => false

export type IpcHandler = (sender: IpcSender, raw: unknown) => Promise<IpcAnswer<unknown>>

export interface IpcLog {
  (event: 'origin' | 'invalid', channel: ChannelName): void
}

/**
 * the one way a main-process handler is made. Order: the sender is checked first (a
 * refused sender never reaches the parse or `fn`, and is logged), then the
 * arguments are parsed, then `fn` runs, then its answer is parsed. `fn` may return an `IpcError`
 * itself (`not_found`); a throw becomes `{ code: 'invalid' }`.
 */
export function handle<A, R>(
  channel: ChannelName,
  allow: Allow,
  schema: ChannelSchema<A, R>,
  fn: (args: A, sender: IpcSender) => R | IpcError | Promise<R | IpcError>,
  log?: IpcLog,
): IpcHandler {
  const note = (event: 'origin' | 'invalid'): void => {
    try {
      log?.(event, channel)
    } catch {
      // a failing logger never changes the answer
    }
  }
  return async (sender, raw) => {
    let allowed = false
    try {
      allowed = allow(sender)
    } catch {
      allowed = false
    }
    if (!allowed) {
      note('origin')
      return { code: 'origin' }
    }
    const args = schema.args.safeParse(raw)
    if (!args.success) {
      note('invalid')
      return { code: 'invalid' }
    }
    let out: R | IpcError
    try {
      out = await fn(args.data, sender)
    } catch {
      note('invalid')
      return { code: 'invalid' }
    }
    if (isIpcError(out)) return out
    const answer = schema.answer.safeParse(out)
    if (!answer.success) {
      note('invalid')
      return { code: 'invalid' }
    }
    return answer.data
  }
}

/**
 * The renderer side (the preload): arguments are parsed before they leave, the answer after it
 * returns. A transport that rejects is `{ code: 'invalid' }` too.
 */
export async function callChannel<A, R>(
  invoke: (channel: ChannelName, raw: unknown) => Promise<unknown>,
  channel: ChannelName,
  schema: ChannelSchema<A, R>,
  args: A,
): Promise<IpcAnswer<R>> {
  const sent = schema.args.safeParse(args)
  if (!sent.success) return { code: 'invalid' }
  let raw: unknown
  try {
    raw = await invoke(channel, sent.data)
  } catch {
    return { code: 'invalid' }
  }
  if (isIpcError(raw)) return raw
  const answer = schema.answer.safeParse(raw)
  return answer.success ? answer.data : { code: 'invalid' }
}

/** An event the main process pushes (`webContents.send`): parsed in the preload before the page. */
export function parseEvent<P>(payload: z.ZodType<P>, raw: unknown): P | null {
  const p = payload.safeParse(raw)
  return p.success ? p.data : null
}
