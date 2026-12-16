// the smallest Electron main process, for the smoke spec: one
// empty window, and the app quits when it closes. The shell's real main replaces it in its own specs
// (`launchApp({ main: <bundled index.js> })`).
const { app, BaseWindow } = require('electron')

app.whenReady().then(() => {
  new BaseWindow({ width: 800, height: 600, title: 'Grover' })
})
app.on('window-all-closed', () => app.quit())
