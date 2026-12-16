import { expect, test } from '@playwright/test'
import { launchApp } from './launch'

// the harness starts Electron under xvfb, sees one window, closes it and the app quits.
test('smoke: opens and closes an empty window', async () => {
  const app = await launchApp()
  const exited = new Promise<void>((resolve) => app.process().once('exit', () => resolve()))

  await expect
    .poll(() => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length))
    .toBe(1)

  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().forEach((w) => w.close()))
  await exited
})
