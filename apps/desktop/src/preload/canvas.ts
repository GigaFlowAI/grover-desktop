import { contextBridge, ipcRenderer } from 'electron'
import { CANVAS_PAGE_SEND } from '../contracts/canvas-address'
import {
  buildCanvasHost,
  canvasThreadArg,
  exposesCanvas,
  NO_WEBRTC,
  removeWebRtc,
} from './canvas-preload.rules'

// the canvas tab's own preload, narrower than
// the app's (the app's bridge never reaches a canvas page). It exposes only
// `window.groverCanvasHost.post`, the transport the served shim's `groverCanvas.send` uses
// only in the top frame of a view opened with `--grover-canvas=`.

// The package compiles without the DOM lib; this is the one global the canvas preload reads.
declare const navigator: { readonly userActivation?: { readonly isActive: boolean } }

// no WebRTC in the page's world, before its scripts run.
contextBridge.executeInMainWorld({ func: removeWebRtc, args: [[...NO_WEBRTC]] })

if (exposesCanvas({ threadId: canvasThreadArg(process.argv), isMainFrame: process.isMainFrame })) {
  contextBridge.exposeInMainWorld(
    'groverCanvasHost',
    buildCanvasHost({
      send: (msg) => ipcRenderer.invoke(CANVAS_PAGE_SEND, msg) as Promise<unknown>,
      active: () => navigator.userActivation?.isActive === true,
    }),
  )
}
