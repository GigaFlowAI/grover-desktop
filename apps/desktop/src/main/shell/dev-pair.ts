import { clipboard, dialog, type BaseWindow } from 'electron'
import { currentDevice } from '../device'
import { asGroverLink, BUILD } from './build-flavour'
import { devPairMessage } from './dev-pair.rules'
import type { Log } from './log'

// Developer › Pair with a link from the clipboard (dev
// build only). The person copies the `grover://pair` link from the Connect card; the device
// redeems it against this build's own origin, never the link's host.

export async function pairFromClipboard(window: BaseWindow, log: Log): Promise<void> {
  const device = currentDevice()
  log('dev_pair_clipboard')
  const text = (await clipboard.readText()).trim()
  const result = device ? await device.pair(asGroverLink(text, BUILD.flavour.scheme)) : 'not_ready'
  log(typeof result === 'string' || !result.ok ? 'dev_pair_failed' : 'dev_pair_ok')
  if (window.isDestroyed()) return
  await dialog.showMessageBox(window, { message: devPairMessage(result), buttons: ['OK'] })
}
