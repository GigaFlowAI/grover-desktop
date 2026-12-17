// A PTY's raw tail: the last bytes it printed, kept as the chunks they came in, trimmed from the
// front so the total never passes the cap. `attach` answers them joined.

/** `chunks` with `bytes` appended, trimmed from the front to at most `max` bytes. */
export function keepTail(
  chunks: Uint8Array[],
  total: number,
  bytes: Uint8Array,
  max: number,
): { chunks: Uint8Array[]; total: number } {
  if (bytes.byteLength >= max) return { chunks: [bytes.slice(bytes.byteLength - max)], total: max }
  chunks.push(bytes)
  total += bytes.byteLength
  while (total > max) {
    const first = chunks[0] as Uint8Array
    const over = total - max
    if (first.byteLength <= over) {
      chunks.shift()
      total -= first.byteLength
    } else {
      chunks[0] = first.slice(over)
      total -= over
    }
  }
  return { chunks, total }
}

export const joinTail = (chunks: readonly Uint8Array[], total: number): Uint8Array => {
  const out = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.byteLength
  }
  return out
}
