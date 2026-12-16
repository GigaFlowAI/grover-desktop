// `log(code, n?)` is the only way the shell writes a log line:
// an event code and a count. No message string, URL, query or token can reach it.

export type Log = (code: string, n?: number) => void

const CODE = /^[a-z][a-z0-9_]{0,39}$/

/** The one line written for a call; a bad code is `bad_code`, a count that is not an integer is dropped. */
export function logLine(code: string, n?: number): string {
  const safe = CODE.test(code) ? code : 'bad_code'
  return Number.isSafeInteger(n) ? `${safe} ${String(n)}` : safe
}

export function createLog(write: (line: string) => void): Log {
  return (code, n) => {
    try {
      write(`grover-desktop ${logLine(code, n)}`)
    } catch {
      // logging never changes what the shell does
    }
  }
}

/** The shell's log: stdout, one line per event. */
export const log: Log = createLog((line) => process.stdout.write(`${line}\n`))
