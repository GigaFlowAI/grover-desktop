import { z } from 'zod'
import type { Log } from '../compose'
import { identityHeaders } from '../user-agent'

// the device's tokens. The refresh token lives only in the
// OS key store (`SecretStore`, backed by Electron's `safeStorage`), never in a plain file, a log or
// the bridge. The short access token is kept in memory. The API rotates the refresh token on every
// use and ends the device if one is used twice, so a refresh runs one at a time, and the
// new token is saved before the old one is forgotten.

/** The place the secret goes: one opaque string. `set` throws when it cannot keep it encrypted. */
export interface SecretStore {
  get(): Promise<string | null>
  set(value: string): Promise<void>
  clear(): Promise<void>
}

export interface Fetch {
  (
    url: string,
    init: { method: 'POST'; headers: Record<string, string>; body: string },
  ): Promise<{
    status: number
    json(): Promise<unknown>
  }>
}

const savedSchema = z.strictObject({ deviceId: z.string().min(1), refreshToken: z.string().min(1) })
const tokenAnswerSchema = z.object({
  accessToken: z.string().min(1),
  accessExpiresAt: z.string(),
  refreshToken: z.string().min(1),
})
export const redeemAnswerSchema = tokenAnswerSchema.extend({ deviceId: z.string().min(1) })

export type TokenState = 'unpaired' | 'paired' | 'reconnect'

/** A refresh the API refused (the device ended, or the token was used twice). Pair again. */
export class RefusedError extends Error {
  constructor() {
    super('refresh refused')
  }
}

export interface TokensDeps {
  readonly secrets: SecretStore
  readonly fetch: Fetch
  /** `https://<host>/api/v1` */
  readonly apiBase: string
  /** the desktop's name, sent on the refresh. */
  readonly userAgent: string
  readonly now?: () => number
  readonly log: Log
}

export interface Tokens {
  state(): TokenState
  deviceId(): string | null
  /** Loads what the key store holds. Call once at start. */
  load(): Promise<void>
  /** A fresh access token; refreshes when it is about to expire. Throws `RefusedError`. */
  accessToken(force?: boolean): Promise<string>
  /** Pairing finished: keep these. */
  save(t: z.infer<typeof redeemAnswerSchema>): Promise<void>
  /** Tells when a refresh was refused and the person must pair again. */
  onRefused(fn: () => void): () => void
}

const EARLY_MS = 60_000

export function createTokens(d: TokensDeps): Tokens {
  const now = d.now ?? Date.now
  let state: TokenState = 'unpaired'
  let saved: z.infer<typeof savedSchema> | null = null
  let access: { token: string; expiresAt: number } | null = null
  let inflight: Promise<string> | null = null
  const refused = new Set<() => void>()

  const remember = async (deviceId: string, refreshToken: string): Promise<void> => {
    saved = { deviceId, refreshToken }
    await d.secrets.set(JSON.stringify(saved))
  }
  const keepAccess = (a: z.infer<typeof tokenAnswerSchema>): void => {
    const at = Date.parse(a.accessExpiresAt)
    access = { token: a.accessToken, expiresAt: Number.isNaN(at) ? now() + 5 * 60_000 : at }
  }

  async function refresh(): Promise<string> {
    if (!saved) throw new RefusedError()
    const res = await d.fetch(`${d.apiBase}/local/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...identityHeaders(d.userAgent) },
      body: JSON.stringify({ deviceId: saved.deviceId, refreshToken: saved.refreshToken }),
    })
    if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) {
      saved = null
      access = null
      state = 'reconnect'
      await d.secrets.clear()
      d.log('refresh_refused', { status: res.status })
      refused.forEach((fn) => fn())
      throw new RefusedError()
    }
    if (res.status !== 200) throw new Error(`refresh failed: ${res.status}`) // transient: retried
    const body = tokenAnswerSchema.parse(await res.json())
    await remember(saved.deviceId, body.refreshToken)
    keepAccess(body)
    return body.accessToken
  }

  return {
    state: () => state,
    deviceId: () => saved?.deviceId ?? null,
    async load() {
      const raw = await d.secrets.get()
      if (!raw) return
      try {
        saved = savedSchema.parse(JSON.parse(raw))
        state = 'paired'
      } catch {
        await d.secrets.clear() // unreadable: never guess, pair again
        d.log('secret_unreadable')
      }
    },
    accessToken(force = false) {
      if (state === 'reconnect' || !saved) return Promise.reject(new RefusedError())
      if (!force && access && access.expiresAt - now() > EARLY_MS) {
        return Promise.resolve(access.token)
      }
      inflight ??= refresh().finally(() => {
        inflight = null
      })
      return inflight
    },
    async save(t) {
      await remember(t.deviceId, t.refreshToken)
      keepAccess(t)
      state = 'paired'
    },
    onRefused(fn) {
      refused.add(fn)
      return () => void refused.delete(fn)
    },
  }
}
