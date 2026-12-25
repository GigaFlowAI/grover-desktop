import { createConnection, type Socket } from 'node:net'
import {
  CONTROL_LINE_MAX,
  CONTROL_VERSION,
  encodeControlRequest,
  readControlAnswer,
  type ControlAnswer,
  type ControlCommand,
  type ControlRequest,
} from '@grover/device-protocol'
import type { Log } from '../../compose'
import type { ListenerCheck } from './listener'

// the browser part's side of the control socket.
// One connection per command: it writes one `messages-control@1` line and reads one answer line,
// then closes. The part checks this process's code signature before it answers (its side), so a
// command from anything else gets no answer. The mirror: once
// connected, this side checks the listener's code signature (`listener.ts`) before it writes a
// byte, so a same-user process that bound the socket never hears `pair_begin` or a code. Nothing
// here can carry content: the request schema has no field for it, and an answer with any extra
// field is refused (strict read).

/** How long a command waits for its answer; `pair` waits for the person's choice in the part's dialog. */
export const CONTROL_TIMEOUT_MS = 5_000
export const PAIR_TIMEOUT_MS = 5 * 60_000

/**
 * The socket under the home folder for a build whose support folder is `supportFolder`
 * (build/flavour.cjs): the release build's is `CONTROL_SOCKET_PATH`; the dev build's is under
 * `Grover (Dev)`, so the two never talk to each other's part.
 */
export const controlSocketPathFor = (supportFolder: string): string =>
  `Library/Application Support/${supportFolder}/messages/control.sock`

export type Connect = (path: string) => Socket

export interface ControlClient {
  /** The answer, or null when the part didn't answer (not running, refused us, timed out). */
  send(cmd: Exclude<ControlCommand, 'pair'>): Promise<ControlAnswer | null>
  pair(code: string): Promise<ControlAnswer | null>
  /** the last command was refused because the listener couldn't be verified. */
  untrusted(): boolean
}

export function createControlClient(d: {
  /** `~/Library/Application Support/Grover/messages/control.sock` (`CONTROL_SOCKET_PATH`). */
  readonly path: string
  readonly log: Log
  /** Whether the listener is the Messages part; no answer is read or line written until it is. */
  readonly listener: ListenerCheck
  readonly connect?: Connect
  readonly timeoutMs?: number
  readonly pairTimeoutMs?: number
}): ControlClient {
  const connect = d.connect ?? ((path: string) => createConnection(path))
  let next = 1
  let refused = false

  function ask(request: ControlRequest, ms: number): Promise<ControlAnswer | null> {
    let line: string
    try {
      line = `${encodeControlRequest(request)}\n` // strict send: a bad code never leaves
    } catch {
      d.log('control_bad_request', { cmd: request.cmd })
      return Promise.resolve(null)
    }
    return new Promise((resolve) => {
      let buffered = ''
      let settled = false
      const sock = connect(d.path)
      const done = (answer: ControlAnswer | null, code?: string): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        sock.destroy()
        refused = code === 'control_listener_refused'
        if (code) d.log(code, { cmd: request.cmd })
        resolve(answer)
      }
      const timer = setTimeout(() => done(null, 'control_timeout'), ms)
      sock.setEncoding('utf8')
      sock.on('error', () => done(null, 'control_unreachable'))
      sock.on('close', () => done(null, 'control_closed'))
      sock.on('data', (chunk: string) => {
        buffered += chunk
        const nl = buffered.indexOf('\n')
        if (nl < 0) {
          if (buffered.length > CONTROL_LINE_MAX) done(null, 'control_bad_answer')
          return
        }
        const answer = readControlAnswer(buffered.slice(0, nl))
        if (!answer || answer.id !== request.id) return done(null, 'control_bad_answer')
        done(answer)
      })
      // The check is synchronous, and reading starts only after `connect`: no answer is read
      // from a listener that hasn't passed it.
      sock.on('connect', () => {
        if (!d.listener(sock)) return done(null, 'control_listener_refused')
        sock.write(line)
      })
    })
  }

  const id = (): number => {
    const n = next
    next = next >= 2 ** 31 ? 1 : next + 1
    return n
  }

  return {
    untrusted: () => refused,
    send: (cmd) => ask({ v: CONTROL_VERSION, id: id(), cmd }, d.timeoutMs ?? CONTROL_TIMEOUT_MS),
    pair: (code) =>
      ask({ v: CONTROL_VERSION, id: id(), cmd: 'pair', code }, d.pairTimeoutMs ?? PAIR_TIMEOUT_MS),
  }
}
