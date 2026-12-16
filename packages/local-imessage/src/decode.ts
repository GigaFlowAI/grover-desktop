import { UNREADABLE_MESSAGE } from '@grover/device-protocol'

// a message's text is the `text` column, else the decoded
// `attributedBody`, else a placeholder; nothing here throws.
//
// `attributedBody` is a typedstream archive of an NSAttributedString (newer macOS leaves `text`
// empty). Building block, photon-hq/imessage-kit v3.0.0 (MIT) decodes it with
// `@parseaple/typedstream` (MIT, ESM-only); this core is CommonJS and ships in one bundled core.js, so it
// reads the one thing it needs, the string's bytes, the way both libraries lay them out: after the
// class name `NSString` comes a `+` (0x2B, "C string") record, a length, then the UTF-8 bytes.
// [unverified per macOS version]: real-Mac blobs are recorded as fixtures in the phase's real-Mac
// check (`__fixtures__/attributed-body/<macos>/`); until then the fixtures are built by `typedstream`
// in the spec.

/** Typedstream's length: one byte below 0x80, else 0x81 (int16 LE) or 0x82 (int32 LE) follows. */
function readLength(b: Uint8Array, at: number): { n: number; next: number } | null {
  const first = b[at]
  if (first === undefined) return null
  if (first < 0x80) return { n: first, next: at + 1 }
  if (first === 0x81 && at + 2 < b.length)
    return { n: b[at + 1]! | (b[at + 2]! << 8), next: at + 3 }
  if (first === 0x82 && at + 4 < b.length) {
    const n = (b[at + 1]! | (b[at + 2]! << 8) | (b[at + 3]! << 16) | (b[at + 4]! << 24)) >>> 0
    return { n, next: at + 5 }
  }
  return null
}

const CLASS = Buffer.from('NSString')
const UTF8 = new TextDecoder('utf-8', { fatal: true })
/** The marker sits within a few bytes of the class name; never scan the whole blob for it. */
const MARKER_WINDOW = 24

/** The text inside an `attributedBody` blob, or null when it can't be read (never throws). */
export function decodeAttributedBody(blob: Uint8Array | null | undefined): string | null {
  try {
    if (!blob || blob.length < 16) return null
    const buf = Buffer.from(blob.buffer, blob.byteOffset, blob.length)
    const cls = buf.indexOf(CLASS)
    if (cls < 0) return null
    const from = cls + CLASS.length
    const end = Math.min(buf.length - 2, from + MARKER_WINDOW)
    for (let i = from; i <= end; i++) {
      if (buf[i] !== 0x01 || buf[i + 1] !== 0x2b) continue
      const len = readLength(buf, i + 2)
      if (!len || len.n === 0 || len.next + len.n > buf.length) return null
      return UTF8.decode(buf.subarray(len.next, len.next + len.n))
    }
    return null
  } catch {
    return null
  }
}

/** U+FFFC marks an attachment inside a text; the attachment's own metadata says what it is. */
const OBJECT_REPLACEMENT = /￼/g

export interface RawBody {
  readonly text: string | null
  readonly attributedBody: Uint8Array | null
  readonly hasAttachments: boolean
}

/**
 * the text column, else the decoded body, else the placeholder. A message with nothing to
 * decode at all (a tapback's row, an attachment alone) reads empty, not unreadable.
 */
export function messageText(m: RawBody): string {
  const clean = (s: string) => s.replace(OBJECT_REPLACEMENT, '').trim()
  if (m.text !== null && clean(m.text) !== '') return clean(m.text)
  if (m.attributedBody && m.attributedBody.length > 0) {
    const decoded = decodeAttributedBody(m.attributedBody)
    if (decoded === null) return m.hasAttachments ? '' : UNREADABLE_MESSAGE
    return clean(decoded)
  }
  return ''
}
