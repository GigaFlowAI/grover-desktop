import { expect, test } from '@playwright/test'
import { bundleShell, startFixtures, startShell, waitFor, type Running } from './helpers'
import type { Fixtures } from '../fixtures/server'

// a chat's canvas app framed in the main view, on the real shell: a game
// there may lock the pointer (the main view's permission rule and the frame's sandbox both allow it).
let fixtures: Fixtures
let running: Running | null = null

test.afterAll(async () => {
  await running?.close()
  await fixtures.close()
})

test('a game in the canvas frame may lock the pointer', async () => {
  const mainJs = await bundleShell()
  fixtures = await startFixtures()
  const r = (running = await startShell(mainJs, {}, fixtures))
  await waitFor(
    () => r.mainUrl(),
    (u) => u.startsWith(fixtures.grover),
  )
  await r.inMain(`location.href = '/canvas-game'`)
  const inCanvas = (code: string): Promise<string> =>
    r.app.evaluate(({ webContents }, c) => {
      const frame = webContents
        .getAllWebContents()
        .flatMap((w) => w.mainFrame.framesInSubtree)
        .find((f) => f.url.endsWith('/api/v1/canvas-apps/e2e/'))
      // `true`: as if the person had clicked, which pointer lock needs.
      return frame ? (frame.executeJavaScript(c, true) as Promise<string>) : 'no frame'
    }, code)
  await waitFor(
    () => inCanvas('typeof lock').catch(() => ''),
    (t) => t === 'function',
  )
  await r.app.evaluate(({ BaseWindow, webContents }) => {
    BaseWindow.getAllWindows()[0]?.focus()
    webContents
      .getAllWebContents()
      .find((w) => w.getURL().endsWith('/canvas-game'))
      ?.focus()
  })
  // Chromium refuses the lock to a page without focus.
  expect(await waitFor(() => r.inMain<boolean>('document.hasFocus()'), Boolean)).toBe(true)
  expect(await inCanvas('self.origin')).toBe('null')
  expect(await inCanvas('lock()')).toBe('locked')
})
