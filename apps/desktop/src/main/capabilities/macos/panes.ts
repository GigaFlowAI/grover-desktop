import type { SetupPane } from '@grover/device-protocol'

// the System Settings panes `openSettings` opens on
// macOS. Fixed here: the page names a pane from the protocol's enum and never passes a URL.

export const PANE_URLS: Readonly<Record<SetupPane, string>> = {
  full_disk_access: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles',
  automation: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Automation',
  login_items: 'x-apple.systempreferences:com.apple.LoginItems-Settings.extension',
  // Screen Recording, for `screen@1`.
  screen_recording: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
}
