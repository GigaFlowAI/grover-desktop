import { DEVICE_LIMITS } from '../../contracts/device'

// the proof's diff is a line diff of the two accessibility
// snapshots, at most 200 lines, each at most 500 characters. `- ` lines left the page, `+ ` lines
// are new. Unchanged lines are not listed.

const LINE_MAX = 500
/** Past this many cells the exact diff is too costly; fall back to a set difference. */
const CELLS_MAX = 4_000_000

const clip = (s: string): string => (s.length > LINE_MAX ? s.slice(0, LINE_MAX - 1) + '…' : s)

function setDiff(a: readonly string[], b: readonly string[]): string[] {
  const inA = new Set(a)
  const inB = new Set(b)
  return [
    ...a.filter((l) => !inB.has(l)).map((l) => `- ${l}`),
    ...b.filter((l) => !inA.has(l)).map((l) => `+ ${l}`),
  ]
}

/** The lines that differ, in page order, capped with a closing `… n more` line. */
export function lineDiff(
  before: readonly string[],
  after: readonly string[],
  max: number = DEVICE_LIMITS.proofDiffMaxLines,
): string[] {
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let endA = before.length
  let endB = after.length
  while (endA > start && endB > start && before[endA - 1] === after[endB - 1]) {
    endA--
    endB--
  }
  const a = before.slice(start, endA)
  const b = after.slice(start, endB)
  let out: string[]
  if (a.length * b.length > CELLS_MAX) {
    out = setDiff(a, b)
  } else {
    // Longest common subsequence table, walked forward to keep page order.
    const w = b.length + 1
    const t = new Uint32Array((a.length + 1) * w)
    for (let i = a.length - 1; i >= 0; i--) {
      for (let j = b.length - 1; j >= 0; j--) {
        t[i * w + j] =
          a[i] === b[j]
            ? (t[(i + 1) * w + j + 1] ?? 0) + 1
            : Math.max(t[(i + 1) * w + j] ?? 0, t[i * w + j + 1] ?? 0)
      }
    }
    out = []
    let i = 0
    let j = 0
    while (i < a.length || j < b.length) {
      if (i < a.length && j < b.length && a[i] === b[j]) {
        i++
        j++
      } else if (
        j >= b.length ||
        (i < a.length && (t[(i + 1) * w + j] ?? 0) >= (t[i * w + j + 1] ?? 0))
      ) {
        out.push(`- ${a[i] ?? ''}`)
        i++
      } else {
        out.push(`+ ${b[j] ?? ''}`)
        j++
      }
    }
  }
  if (out.length <= max) return out.map(clip)
  const kept = out.slice(0, max - 1).map(clip)
  return [...kept, `… ${out.length - kept.length} more lines changed`]
}
