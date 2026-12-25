import { execFile } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { app, autoUpdater, dialog } from 'electron'
import type { Capabilities } from '../capabilities/types'
import type { Deps, DesktopModule, PortMap } from '../compose'
import { BUILD } from '../shell/build-flavour'
import { currentPlatform } from '../../platform'
import { RELEASE_CHECK_MS, canInstall, versionInName } from './release-check.rules'
import { electronReleaseNet } from './release-net'
import { createUpdateFlow, type InstallWay, type SquirrelWay } from './update-flow'
import { UPDATE_STATE_DIR, createUpdateRun } from './update-run'
import {
  MOVE_BUTTONS,
  RESTART_BUTTONS,
  UNSHOWN_ASK_MS,
  UPDATE_CHECK_MS,
  UPDATE_WORDS as W,
  choseFirst,
  feedRequest,
  offerMove,
  parseUpdateSettings,
  teamOfSignature,
  updatesDecision,
  type UpdateFacts,
} from './updates.rules'

// the app updates itself from the feed the sign job
// sealed into it, through Electron's own autoUpdater (Squirrel.Mac). Squirrel refuses an
// update that doesn't satisfy this app's designated requirement (the bundle id and the Apple
// team), so the grants macOS gave Grover survive. It asks before restarting; Later leaves
// the downloaded update to be applied the next time Grover opens.
//
// while the page draws the update button (`update@1`), the button asks
// instead of the dialog, and a release Apple didn't sign can update itself too, through the
// installer this app was shipped with. A page that draws no button leaves all of the above as it was.

/** Marks that the move to Applications was offered, so it is offered once. */
const MOVE_ASKED = 'move-to-applications-asked'

/** Contents/Resources → the .app bundle. */
const ownBundle = (): string => join(process.resourcesPath, '..', '..')

/** The Apple team of this app's own signature on disk (`codesign -dv`), or null. */
function signedTeam(): Promise<string | null> {
  const bundle = ownBundle()
  return new Promise((resolve) => {
    execFile(
      '/usr/bin/codesign',
      ['-dv', '--verbose=2', bundle],
      { timeout: 15_000 },
      (error, stdout, stderr) => resolve(error ? null : teamOfSignature(`${stdout}${stderr}`)),
    )
  })
}

async function facts(): Promise<UpdateFacts> {
  const platform = currentPlatform()
  const release = BUILD.flavour.name === 'release'
  const mac = platform === 'macos'
  const read = mac && release && app.isPackaged
  const settings = read
    ? parseUpdateSettings(
        await readFile(join(process.resourcesPath, 'update.json'), 'utf8').catch(() => null),
      )
    : null
  // Only a packaged release asks codesign who signed it.
  const team = read ? await signedTeam() : null
  return {
    platform,
    flavour: release ? 'release' : 'dev',
    packaged: app.isPackaged,
    settings,
    signedTeam: team,
    inApplications: mac && app.isInApplicationsFolder(),
  }
}

/** A test's stand-ins: a local release, its own scripts folder and app folder, macOS's tools. */
export interface UpdatesTestInstall {
  readonly releases: string
  readonly scripts: string
  readonly dir: string
  readonly env: Readonly<Record<string, string>>
  readonly everyMs: number
}

/** Where the build puts update.sh and install.sh (scripts/dev-app.cjs). */
const SCRIPTS_DIR = 'update'

/** Agent sessions running on this computer; none when no PTY module registered. */
function runningSessions(deps: Deps): number {
  try {
    return deps.ports.need('ptys').liveIds().length
  } catch {
    return 0
  }
}

/** An update never waits on, or fails for, what the capabilities do around it. */
function withCapabilities(deps: Deps, fn: (c: Capabilities) => void): void {
  try {
    fn(deps.ports.need('capabilities'))
  } catch {
    deps.log('update_capabilities_skipped')
  }
}

/** A page open in a work tab (Grover's own, shown or not) or in a tab a person opened in any chat. */
async function tabsOpen(deps: Deps): Promise<boolean> {
  const port = <K extends 'tabs' | 'browser'>(key: K): PortMap[K] | null => {
    try {
      return deps.ports.need(key)
    } catch {
      return null // no such module here
    }
  }
  if ((port('browser')?.awake() ?? 0) > 0) return true
  // Can't tell: ask the person rather than lose what they typed.
  return (
    (await port('tabs')
      ?.list()
      .then(
        (t) => t.length > 0,
        () => true,
      )) ?? false
  )
}

