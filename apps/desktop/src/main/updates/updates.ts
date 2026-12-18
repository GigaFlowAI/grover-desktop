import { execFile } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { app, autoUpdater, dialog } from 'electron'
import type { DesktopModule } from '../compose'
import { BUILD } from '../shell/build-flavour'
import { currentPlatform } from '../../platform'
import {
  MOVE_BUTTONS,
  RESTART_BUTTONS,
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

/** Marks that the move to Applications was offered, so it is offered once. */
const MOVE_ASKED = 'move-to-applications-asked'

/** The Apple team of this app's own signature on disk (`codesign -dv`), or null. */
function signedTeam(): Promise<string | null> {
  // Contents/Resources → the .app bundle.
  const bundle = join(process.resourcesPath, '..', '..')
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
  // Only a build with a sealed feed asks codesign who signed it.
  const team = settings ? await signedTeam() : null
  return {
    platform,
    flavour: release ? 'release' : 'dev',
    packaged: app.isPackaged,
    settings,
    signedTeam: team,
    inApplications: mac && app.isInApplicationsFolder(),
  }
}

export function createUpdatesModule(): DesktopModule {
  return {
    name: 'updates',
    register(deps) {
      // Nothing here holds up the app's start or its quit handlers: the module returns at once,
      // and a failure anywhere leaves the app running the version it has.
      let timer: ReturnType<typeof setInterval> | null = null
      let stopped = false
      const stopChecks = (): void => {
        if (timer) clearInterval(timer)
        timer = null
      }
      const start = async (): Promise<void> => {
        const f = await facts()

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
        autoUpdater.on('error', () => deps.log('update_error'))
        autoUpdater.on('update-available', () => deps.log('update_downloading'))
        autoUpdater.on('update-downloaded', (_event, _notes, name) => {
          deps.log('update_downloaded')
          // One downloaded update is enough: no more checks (and no second dialog) until Grover
          // restarts, which applies it.
          stopChecks()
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
      }
    },
  }
}

export const updatesModule: DesktopModule = createUpdatesModule()
