import { watch } from 'node:fs'
import { basename, dirname } from 'node:path'
import type { IPty, NodePty } from './node-pty'
import { groupAlive, PTY_KILL_GRACE_MS, signalGroup } from './process-group'
import type { MainToPty, PtyHostSide, PtyOpen, PtySignalFile } from './pty-host-protocol'

// What one PTY's process runs: exactly one node-pty PTY, driven by main's messages
// (`pty-host-protocol.ts`). It moves bytes and sizes, pauses and resumes reading for main's
// backpressure, reports the plan's signal files when they are touched, and ends the agent's whole
// process group on `kill`. It logs nothing and writes no file: a failure crosses as `failed` only.
//
//   main ─open─▶ program ─▶ node-pty ─▶ the agent
//   main ◀─opened · data · signal · exit── program

export interface PtyProgramOptions {
  readonly port: PtyHostSide
  readonly pty: () => NodePty
  /** Called once before the first spawn (node-pty's spawn-helper bit). */
  readonly prepare?: () => void
  /** Watches a file for touches; returns its stop. Default: `fs.watch` on its folder. */
  readonly watchFile?: (file: string, fired: () => void) => () => void
}

/** Default watch: the hook creates or truncates the file, which its folder reports. */
export function watchSignalFile(file: string, fired: () => void): () => void {
  const name = basename(file)
  try {
    const w = watch(dirname(file), (_event, changed) => {
      // A platform that names no file is no signal: only this file's own touch is.
      if (changed !== null && changed.toString() === name) fired()
    })
    w.on('error', () => undefined)
    return () => w.close()
  } catch {
    return () => undefined
  }
}

const bytesOf = (data: Buffer | string): Uint8Array =>
  typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data)

/** Runs the program on `port`; resolves when the PTY has ended (or never opened). */
export function runPtyProgram(o: PtyProgramOptions): { readonly ended: Promise<void> } {
  let proc: IPty | null = null
  let done = false
  let killing = false
  const stops: Array<() => void> = []
  let markEnded: () => void = () => undefined
  const ended = new Promise<void>((r) => (markEnded = r))
  const end = (): void => {
    if (done) return
    done = true
    for (const stop of stops.splice(0)) stop()
    markEnded()
  }

  const open = (spec: PtyOpen): void => {
    if (proc || done) return
    try {
      o.prepare?.()
    } catch {
      // A read-only or signed tree: the spawn below says whether the helper runs.
    }
    try {
      proc = o.pty().spawn(spec.file, [...spec.args], {
        name: spec.env['TERM'] ?? 'xterm-256color',
        cols: spec.size.cols,
        rows: spec.size.rows,
        cwd: spec.cwd,
        // The whole env, as main composed it: node-pty adds nothing to it.
        env: { ...spec.env },
        encoding: null,
      })
    } catch {
      o.port.post({ t: 'failed' })
      end()
      return
    }
    const p = proc
    const data = p.onData((d) => o.port.post({ t: 'data', bytes: bytesOf(d) }))
    const exit = p.onExit((e) => {
      exit.dispose()
      data.dispose()
      o.port.post({ t: 'exit', code: e.signal ? null : e.exitCode })
      end()
    })
    for (const s of spec.signals) stops.push(watchOne(s))
    o.port.post({ t: 'opened', pid: p.pid })
  }

  const watchOne = (s: PtySignalFile): (() => void) =>
    (o.watchFile ?? watchSignalFile)(s.file, () => {
      if (!done) o.port.post({ t: 'signal', name: s.name })
    })

  // The agent leads its PTY's process group: SIGTERM reaches everything it started, and SIGKILL
  // follows if the group outlasts the grace.
  const kill = (): void => {
    if (killing) return
    killing = true
    if (!proc) return end()
    const pid = proc.pid
    signalGroup(pid, 'SIGTERM')
    setTimeout(() => {
      if (groupAlive(pid)) signalGroup(pid, 'SIGKILL')
    }, PTY_KILL_GRACE_MS).unref()
  }

  o.port.onMessage((m: MainToPty) => {
    if (done) return
    switch (m?.t) {
      case 'open':
        return open(m.open)
      case 'write':
        return void proc?.write(Buffer.from(m.bytes))
      case 'resize':
        return void proc?.resize(m.size.cols, m.size.rows)
      case 'pause':
        return void proc?.pause()
      case 'resume':
        return void proc?.resume()
      case 'kill':
        return kill()
    }
  })
  return { ended }
}
