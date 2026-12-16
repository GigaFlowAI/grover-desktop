// a preload that lets a spec call any channel from a view that is not the
// main view, to prove the main process refuses it. Never part of the app.
const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('probe', {
  invoke: (channel, args) => ipcRenderer.invoke(channel, args),
})
