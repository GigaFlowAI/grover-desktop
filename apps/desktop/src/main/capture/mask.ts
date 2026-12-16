// masking happens here, on the desktop, before anything
// leaves it. A password or card field, and any text typed into one, is `•••` in the diff, the
// summaries, the answers and the step events. (The JPEGs are blanked by the tabs port, which
// styles those fields in an isolated world before it shoots; this file masks every text.)

export const MASK = '•••'

/** An accessibility line: `- textbox "Card number" [ref=e7]: 4111` (the value, if any, follows). */
const REF = /\[ref=(e\d+)\]/
const SENSITIVE_NAME =
  /\b(pass(?:word|code|wd)?|pin|cvv|cvc|csc|card(?:\s*(?:number|no\.?|num))?|credit\s*card|security\s*code|cc-[a-z-]+|one[- ]time\s*code|otp|secret)\b/i
const SENSITIVE_ATTR = /\[(?:type=password|autocomplete=cc-[a-z-]+)\]|\btype=password\b/i
const FIELD_ROLE = /^\s*-\s*(textbox|searchbox|spinbutton|combobox|textfield|input|password)\b/i

/** True when the line is a password or card field. Only fields qualify, never a heading. */
export function isSensitiveLine(line: string): boolean {
  if (SENSITIVE_ATTR.test(line)) return true
  if (!FIELD_ROLE.test(line)) return false
  // the accessibility tree's protected textbox (a password field), whatever its name.
  if (/\sprotected(?=\s|\[|$)/.test(line.replace(/"(?:[^"\\]|\\.)*"/g, '""'))) return true
  const quoted = /"((?:[^"\\]|\\.)*)"/.exec(line)?.[1] ?? ''
  return SENSITIVE_NAME.test(quoted)
}

/** The line with its value replaced: everything after the `[ref=…]` becomes `: •••` if it had one. */
function maskLine(line: string): string {
  const m = REF.exec(line)
  const end = m ? m.index + m[0].length - 1 : line.lastIndexOf(']')
  const head = end >= 0 ? line.slice(0, end + 1) : line
  const valued = end >= 0 ? line.slice(end + 1).trim() !== '' : /:\s*\S/.test(line)
  const bare = end >= 0 ? head : line.replace(/:\s*\S.*$/, '')
  return valued ? `${bare}: ${MASK}` : bare
}

/** Words the masker has been told are secret (what was typed into a masked field). */
export interface Masker {
  /** Learn from a snapshot's lines which refs are secret fields; returns the masked lines. */
  lines(lines: readonly string[]): string[]
  /** Masks lines (a landmark's) without forgetting the refs of the last snapshot. */
  mask(lines: readonly string[]): string[]
  /** True when the ref is a password or card field of the last lines seen. */
  isSecretRef(ref: string | undefined): boolean
  /** Remember text typed into a secret field, so it is masked wherever it shows up. */
  remember(text: string): void
  /** A text with every remembered secret replaced. */
  text(s: string): string
}

export function createMasker(): Masker {
  const secretRefs = new Set<string>()
  const secrets = new Set<string>()
  const text = (s: string): string => {
    let out = s
    for (const secret of secrets) out = out.split(secret).join(MASK)
    return out
  }
  const mask = (lines: readonly string[]): string[] =>
    lines.map((l) => {
      if (!isSensitiveLine(l)) return text(l)
      const ref = REF.exec(l)?.[1]
      if (ref) secretRefs.add(ref)
      return maskLine(l)
    })
  return {
    lines(lines) {
      secretRefs.clear()
      return mask(lines)
    },
    mask,
    isSecretRef: (ref) => ref !== undefined && secretRefs.has(ref),
    remember(text) {
      if (text.length > 0) secrets.add(text)
    },
    text,
  }
}
