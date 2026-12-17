import type { PtySize } from '../../contracts/pty'
import { groupAlive, killGroup, signalGroup, PTY_KILL_GRACE_MS } from './process-group'
import type { PtyMainSide, PtyOpen, PtyToMain } from './pty-host-protocol'

// Main's side of one PTY's process: it opens the PTY there and gives the bridge a handle on it.
// The process is started by a launcher (an Electron utilityProcess in the app, a Node fork in
// tests); this file needs neither. Output that arrives before the bridge listens is held for it.

/** One PTY's process, as a launcher started it. */
export interface PtyChild {
  readonly port: PtyMainSide
  kill(): void
  readonly exited: Promise<void>
}

export interface PtyLauncher {
  launch(): PtyChild
}

/** A running PTY, as the bridge drives it. */
export interface PtyHandle {
  /** The agent's pid: it leads the PTY's process group. */
  readonly pid: number
  onData(fn: (bytes: Uint8Array) => void): () => void
  onSignal(fn: (name: string) => void): () => void
  /** The agent's exit code (null: a signal ended it, or its process went). */
  readonly exited: Promise<number | null>
  write(bytes: Uint8Array): void
  resize(size: PtySize): void
  pause(): void
  resume(): void
  /** Ends the agent's process group and the process; `force`: SIGKILL at once (the app quits). */
  kill(force?: boolean): void
}

/** How long the PTY's process may take to say it opened. */
export const PTY_OPEN_MS = 10_000

/** Starts the PTY in `child`; rejects (the child killed) when it never opens. */
export function openPty(child: PtyChild, open: PtyOpen, waitMs = PTY_OPEN_MS): Promise<PtyHandle> {
  return new Promise((resolve, reject) => {
    const dataFns = new Set<(b: Uint8Array) => void>()
    const signalFns = new Set<(n: string) => void>()
    let held: Uint8Array[] | null = []
    let pid = 0
    let opened = false
    let exitCode: (code: number | null) => void = () => undefined
    const exited = new Promise<number | null>((r) => (exitCode = r))
    let gone = false
    let off: () => void = () => undefined
    let timer: ReturnType<typeof setTimeout> | null = null
    const finish = (code: number | null): void => {
      if (gone) return
      gone = true
      off()
      exitCode(code)
      child.kill()
      // The agent went, but what it started may not have (a child that ignores SIGHUP): the
      // group goes with it.
      if (groupAlive(pid)) killGroup(pid)
    }
    const fail = (): void => {
      if (timer) clearTimeout(timer)
      if (opened || gone) return
      gone = true
      off()
      child.kill()
      reject(new Error('the PTY could not start'))
    }
    timer = setTimeout(fail, waitMs)
    timer.unref?.()
    off = child.port.onMessage((m: PtyToMain) => {
      switch (m?.t) {
        case 'opened': {
          if (timer) clearTimeout(timer)
          // It opened after the wait gave up: nothing will drive it, so its group goes at once.
          if (gone) return signalGroup(m.pid, 'SIGKILL')
          opened = true
          pid = m.pid
          return resolve(handle)
        }
        case 'failed':
          return fail()
        case 'data':
          if (held) held.push(m.bytes)
          else for (const fn of dataFns) fn(m.bytes)
          return
        case 'signal':
          for (const fn of signalFns) fn(m.name)
          return
        case 'exit':
          if (!opened) return fail()
          return finish(m.code)
      }
    })
    void child.exited.then(() => (opened ? finish(null) : fail()))
    let killed = false
    const handle: PtyHandle = {
      get pid() {
        return pid
      },
      onData(fn) {
        dataFns.add(fn)
        if (held) {
          const was = held
          held = null
          for (const b of was) fn(b)
        }
        return () => void dataFns.delete(fn)
      },
      onSignal(fn) {
        signalFns.add(fn)
        return () => void signalFns.delete(fn)
      },
      exited,
      write: (bytes) => child.port.post({ t: 'write', bytes }),
      resize: (size) => child.port.post({ t: 'resize', size }),
      pause: () => child.port.post({ t: 'pause' }),
      resume: () => child.port.post({ t: 'resume' }),
      kill(force = false) {
        if (force) {
          signalGroup(pid, 'SIGKILL')
          child.kill()
          return
        }
        if (killed || gone) return
        killed = true
        child.port.post({ t: 'kill' })
        // The process signals the group itself; main does too, in case the process is stuck.
        killGroup(pid)
        setTimeout(() => {
          if (!gone) child.kill()
        }, PTY_KILL_GRACE_MS + 500).unref()
      },
    }
    child.port.post({ t: 'open', open })
  })
}
