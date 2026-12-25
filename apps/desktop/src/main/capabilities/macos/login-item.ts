import { MESSAGES_PART_ID } from '@grover/device-protocol'
import { removeLaunchdJob } from '../launchd-job'

// the Messages part is started by launchd, never by
// this process. The app registers it as a login item service (`SMAppService`, macOS 13+), which
// starts it under launchd as its own responsible process; it never starts it as its own child
// (`boundary.rules.spec.ts` bans process starts under `capabilities/macos/`). To
// restart it (a new version after an update) it unregisters and registers it again; one that stays
// silent also has its launchd job removed in between (`../launchd-job.ts`).

/** The one Electron call this needs (`app.setLoginItemSettings`). */
export interface LoginItemApi {
  setLoginItemSettings(settings: {
    openAtLogin: boolean
    type?: 'mainAppService' | 'agentService' | 'daemonService' | 'loginItemService'
    serviceName?: string
  }): void
}

/**
 * `Grover.app/Contents/Library/LoginItems/Grover.app`, by its bundle id: the release part's
 * (`MESSAGES_PART_ID`), or the build flavour's own (the dev part is
 * `ai.trygrover.desktop.dev.messages`, so the dev app registers that one).
 */
export const partService = (partId: string = MESSAGES_PART_ID) =>
  ({ type: 'loginItemService', serviceName: partId }) as const

export const PART_SERVICE = partService()

export interface LoginItems {
  /** Registers the Messages part; launchd starts it now and at every login. */
  registerPart(): void
  /** Unregisters it: launchd stops it and no longer starts it. */
  unregisterPart(): void
  /** Removes launchd's job for it, which outlives a replaced bundle and fails to spawn. */
  clearPart(): Promise<void>
  /** the app itself opens at login once the person connects this Mac. */
  openAppAtLogin(): void
}

export function loginItems(
  api: LoginItemApi,
  partId: string = MESSAGES_PART_ID,
  removeJob: (label: string) => Promise<void> = removeLaunchdJob,
): LoginItems {
  const service = partService(partId)
  return {
    registerPart: () => api.setLoginItemSettings({ openAtLogin: true, ...service }),
    unregisterPart: () => api.setLoginItemSettings({ openAtLogin: false, ...service }),
    clearPart: () => removeJob(partId),
    openAppAtLogin: () => api.setLoginItemSettings({ openAtLogin: true }),
  }
}
