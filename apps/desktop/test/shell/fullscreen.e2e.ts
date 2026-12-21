import { expect, test } from '@playwright/test'
import { bundleShell, startFixtures, startShell, waitFor } from './helpers'

// the real shell on the fixture origin, under xvfb: the permission
// the canvas's Full screen needs is allowed to the main view's top frame and to no frame in it.

test('the main view’s top frame may go full screen; the canvas app’s own frame may not', async () => {
  const fixtures = await startFixtures()
  const r = await startShell(
    await bundleShell(),
    { GROVER_DESKTOP_OAUTH_ORIGINS: fixtures.oauth },
    fixtures,
  )
  try {
    const at = (path: string) =>
      waitFor(
        () => r.mainUrl(),
        (u) => u.startsWith(fixtures.grover) && u.endsWith(path),
      )
    await at('/')
    await r.inMain(`location.href = '/canvas-game'`)
    await at('/canvas-game')
    const top = await r.inMain<boolean>(
      `document.documentElement.requestFullscreen().then(() => document.fullscreenElement === document.documentElement)`,
    )
    expect(top).toBe(true)
    await r.inMain(`document.exitFullscreen()`)
    expect(await r.inMain<boolean>(`document.fullscreenElement === null`)).toBe(true)
    // Run in the app's frame itself, from the main process.
    const framed = await r.app.evaluate(() => {
      const { handle } = (globalThis as unknown as { __shell: { handle: MainHandle } }).__shell
      const frame = handle.view.webContents.mainFrame.frames[0]
      return frame?.executeJavaScript(
        "document.documentElement.requestFullscreen().then(() => 'full', () => 'refused')",
        true,
      ) as Promise<string> | undefined
    })
    expect(framed).toBe('refused')
  } finally {
    await r.close()
    await fixtures.close()
  }
})

interface MainHandle {
  view: {
    webContents: {
      mainFrame: {
        frames: { executeJavaScript(code: string, gesture: boolean): Promise<unknown> }[]
      }
    }
  }
}
