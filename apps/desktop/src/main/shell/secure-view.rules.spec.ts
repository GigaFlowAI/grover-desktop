import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { baselinePrefs } from './secure-view.rules'

describe('every view has the baseline', () => {
  it('contextIsolation, sandbox, no node, webSecurity, no insecure content, no webview', () => {
    expect(baselinePrefs({ partition: 'persist:x' })).toMatchObject({
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      nodeIntegrationInWorker: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      partition: 'persist:x',
    })
  })

  it('a caller cannot loosen it: the options carry no preference', () => {
    const prefs = baselinePrefs({
      partition: 'p',
      preload: '/a/preload.js',
      additionalArguments: ['--a=1'],
    })
    expect(prefs.preload).toBe('/a/preload.js')
    expect(prefs.additionalArguments).toEqual(['--a=1'])
    expect(prefs.sandbox).toBe(true)
    expect(baselinePrefs({ partition: 'p' }).preload).toBeUndefined()
  })

  it('only a view that asks keeps its page from taking the keyboard as it loads', () => {
    expect(baselinePrefs({ partition: 'p', focusOnNavigation: false }).focusOnNavigation).toBe(
      false,
    )
    // The app's own view and the browser tabs keep Electron's default.
    expect(baselinePrefs({ partition: 'p' })).not.toHaveProperty('focusOnNavigation')
  })

  it('no file builds a view or a window by hand; secureView() is the one place', () => {
    const own = join(__dirname, '..') // src/main: the shell and (later) tabs/, device/
    const walk = (dir: string): string[] =>
      readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)],
      )
    const sources = walk(own).filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
    for (const f of sources) {
      if (f.endsWith('secure-view.ts')) continue
      const text = readFileSync(f, 'utf8')
      expect({
        f,
        text: /new\s+(WebContentsView|BrowserView|BrowserWindow)\b|webPreferences/.test(text),
      }).toEqual({ f, text: false })
    }
    expect(readFileSync(join(__dirname, 'secure-view.ts'), 'utf8')).toContain('baselinePrefs(o)')
  })
})
