import { spawn } from 'node:child_process'
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir, userInfo } from 'node:os'
import { join } from 'node:path'
import type { UpdateFailure } from '../../contracts/update'
import { updateVersionSchema } from '../../contracts/update'
import { failedSwap, scriptLine, type ScriptLine } from './release-check.rules'

// runs the updater script this app was shipped with
// (Contents/Resources/update/update.sh, which uses install.sh's functions). The arguments are a
// fixed list, never a shell line; the environment is made here, so nothing in this process's own
// can redirect it. No Electron: the specs run it with stand-ins for macOS's tools.

/** The updater's own folder in the app's data: its lock, its result, its logs. */
export const UPDATE_STATE_DIR = 'update'

export interface UpdateRunOptions {
  /** The folder with update.sh and install.sh. */
  readonly scripts: string
  /** The folder Grover.app is in. */
  readonly dir: string
  /** The updater's own folder: its lock, its result, its log. */
  readonly state: string
  /** Specs only: stand-ins for macOS's tools and a local release. */
  readonly env?: Readonly<Record<string, string>>
}

export type Staged =
  | { readonly ok: true; readonly newSigner: boolean }
  | { readonly ok: false; readonly why: UpdateFailure }

export interface Swap {
  /** The script is waiting for Grover to quit (true), or it gave up before that (false). */
  readonly waiting: Promise<boolean>
  /** It ended while this app was still running. */
  readonly ended: Promise<UpdateFailure>
}

export interface UpdateRun {
  stage(version: string, onStep: (name: string) => void): Promise<Staged>
  swap(version: string, pid: number): Swap
  /** The last swap's failure, once. */
  takeFailure(): { why: UpdateFailure; version: string } | null
  /** This version's window is up. */
  sayOpened(version: string): void
  /** Ends a download that is still going (Grover is quitting). */
  stop(): void
}

/** What macOS's own tools need, and nothing this process was started with. */
export function cleanEnv(): Record<string, string> {
  const user = userInfo().username
  return {
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: homedir(),
    TMPDIR: tmpdir(),
    USER: user,
    LOGNAME: user,
    LC_ALL: 'C',
  }
}

export function createUpdateRun(o: UpdateRunOptions): UpdateRun {
  const result = join(o.state, 'result')
  let staging: ReturnType<typeof spawn> | null = null

  const run = (
    args: readonly string[],
    onLine: (line: ScriptLine) => void,
  ): { child: ReturnType<typeof spawn>; ended: Promise<UpdateFailure | null> } => {
    mkdirSync(o.state, { recursive: true, mode: 0o700 })
    // The script's own words, for a person asking why; replaced by each run.
    const log = openSync(join(o.state, `${args[0] ?? 'run'}.log`), 'w', 0o600)
    const child = spawn('/bin/sh', [join(o.scripts, 'update.sh'), ...args], {
      cwd: '/',
      env: { ...cleanEnv(), ...o.env },
      // Its own process group: stop() ends the download in it too, and a swap outlives this app.
      detached: true,
      stdio: ['ignore', 'pipe', log],
    })
    closeSync(log)
    const ended = new Promise<UpdateFailure | null>((resolve) => {
      let why: UpdateFailure | null = null
      let rest = ''
      child.stdout?.setEncoding('utf8')
      child.stdout?.on('data', (chunk: string) => {
        const lines = (rest + chunk).split('\n')
        rest = (lines.pop() ?? '').slice(0, 200)
        for (const text of lines) {
          const line = scriptLine(text)
          if (line?.kind === 'failed') why = line.why
          if (line) onLine(line)
        }
      })
      child.on('error', () => resolve('other'))
      child.on('close', (code) => resolve(code === 0 ? null : (why ?? 'other')))
    })
    return { child, ended }
  }

  const args = (mode: 'stage' | 'swap', version: string): string[] => [
    mode,
    '--dir',
    o.dir,
    '--version',
    `v${updateVersionSchema.parse(version)}`,
    '--state',
    o.state,
  ]

  return {
    async stage(version, onStep) {
      try {
        let ready: { newSigner: boolean } | null = null
        const { child, ended } = run(args('stage', version), (line) => {
          if (line.kind === 'step') onStep(line.name)
          if (line.kind === 'ready') ready = { newSigner: line.newSigner }
        })
        staging = child
        const why = await ended
        staging = null
        const got = ready as { newSigner: boolean } | null
        if (why !== null || !got) return { ok: false, why: why ?? 'other' }
        return { ok: true, newSigner: got.newSigner }
      } catch {
        return { ok: false, why: 'other' }
      }
    },

    swap(version, pid) {
      try {
        rmSync(result, { force: true })
        let waits: (v: boolean) => void = () => undefined
        const waiting = new Promise<boolean>((resolve) => (waits = resolve))
        const { child, ended } = run([...args('swap', version), '--pid', String(pid)], (line) => {
          if (line.kind === 'step' && line.name === 'quit') waits(true)
        })
        // It outlives this app: that is its job.
        child.unref()
        return {
          waiting,
          ended: ended.then((why) => {
            waits(false)
            return why ?? 'other'
          }),
        }
      } catch {
        return { waiting: Promise.resolve(false), ended: Promise.resolve('other') }
      }
    },

    takeFailure() {
      try {
        const text = readFileSync(result, 'utf8')
        rmSync(result, { force: true })
        return failedSwap(text)
      } catch {
        return null
      }
    },

    sayOpened(version) {
      try {
        mkdirSync(o.state, { recursive: true, mode: 0o700 })
        writeFileSync(join(o.state, 'opened'), `${version}\n`, { mode: 0o600 })
      } catch {
        // The script then goes by whether the app is still running.
      }
    },

    stop() {
      if (staging?.pid === undefined) return
      try {
        // The whole group: sh acts on a signal only once the curl or codesign it waits for ends.
        process.kill(-staging.pid, 'SIGTERM')
      } catch {
        // It has just ended.
      }
    },
  }
}
