import type {
  BackgroundState,
  PermissionState,
  SetupResult,
  TextsProblem,
  TextsSetupStatus,
} from '@grover/device-protocol'

// turning texts on, pausing them and
// checking Automation, as `setup@1` asks, over the Messages part's control socket. The control
// client itself (the socket, the peer check, login-item registration, child pairing) is the macOS
// provider's (`capabilities/macos/`), which the macOS provider adapts to the port below
// (`messagesControlOf`); this file only needs the port, so it runs in a plain Node spec. Only
// states and permissions cross it, never a message, chat name or handle.

/** What the Messages part reports on its control socket (its `status`), as setup reads it. */
export interface PartStatus {
  /** Registered as a login item (texts turned on). */
  readonly enabled: boolean
  /** Its control socket answers. */
  readonly running: boolean
  readonly paused: boolean
  readonly fullDiskAccess: PermissionState
  readonly automation: PermissionState
  readonly background: BackgroundState
  /** it sees that the app (not it) was granted Full Disk Access too. */
  readonly extraGrant: boolean
  /** It should be running and didn't answer, however often it was registered again. */
  readonly failed: boolean
  /** Why texts that are on aren't running, when the provider can tell. */
  readonly problem?: TextsProblem
}

/** The Messages part's control port: texts, through the macOS provider. */
export interface MessagesControl {
  status(): Promise<PartStatus>
  /** Registers the part and pairs it as this computer's texts device (its own dialog). */
  enable(): Promise<
    'ok' | 'declined' | 'refused' | 'not_paired' | 'unavailable' | 'part_not_started' | 'failed'
  >
  /** Unregisters the part and tells it to forget its pairing. */
  disable(): Promise<void>
  /** The commands the part takes as they are. */
  send(command: 'pause' | 'resume' | 'show_exclusions' | 'check_automation'): Promise<void>
}

/** A build with no Messages part (a dev build without one). */
export const noMessagesPart: MessagesControl = {
  status: () =>
    Promise.resolve({
      enabled: false,
      running: false,
      paused: false,
      fullDiskAccess: 'unknown',
      automation: 'unknown',
      background: 'unknown',
      extraGrant: false,
      failed: false,
    }),
  enable: () => Promise.resolve('unavailable'),
  disable: () => Promise.resolve(),
  send: () => Promise.resolve(),
}

/** The texts half of setup status, from the part's own report (the known fields only). */
export function textsStatusOf(p: PartStatus): TextsSetupStatus {
  return {
    state: !p.enabled ? 'off' : p.running ? 'on' : p.failed ? 'failed' : 'starting',
    paused: p.paused,
    permissions: { full_disk_access: p.fullDiskAccess, automation_messages: p.automation },
    background: p.background,
    extraGrant: p.extraGrant,
    ...(p.enabled && !p.running && p.problem ? { problem: p.problem } : {}),
  }
}

export interface TextsControl {
  status(): Promise<TextsSetupStatus>
  enable(): Promise<SetupResult>
  disable(): Promise<void>
  pause(on: boolean): Promise<void>
  showExclusions(): Promise<void>
  checkAutomation(): Promise<void>
}

export function createTextsControl(control: MessagesControl): TextsControl {
  // A command for a part that isn't running would wait on a socket nobody answers: skip it.
  const whileRunning = async (
    command: 'pause' | 'resume' | 'show_exclusions' | 'check_automation',
  ): Promise<void> => {
    if ((await control.status()).running) await control.send(command)
  }
  return {
    status: async () => textsStatusOf(await control.status()),
    async enable() {
      const r = await control.enable()
      return r === 'ok' ? { ok: true } : { ok: false, why: r }
    },
    disable: () => control.disable(),
    pause: (on) => whileRunning(on ? 'pause' : 'resume'),
    showExclusions: () => whileRunning('show_exclusions'),
    // the part sends Messages one harmless Apple Event (its name), so macOS raises the
    // Automation prompt now, with the step on screen, instead of on the first real send. Asked
    // once per press; once granted it asks nothing.
    async checkAutomation() {
      const s = await control.status()
      if (!s.running || s.automation === 'granted') return
      await control.send('check_automation')
    },
  }
}
