import type { PairResult } from '../device/pairing'

// the dev build's Developer menu pairs with a link copied
// from the Connect card, until the first-run pages pair inside the app. Pure: the
// words the dialog shows for each outcome. The link itself is never shown or logged.

/** What the dialog says after "Pair with a link from the clipboard". */
export function devPairMessage(r: PairResult | 'not_ready'): string {
  if (r === 'not_ready') return 'Grover is still starting. Try again in a moment.'
  if (r.ok) return 'This Mac is connected to Grover.'
  switch (r.why) {
    case 'invalid_link':
      return 'The clipboard has no Grover pairing link. In Grover, tap Connect, copy the link, then try again.'
    case 'already_used':
      return 'That link was already used. Tap Connect in Grover for a new one.'
    case 'refused':
      return 'Grover refused that link. Tap Connect in Grover for a new one.'
    case 'failed':
      return "Grover couldn't be reached. Check that local dev is running, then try again."
  }
}
