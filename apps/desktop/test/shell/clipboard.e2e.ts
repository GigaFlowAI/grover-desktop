import { expect, test } from '@playwright/test'
import { bundleShell, startFixtures, startShell, waitFor } from './helpers'

// the real shell, with the Mac app's own permission rules, on the fixture origin: a copy
// button on Grover's own page puts its text on the clipboard; reading the clipboard is refused, and
// so is a write from a frame inside the page.

test('a copy button writes the clipboard; reading it, or writing from a frame, is refused', async () => {
  const fixtures = await startFixtures()
  const r = await startShell(await bundleShell(), {}, fixtures)
  const onClipboard = () => r.app.evaluate(({ clipboard }) => clipboard.readText())
  try {
    await waitFor(
      () => r.mainUrl(),
      (u) => u.startsWith(fixtures.grover),
    )
    await r.inMain(`location.href = '/copy'`)
    await waitFor(
      () => r.inMain<string>(`document.readyState + location.pathname`).catch(() => ''),
      (s) => s === 'complete/copy',
    )
    await r.app.evaluate(async ({ BaseWindow, clipboard }) => {
      await clipboard.writeText('what was there before')
      BaseWindow.getAllWindows()[0]?.focus()
      const { handle } = (
        globalThis as unknown as { __shell: { handle: { view: Electron.WebContentsView } } }
      ).__shell
      handle.view.webContents.focus()
    })
    // Chromium refuses the clipboard to a page without focus.
    expect(await waitFor(() => r.inMain<boolean>('document.hasFocus()'), Boolean)).toBe(true)

    // A frame first, on Grover's own origin with the write delegated to it: only the rule refuses it.
    const framed = await r.app.evaluate(() => {
      const { handle } = (
        globalThis as unknown as { __shell: { handle: { view: Electron.WebContentsView } } }
      ).__shell
      const frame = handle.view.webContents.mainFrame.frames[0]
      if (!frame) return 'no frame'
      return frame.executeJavaScript(
        "window.focus(); navigator.clipboard.writeText('from a frame').then(() => 'written', (e) => e.name)",
        true,
      ) as Promise<string>
    })
    expect(framed).toBe('NotAllowedError')
    expect(await onClipboard()).toBe('what was there before')

    // The button itself, clicked as a person does.
    await r.inMain('window.focus()')
    const at = await r.inMain<{ x: number; y: number }>(
      `(() => { const b = document.getElementById('copy').getBoundingClientRect(); return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) } })()`,
    )
    await r.app.evaluate((_e, p) => {
      const { handle } = (
        globalThis as unknown as { __shell: { handle: { view: Electron.WebContentsView } } }
      ).__shell
      for (const type of ['mouseDown', 'mouseUp'] as const)
        handle.view.webContents.sendInputEvent({ type, ...p, button: 'left', clickCount: 1 })
    }, at)
    const said = () => r.inMain<string>(`document.getElementById('said').textContent`)
    expect(await waitFor(said, (s) => s !== '', 5_000)).toBe('Copied')
    expect(await onClipboard()).toBe('p_e2e_person')

    expect(
      await r.inMain<string>(
        `navigator.clipboard.readText().then((t) => 'read ' + t, (e) => e.name)`,
      ),
    ).toBe('NotAllowedError')
  } finally {
    await r.close()
    await fixtures.close()
  }
})