export function createUpdatesModule(test?: UpdatesTestInstall): DesktopModule {
  return {
    name: 'updates',
    register(deps) {
      // Nothing here holds up the app's start or its quit handlers: the module returns at once,
      // and a failure anywhere leaves the app running the version it has.
      let timer: ReturnType<typeof setInterval> | null = null
      let stopped = false
      let way: InstallWay | SquirrelWay | null = null
      let askSoon: ReturnType<typeof setTimeout> | null = null
      /** The native question, while a downloaded update waits and no page draws the button. */
      let ask: (() => void) | null = null
      const askUnlessShown = (): void => {
        if (askSoon) clearTimeout(askSoon)
        askSoon = null
        if (!ask || flow.isShown() || stopped) return
        askSoon = setTimeout(() => {
          const question = ask
          if (!question || flow.isShown() || stopped) return
          ask = null // once
          question()
        }, UNSHOWN_ASK_MS)
        askSoon.unref()
      }

      const releases = electronReleaseNet(deps.identity, test?.releases)
      const run = createUpdateRun({
        scripts: test?.scripts ?? join(process.resourcesPath, SCRIPTS_DIR),
        dir: test?.dir ?? dirname(ownBundle()),
        state: join(app.getPath('userData'), UPDATE_STATE_DIR),
        ...(test ? { env: test.env } : {}),
      })
      const flow = createUpdateFlow({
        version: app.getVersion(),
        way: () => way,
        changes: (version) => releases.changes(version),
        sessions: () => runningSessions(deps),
        tabsOpen: () => tabsOpen(deps),
        sayOpened: () => run.sayOpened(app.getVersion()),
        // Looked up when an update restarts: the capabilities may register after this module.
        beforeReplace: () => withCapabilities(deps, (c) => c.beforeReplace()),
        afterKept: () => withCapabilities(deps, (c) => c.afterKept()),
        shown: () => askUnlessShown(),
        now: () => Date.now(),
        later: (fn, ms) => void setTimeout(fn, ms).unref(),
        log: (event) => deps.log(event),
      })
      deps.ports.provide('update', flow)
      const installWay: InstallWay = {
        kind: 'install',
        latest: () => releases.latest(),
        stage: (version, onStep) => run.stage(version, onStep),
        swap: (version) => run.swap(version, process.pid),
        takeFailure: () => run.takeFailure(),
        quit: () => app.quit(),
      }
      const look = (): void => void flow.look()
      // Does nothing until a page draws the button, or where this app can't install a release.
      const looks = setInterval(look, test?.everyMs ?? RELEASE_CHECK_MS)
      looks.unref()
      app.on('did-become-active', look)

      const stopChecks = (): void => {
        if (timer) clearInterval(timer)
        timer = null
      }
      const start = async (): Promise<void> => {
        if (test) {
          way = installWay
          look()
          return
        }
        const f = await facts()
        if (stopped) return
        if (canInstall(f, ownBundle())) {
          way = installWay
          look() // a page may have asked while codesign answered
        }

        const asked = join(app.getPath('userData'), MOVE_ASKED)
        if (offerMove(f, existsSync(asked))) {
          writeFileSync(asked, '')
          const { response } = await dialog.showMessageBox({
            type: 'question',
            message: W.moveTitle,
            detail: W.moveMessage,
            buttons: [...MOVE_BUTTONS],
            defaultId: 0,
            cancelId: 1,
          })
          // Moves the app, then quits and opens it from Applications; it throws when it can't.
          if (choseFirst(response)) {
            try {
              if (app.moveToApplicationsFolder()) return
            } catch {
              deps.log('update_move_failed')
            }
          }
        }

        const decision = updatesDecision(f)
        if (!decision.on) {
          deps.log(`updates_off_${decision.why}`)
          return
        }
        if (stopped) return
        autoUpdater.setFeedURL(feedRequest(decision.feed, deps.identity))
        // An error (offline, no feed in the Latest release, a refused signature) changes nothing.
        // One while it restarts means it didn't.
        autoUpdater.on('error', () => {
          deps.log('update_error')
          flow.restartFailed()
        })
        autoUpdater.on('update-available', () => deps.log('update_downloading'))
        autoUpdater.on('update-downloaded', (_event, _notes, name) => {
          deps.log('update_downloaded')
          // One downloaded update is enough: no more checks (and no second dialog) until Grover
          // restarts, which applies it.
          stopChecks()
          const question = (): void =>
            void dialog
              .showMessageBox({
                type: 'info',
                message: W.restartTitle,
                detail: `${W.restartMessage(typeof name === 'string' ? name : null)} ${W.restartDetail}`,
                buttons: [...RESTART_BUTTONS],
                defaultId: 0,
                cancelId: 1,
              })
              .then(({ response }) => {
                if (choseFirst(response)) autoUpdater.quitAndInstall()
              })
              .catch(() => deps.log('update_restart_failed'))
          // the page's button asks when there is one; else this dialog, as before.
          const version = versionInName(name)
          if (version === null) return question()
          way = { kind: 'squirrel', quitAndInstall: () => autoUpdater.quitAndInstall() }
          ask = question
          void flow.downloaded(version)
          askUnlessShown()
        })
        const check = (): void => {
          try {
            autoUpdater.checkForUpdates()
          } catch {
            deps.log('update_check_failed')
          }
        }
        timer = setInterval(check, UPDATE_CHECK_MS)
        timer.unref()
        check()
        deps.log('updates_on')
      }
      void start().catch(() => deps.log('update_setup_failed'))
      return () => {
        stopped = true
        stopChecks()
        clearInterval(looks)
        if (askSoon) clearTimeout(askSoon)
        app.off('did-become-active', look)
        run.stop()
      }
    },
  }
}

export const updatesModule: DesktopModule = createUpdatesModule()
