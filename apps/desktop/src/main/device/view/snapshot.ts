import { createHash } from 'node:crypto'
import { VIEW_SNAPSHOT_LIMITS, type ViewSnapshotAnswer } from '@grover/device-protocol'
import { isSensitiveLine } from '../../capture/mask'

// a view page's snapshot as the port says it. The
// tab's own accessibility lines (`- role "name" value="…" [ref=e3]`) become `{ ref, role, name,
// value? }`: at most 300 lines and 20 KB; a password, one-time-code or card field keeps no value
// and a protected textbox is the role `password`. A line with no element ref (a heading, text)
// gets a ref of its own that no act can use (`stale_ref`). The hash binds a plan to the page:
// its address and its lines. Pure.

type Line = ViewSnapshotAnswer['lines'][number]

const LINE = /^\s*-\s+(\S+)(?:\s+"((?:[^"\\]|\\.)*)")?(.*)$/
const REF = /\[ref=(e\d{1,6})\]/
const VALUE = /\svalue="([^"]*)"/
const FIELDS = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton'])
/** Refs for lines with no element: far above any element's, so never one an act can name. */
const TEXT_REF_BASE = 900_000

/** true for a ref a line with no element was given: no act can use it. */
export const isTextRef = (ref: string): boolean => Number(ref.slice(1)) >= TEXT_REF_BASE

/** one line, or null for one that isn't a line. */
export function viewLine(text: string, index: number): Line | null {
  const m = LINE.exec(text)
  if (!m) return null
  const rest = m[3] ?? ''
  const secret = isSensitiveLine(text)
  const role = secret && FIELDS.has(m[1] ?? '') ? 'password' : (m[1] ?? '').slice(0, 60)
  const ref = REF.exec(rest)?.[1] ?? `e${TEXT_REF_BASE + index}`
  const value = secret ? undefined : VALUE.exec(rest)?.[1]
  return {
    ref,
    role,
    name: (m[2] ?? '').replace(/\\"/g, '"').slice(0, 500),
    ...(value !== undefined && value !== '' ? { value: value.slice(0, 2000) } : {}),
  }
}

/** what a plan is bound to: the page's address and its lines. */
export function snapshotHash(url: string, lines: readonly Line[]): string {
  return createHash('sha256').update(url).update('\n').update(JSON.stringify(lines)).digest('hex')
}

/** the tab's snapshot as the view's, capped and masked, with its hash. */
export function toViewSnapshot(s: {
  readonly url: string
  readonly title: string
  readonly lines: readonly string[]
}): ViewSnapshotAnswer {
  const lines: Line[] = []
  let bytes = 0
  for (const [i, text] of s.lines.entries()) {
    if (lines.length >= VIEW_SNAPSHOT_LIMITS.lines) break
    const l = viewLine(text, i)
    if (!l) continue
    const size = Buffer.byteLength(JSON.stringify(l))
    if (bytes + size > VIEW_SNAPSHOT_LIMITS.textBytes) break
    bytes += size
    lines.push(l)
  }
  const url = s.url.slice(0, 2000)
  return { title: s.title.slice(0, 300), url, lines, hash: snapshotHash(url, lines) }
}
