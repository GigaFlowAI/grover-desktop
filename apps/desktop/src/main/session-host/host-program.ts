import { watch } from 'node:fs'
import { basename, dirname } from 'node:path'
import { HostRefused, type Attachment, type NudgeChange, type TabDown } from '@grover/agent-session'
import { HostCore, type CoreClock, type PtySource } from '@grover/session-host'
import {
  failureCode,
  type HostCall,
  type HostOpen,
  type HostSide,
  type Lever,
  type MainToHost,
} from './protocol'

// the host program, what one session's host process
// runs. It is the host core over the PtySource it is given (node-pty in the app) for exactly one
// session, driven by main's numbered calls (`protocol.ts`). It watches the adapter's idle file,
// so an agent's idle hook or notify program reaches the core's idle gate. It logs nothing and
// writes no file: a refusal crosses as its code only.
//
//   main ─call─▶ program ─▶ HostCore ─▶ PtySource (node-pty) ─▶ the agent
//   main ◀─reply · frame · exit── program ◀─ tabs' frames, the agent's exit
//
// The session id inside the process is a constant: the process is the session.

const SESSION = 'session'

/** A replay is taken once the PTY has been quiet this long, so output already in flight is in it. */
export const REPLAY_QUIET_MS = 50
/** …or after this long, when the agent never stops printing. */
export const REPLAY_WAIT_MS = 2_000

export interface HostProgramOptions {
  readonly port: HostSide
  readonly source: PtySource
  readonly clock?: CoreClock
  /**
   * The nudge's text from its counts (the host's own). Absent, a nudge is accepted and dropped,
   * never typed.
   */
  readonly formatNudge?: (change: NudgeChange) => string
  /** Watches a file for the agent's idle signal; returns its stop. Default: `fs.watch` on its folder. */
  readonly watchIdle?: (file: string, fired: () => void) => () => void
  /** The kit's levers (tests only); a production program has none and refuses each. */
  readonly levers?: (lever: Lever, core: HostCore, session: string) => string | null
}

/** Default idle watch: the hook creates or truncates the file, which its folder reports. */
export function watchIdleFile(file: string, fired: () => void): () => void {
  const name = basename(file)
  try {
    const w = watch(dirname(file), (_event, changed) => {
      if (changed === null || changed.toString() === name) fired()
    })
    w.on('error', () => undefined)
    return () => w.close()
  } catch {
    // No folder to watch: the gate still goes idle on its quiet timer.
    return () => undefined
  }
}

/** Runs the program on `port`; resolves when the session has ended (stop or the agent's exit). */
export function runHostProgram(o: HostProgramOptions): { readonly ended: Promise<void> } {
  let lastOutput = 0
  let agentPid: number | null = null
  /** The core paused the PTY (its parser is behind): output is still owed, so not quiet. */
  let paused = false
  const source: PtySource = {
    async spawn(spec) {
      const p = await o.source.spawn(spec)
      const pid = (p as { pid?: unknown }).pid
      agentPid = typeof pid === 'number' ? pid : null
      const pause = p.pause?.bind(p)
      const resume = p.resume?.bind(p)
      const flow =
        pause && resume
          ? {
              pause(): void {
                paused = true
                pause()
              },
              resume(): void {
                paused = false
                lastOutput = Date.now()
                resume()
              },
            }
          : {}
      return {
        onData: (l) =>
          p.onData((bytes) => {
            lastOutput = Date.now()
            l(bytes)
          }),
        write: (bytes) => p.write(bytes),
        resize: (size) => p.resize(size),
        exited: p.exited,
        kill: () => p.kill(),
        ...flow,
      }
    },
  }
  const core = new HostCore({ source, ...(o.clock ? { clock: o.clock } : {}) })
  /** Waits (real time) until the PTY has been quiet for REPLAY_QUIET_MS, at most REPLAY_WAIT_MS. */
  const settled = async (): Promise<void> => {
    for (const end = Date.now() + REPLAY_WAIT_MS; Date.now() < end;) {
      const quiet = Date.now() - lastOutput
      if (!paused && quiet >= REPLAY_QUIET_MS) return
      await new Promise((r) => setTimeout(r, Math.max(10, REPLAY_QUIET_MS - quiet)))
    }
  }
  const attachments = new Map<string, Attachment>()
  let opened = false
  let stopWatch: () => void = () => undefined
  let markEnded: () => void = () => undefined
  const ended = new Promise<void>((r) => (markEnded = r))
  const end = (): void => {
    stopWatch()
    stopWatch = () => undefined
    attachments.clear()
    markEnded()
  }

  const open = async (spec: HostOpen): Promise<{ pid: number | null }> => {
    if (opened) throw new Error('already open')
    opened = true
    const format = o.formatNudge
    await core.open(SESSION, {
      spawn: spec.spawn,
      info: spec.info,
      idle: spec.idle,
      nudgeInput: spec.nudgeInput,
      // Without P3 no nudge reaches the core (below), so this is never called.
      formatNudge: format ?? (() => ''),
      onExit: (code) => {
        o.port.post({ t: 'exit', code })
        end()
      },
    })
    if (spec.idleFile && spec.idle.signal !== 'output-quiet')
      stopWatch = (o.watchIdle ?? watchIdleFile)(spec.idleFile, () => core.signalIdle(SESSION))
    return { pid: agentPid }
  }

  const run = async (call: HostCall): Promise<unknown> => {
    switch (call.op) {
      case 'open':
        return open(call.open)
      case 'attach': {
        // The core hands the first frames (host, mode, size, screen) over before attach returns
        // the id: they wait here for it, and still go out before the answer.
        let id: string | null = null
        const early: TabDown[] = []
        const a = await core.attach(SESSION, call.role, (frame) => {
          if (id === null) early.push(frame)
          else o.port.post({ t: 'frame', attachment: id, frame })
        })
        id = a.id
        for (const frame of early.splice(0)) o.port.post({ t: 'frame', attachment: id, frame })
        attachments.set(a.id, a)
        return { id: a.id }
      }
      case 'detach':
        attachments.get(call.attachment)?.detach()
        attachments.delete(call.attachment)
        return null
      case 'write':
        await core.write(SESSION, call.attachment, call.bytes)
        return null
      case 'resize':
        await core.resize(SESSION, call.attachment, call.size)
        return null
      case 'nudge':
        if (o.formatNudge) await core.nudge(SESSION, call.change)
        return null
      case 'share':
        return core.share(SESSION)
      case 'pause':
        return core.pause(SESSION)
      case 'setNudges':
        return core.setNudges(SESSION, call.on)
      case 'stop':
        await core.stop(SESSION)
        end()
        return null
      case 'replay':
        await settled()
        return core.replay(SESSION)
      case 'lever':
        if (!o.levers) throw new HostRefused('no-session')
        return o.levers(call, core, SESSION)
    }
  }
  // Calls run one at a time, in order: an answer never overtakes an earlier call's frames.
  let queue: Promise<void> = Promise.resolve()
  o.port.onMessage((m: MainToHost) => {
    if (m?.t !== 'call') return
    queue = queue.then(async () => {
      try {
        const value = await run(m.call)
        o.port.post({ t: 'reply', rid: m.rid, ok: true, value: value ?? null })
      } catch (e) {
        const code = failureCode(e instanceof HostRefused ? e.code : null)
        o.port.post({ t: 'reply', rid: m.rid, ok: false, code })
      }
    })
  })
  return { ended }
}
