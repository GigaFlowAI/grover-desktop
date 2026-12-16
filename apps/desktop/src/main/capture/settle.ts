import type { Proof, ToolLink } from '../../contracts/device'
import { DEVICE_LIMITS, proofSchema } from '../../contracts/device'
import type { Log } from '../compose'
import type { TabId } from '../../contracts/bridge'
import {
  isAct,
  type CaptureResult,
  type TabAction,
  type TabFailure,
  type TabsPort,
} from '../../contracts/tabs'
import { lineDiff } from './diff'
import { linksFor } from './links'
import type { Masker } from './mask'

// what a step settles with. An act (`click`,
// `type`, `select`, `press`) is captured before and after the input and answers with one proof;
// a read answers with none. A proof that could not be made is logged `proof_missing` and
// the act still answers: the person's input was sent, and the answer says what happened.

/** the proof's JPEG: quality 70, at most 1600 px wide, at most 300 KB. */
export const PROOF_SHOT = {
  quality: 70,
  maxWidth: 1600,
  maxBytes: DEVICE_LIMITS.proofJpegMaxBytes,
} as const

export interface Settled {
  readonly ok: true
  readonly url: string
  readonly title: string
  /** Masked. */
  readonly data?: string
  readonly links: ToolLink[]
  readonly proof?: Proof
}
export type SettleResult = Settled | TabFailure

export interface SettleDeps {
  readonly tabs: TabsPort
  readonly masker: Masker
  readonly log: Log
}

const SENT_NOTHING = new Set<TabFailure['code']>(['stale_ref', 'not_found', 'invalid'])
const refOf = (a: TabAction): string | undefined => ('ref' in a ? a.ref : undefined)

const usable = (c: CaptureResult): c is Extract<CaptureResult, { ok: true }> =>
  c.ok && c.bytes <= PROOF_SHOT.maxBytes

/** Runs one action on a tab. Acts settle with a proof, reads with none. */
export async function settle(d: SettleDeps, tab: TabId, action: TabAction): Promise<SettleResult> {
  if (!isAct(action)) {
    const r = await d.tabs.act(tab, action)
    if (!r.ok) return r
    return {
      ok: true,
      url: r.url,
      title: d.masker.text(r.title),
      ...(r.data === undefined ? {} : { data: d.masker.text(r.data) }),
      links: [],
    }
  }

  const ref = refOf(action)
  const shot = { ...PROOF_SHOT, ...(ref ? { ref } : {}) }
  const before = await d.tabs.capture(tab, shot)
  // The input is never sent for a ref that is stale or a tab that is gone.
  if (!before.ok && SENT_NOTHING.has(before.code)) return before
  const landmarkBefore = before.ok ? before.landmark : undefined
  if (landmarkBefore) d.masker.mask(landmarkBefore) // learns which refs are secret fields
  if ((action.type === 'type' || action.type === 'select') && d.masker.isSecretRef(ref)) {
    d.masker.remember(action.type === 'type' ? action.text : action.value)
  }

  const done = await d.tabs.act(tab, action)
  if (!done.ok) return done

  let after = await d.tabs.capture(tab, shot)
  if (!after.ok && ref) after = await d.tabs.capture(tab, PROOF_SHOT) // a page change dropped the ref

  const mask = d.masker
  const data = done.data === undefined ? undefined : mask.text(done.data)
  const base = {
    ok: true as const,
    url: done.url,
    title: mask.text(done.title),
    links: [] as ToolLink[],
  }
  const out = data === undefined ? base : { ...base, data }

  if (!before.ok || !after.ok || !usable(before) || !usable(after)) {
    d.log('proof_missing', { tab, tool: action.type })
    return { ...out, links: linksFor(before.ok ? before : undefined, after.ok ? after : undefined) }
  }
  const side = (c: typeof before): string[] => [
    `url: ${mask.text(c.url)}`,
    `title: ${mask.text(c.title)}`,
    ...mask.mask(c.landmark ?? []),
  ]
  const proof = proofSchema.safeParse({
    before: { url: before.url, title: mask.text(before.title), jpeg: before.jpeg },
    after: { url: after.url, title: mask.text(after.title), jpeg: after.jpeg },
    diff: lineDiff(side(before), side(after)),
  })
  if (!proof.success) {
    d.log('proof_missing', { tab, tool: action.type })
    return { ...out, links: linksFor(before, after) }
  }
  return { ...out, links: linksFor(before, after), proof: proof.data }
}
