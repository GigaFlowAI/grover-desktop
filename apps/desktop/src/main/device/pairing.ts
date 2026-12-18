import type { Log } from '../compose'
import { identityHeaders } from '../user-agent'
import { redeemAnswerSchema, type Fetch, type Tokens } from './tokens'

// pairing. `grover://pair?code=…&verifier=…` (the link the
// web Connect card makes) is redeemed once with its PKCE verifier at the API's existing
// pairing endpoint for device access and a rotating refresh token. Nothing pairs without that
// link. The link's `host` is never dialed: the API is the origin this desktop was configured with.

const CODE = /^[A-Z2-9]{8}$/
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/

export interface PairLink {
  readonly code: string
  readonly verifier: string
}

/** The code and verifier of a pair link, or null for any other link (it is ignored and logged). */
export function parsePairLink(link: string): PairLink | null {
  let url: URL
  try {
    url = new URL(link)
  } catch {
    return null
  }
  if (url.protocol !== 'grover:' || url.hostname !== 'pair') return null
  const code = (url.searchParams.get('code') ?? '').toUpperCase().replace(/[\s-]/g, '')
  const verifier = url.searchParams.get('verifier') ?? ''
  return CODE.test(code) && VERIFIER.test(verifier) ? { code, verifier } : null
}

export interface DeviceInfo {
  readonly name: string
  readonly platform: 'macos' | 'windows' | 'linux'
  readonly osVersion: string
  readonly helperVersion: string
}

export type PairResult =
  | { readonly ok: true; readonly deviceId: string }
  | { readonly ok: false; readonly why: 'invalid_link' | 'already_used' | 'refused' | 'failed' }

export interface PairingDeps {
  readonly tokens: Tokens
  readonly fetch: Fetch
  readonly apiBase: string
  /** the desktop's name, sent on the pairing request. */
  readonly userAgent: string
  readonly device: DeviceInfo
  readonly log: Log
}

export interface Pairing {
  /** Redeems a `grover://pair` link. A code is sent at most once, whatever the outcome. */
  pair(link: string): Promise<PairResult>
}

export function createPairing(d: PairingDeps): Pairing {
  const sent = new Set<string>()
  return {
    async pair(link) {
      const parsed = parsePairLink(link)
      if (!parsed) {
        d.log('pair_link_invalid')
        return { ok: false, why: 'invalid_link' }
      }
      // The same link opened twice (a second launch, a double click) never
      // sends the one-use code again; the first answer stands and nothing already paired changes.
      if (sent.has(parsed.code)) {
        d.log('pair_code_reused')
        return { ok: false, why: 'already_used' }
      }
      sent.add(parsed.code)
      let res: Awaited<ReturnType<Fetch>>
      try {
        res = await d.fetch(`${d.apiBase}/local/pair`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...identityHeaders(d.userAgent) },
          body: JSON.stringify({
            code: parsed.code,
            codeVerifier: parsed.verifier,
            device: d.device,
          }),
        })
      } catch {
        d.log('pair_failed')
        return { ok: false, why: 'failed' }
      }
      if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 409) {
        d.log('pair_refused', { status: res.status })
        return { ok: false, why: 'refused' } // the old pairing, if any, is untouched
      }
      const body = redeemAnswerSchema.safeParse(res.status === 200 ? await res.json() : null)
      if (!body.success) {
        d.log('pair_failed', { status: res.status })
        return { ok: false, why: 'failed' }
      }
      try {
        await d.tokens.save(body.data)
      } catch {
        d.log('pair_not_saved') // the key store refused: never keep the token anywhere else
        return { ok: false, why: 'failed' }
      }
      d.log('paired')
      return { ok: true, deviceId: body.data.deviceId }
    },
  }
}
