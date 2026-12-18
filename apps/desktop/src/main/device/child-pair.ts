import { childPairAnswerSchema, childPairInputSchema } from '@grover/device-protocol'
import type { Log } from '../compose'
import { identityHeaders } from '../user-agent'
import type { Fetch, Tokens } from './tokens'

// one pairing. The person signs in to the
// desktop app once (this device, the host); to turn texts on, the app asks the API for a one-use
// code for its Messages part with the host's access token and the PKCE challenge the part made.
// The app never sees the part's verifier: only the part can redeem the code (`pair` on the control
// socket). The answer is the code alone, no link and no verifier.

export type ChildPairResult =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly why: 'unpaired' | 'refused' | 'failed' }

export interface ChildPair {
  ask(vendor: string, challenge: string): Promise<ChildPairResult>
}

export function createChildPair(d: {
  readonly tokens: Tokens
  readonly fetch: Fetch
  readonly apiBase: string
  /** the desktop's name, sent on the ask. */
  readonly userAgent: string
  readonly log: Log
}): ChildPair {
  return {
    async ask(vendor, challenge) {
      if (d.tokens.state() !== 'paired') return { ok: false, why: 'unpaired' }
      const body = childPairInputSchema.safeParse({ vendor, challenge })
      if (!body.success) return { ok: false, why: 'failed' }
      try {
        const token = await d.tokens.accessToken()
        const res = await d.fetch(`${d.apiBase}/local/devices/child-pair`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${token}`,
            ...identityHeaders(d.userAgent),
          },
          body: JSON.stringify(body.data),
        })
        if (res.status !== 200 && res.status !== 201) {
          d.log('child_pair_refused', { status: res.status })
          return { ok: false, why: res.status >= 500 ? 'failed' : 'refused' }
        }
        const answer = childPairAnswerSchema.safeParse(await res.json())
        if (!answer.success) return { ok: false, why: 'failed' }
        d.log('child_pair_code')
        return { ok: true, code: answer.data.code }
      } catch {
        d.log('child_pair_failed')
        return { ok: false, why: 'failed' }
      }
    },
  }
}
