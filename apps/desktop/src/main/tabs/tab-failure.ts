import type { TabFailReason, TabFailure, TabFailureCode } from '../../contracts/tabs'
import { CdpDetached, CdpRefused } from './cdp'
import { StepError } from './driver'

// how the `TabManager` words a failed step and
// a tab's address. Kept apart from the manager so it stays one screen of rules.

export const failure = (code: TabFailureCode, message?: string): TabFailure =>
  message === undefined ? { ok: false, code } : { ok: false, code, message: message.slice(0, 300) }

/** origin and path, no query or fragment. */
export function originAndPath(u: string): string {
  try {
    const x = new URL(u)
    if (x.protocol !== 'http:' && x.protocol !== 'https:') return ''
    return x.origin + x.pathname
  } catch {
    return ''
  }
}

/** A step's error as the port's failure; a tab lost while the step ran answers why it was lost. */
export function toFailure(
  t: { readonly failedWith: TabFailReason | null },
  e: unknown,
): TabFailure {
  if (t.failedWith) return failure(codeOf(t.failedWith)) // the tab was lost while the step ran
  if (e === undefined) return failure('not_found')
  if (e instanceof StepError) return failure(e.code, e.message)
  if (e instanceof CdpDetached) return failure('debugger_detached')
  if (e instanceof CdpRefused) return failure('invalid', e.message)
  return failure('invalid', e instanceof Error ? e.message : 'the step failed')
}

/** A tab lost for `idle` answers like any unknown tab (the contract: `not_found`). */
export const codeOf = (r: TabFailReason): TabFailureCode => (r === 'idle' ? 'not_found' : r)
