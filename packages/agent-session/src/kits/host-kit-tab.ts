import { HostRefused } from '../contracts/session-host'
import type { HostTextFrame, TabDown } from '../contracts/tab-protocol'

// The SessionHost@1 kit's tools: a tab's view of one attachment, a wait with a limit, what reached
// the console and stdio, and a host call's refusal code.

const dec = new TextDecoder()

/** A tab's view of one attachment: its text frames and its bytes as text. */
export class Tab {
  readonly texts: HostTextFrame[] = []
  private chunks: string[] = []
  readonly sink = (f: TabDown): void => {
    if (f.kind === 'text') this.texts.push(f.frame)
    else this.chunks.push(dec.decode(f.bytes))
  }
  get screen(): string {
    return this.chunks.join('')
  }
  clear(): void {
    this.chunks = []
  }
}

/** Waits for an async host (a real PTY echoes later), up to a limit. */
export const until = async (what: () => boolean, ms = 5_000): Promise<void> => {
  for (const end = Date.now() + ms; !what(); await new Promise((r) => setTimeout(r, 10)))
    if (Date.now() > end) throw new Error(`timed out after ${ms} ms`)
}

/** Everything written to console.* and process stdout/stderr while `run` runs. */
export const captured = async (run: () => Promise<void>): Promise<string[]> => {
  const out: string[] = []
  const methods = ['log', 'info', 'warn', 'error', 'debug', 'trace'] as const
  const spies = methods.map((m) =>
    jest.spyOn(console, m).mockImplementation((...args: unknown[]) => {
      out.push(args.map(String).join(' '))
    }),
  )
  type Writable = { write: (chunk: unknown) => boolean }
  const streams = [process.stdout, process.stderr].map((stream) =>
    jest.spyOn(stream as unknown as Writable, 'write').mockImplementation((chunk) => {
      out.push(typeof chunk === 'string' ? chunk : dec.decode(chunk as Uint8Array))
      return true
    }),
  )
  try {
    await run()
  } finally {
    for (const s of [...spies, ...streams]) s.mockRestore()
  }
  return out
}

export const refusal = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p
    return 'ok'
  } catch (e) {
    if (e instanceof HostRefused) return e.code
    throw e
  }
}
