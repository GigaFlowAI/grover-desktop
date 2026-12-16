import { contextBridge, ipcRenderer } from 'electron'
import { callChannel } from '../contracts/ipc'
import { OFFLINE_PAGE, OFFLINE_RETRY, offlineRetrySchema } from '../main/shell/offline-channel'
import { currentPlatform, nodePlatformName } from '../platform'
import { buildApi, exposesBridge, parseSetupAreas } from './api'

// the one preload, on the main view only. On the Grover origin
// it exposes `window.groverDesktop`; on the local offline page it exposes `groverOffline.retry`;
// anywhere else (an OAuth page the main view passes through) it exposes nothing.

// The package compiles without the DOM lib; this is the one global the preload reads.
declare const location: {
  readonly origin: string
  readonly protocol: string
  readonly pathname: string
}

const arg = (name: string): string | null => {
  const prefix = `--${name}=`
  const a = process.argv.find((x) => x.startsWith(prefix))
  return a ? a.slice(prefix.length) : null
}

if (
  exposesBridge({
    locationOrigin: location.origin,
    groverOrigin: arg('grover-origin'),
    isMainFrame: process.isMainFrame,
  })
) {
  // the one platform check, here too (the preload is bundled with it).
  const platform = nodePlatformName(currentPlatform())
  contextBridge.exposeInMainWorld(
    'groverDesktop',
    buildApi(
      {
        invoke: (channel, raw) => ipcRenderer.invoke(channel, raw) as Promise<unknown>,
        subscribe(channel, fn) {
          const listener = (_e: unknown, payload: unknown): void => fn(payload)
          ipcRenderer.on(channel, listener)
          return () => void ipcRenderer.removeListener(channel, listener)
        },
      },
      {
        shell: arg('grover-shell') ?? '0.0.0',
        platform,
        setupAreas: parseSetupAreas(arg('grover-setup')),
      },
    ),
  )
} else if (
  process.isMainFrame &&
  location.protocol === 'file:' &&
  location.pathname.endsWith(`/${OFFLINE_PAGE}`)
) {
  contextBridge.exposeInMainWorld('groverOffline', {
    retry: () =>
      callChannel(
        (c, raw) => ipcRenderer.invoke(c, raw) as Promise<unknown>,
        OFFLINE_RETRY,
        offlineRetrySchema,
        undefined,
      ).then(() => undefined),
  })
}
