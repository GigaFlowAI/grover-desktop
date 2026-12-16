import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// hosting Grover's view adds no UI, no agent and no listener
// to the desktop. Its files open no window, show no view (its pages stay parked like any tab), add
// no IPC or bridge method, start no server, and run no model: they answer the cloud's calls only.
// Two pure parts the shell exposes (`activity.ts` and `profile-bridge.ts`) hold no
// IPC of their own either.

const DIR = __dirname
const sources = readdirSync(DIR)
  .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts') && f !== 'testing.ts')
  .map((f) => ({ f, text: readFileSync(join(DIR, f), 'utf8') }))

describe('no UI, no agent, no listener', () => {
  it('the view host’s files are there to read', () => {
    expect(sources.map((s) => s.f).sort()).toEqual(
      [
        'activity.ts',
        'cookies.ts',
        'electron-cookies.ts',
        'host.ts',
        'index.ts',
        'profile-bridge.ts',
        'snapshot.ts',
        'work-tabs.ts',
      ].sort(),
    )
  })

  it.each([
    ['a window or view', /\b(BrowserWindow|WebContentsView|BrowserView|addChildView)\b/],
    ['IPC or the bridge', /\b(ipcMain|ipcRenderer|contextBridge|groverDesktop)\b/],
    ['a server or a port', /\b(createServer|\.listen\(|net\.|http\.|WebSocketServer)\b/],
    ['a model or an agent', /\b(anthropic|openai|fire(?:works)|completion|messages\.create)\b/i],
    ['a notification or menu', /\b(Notification|Menu|Tray|dialog)\b/],
  ])('none adds %s', (_what, pattern) => {
    for (const { f, text } of sources) expect([f, pattern.test(text)]).toEqual([f, false])
  })

  it('the host never shows or hides a page (only the work tabs’ port passes those on)', () => {
    for (const { f, text } of sources.filter((s) => s.f !== 'work-tabs.ts'))
      expect([f, /\.(show|hide)\(/.test(text)]).toEqual([f, false])
  })

  it('only the cookie port loads Electron, and only its session cookies', () => {
    for (const { f, text } of sources) {
      const loads = /require\('electron'\)|from 'electron'/.test(text)
      expect([f, loads]).toEqual([f, f === 'electron-cookies.ts'])
    }
    const port = sources.find((s) => s.f === 'electron-cookies.ts')?.text ?? ''
    expect(port).toMatch(/session\.fromPartition/)
  })
})
