import { contextBridge, ipcRenderer } from 'electron'
import { CANVAS_PAGE_SEND } from '../contracts/canvas-address'
import {
  buildCanvasApi,
  canvasThreadArg,
  exposesCanvas,
  NO_WEBRTC,
  removeWebRtc,
} from './canvas-preload.rules'

// the canvas tab's own preload, narrower than the app's
// (the app's bridge never reaches a canvas page). It exposes only
// `window.groverCanvas.send`, only in the top frame of a view opened with `--grover-canvas=`.

// The package compiles without the DOM lib; this is the one global the canvas preload reads.
declare const navigator: { readonly userActivation?: { readonly isActive: boolean } }

// no WebRTC in the page's world, before its scripts run.
contextBridge.executeInMainWorld({ func: removeWebRtc, args: [[...NO_WEBRTC]] })

if (exposesCanvas({ threadId: canvasThreadArg(process.argv), isMainFrame: process.isMainFrame })) {
  contextBridge.exposeInMainWorld(
    'groverCanvas',
    buildCanvasApi({
      send: (words) => ipcRenderer.invoke(CANVAS_PAGE_SEND, { words }) as Promise<unknown>,
      active: () => navigator.userActivation?.isActive === true,
    }),
  )
}
