import { BaseWindow, screen, type WebContentsView } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { MAIN_PARTITION } from './secure-view.rules'
import { secureView } from './secure-view'
import { preloadPath } from './paths'
import {
  WINDOW_STATE_FILE,
  initialState,
  parseWindowState,
  type WindowState,
} from './window-state.rules'

// the one window and its main view, which fills
// the content area. The view has the preload (it exposes the bridge only on the Grover origin) and
// the partition `persist:grover-app`.

export interface MainWindow {
  readonly window: BaseWindow
  readonly view: WebContentsView
}

function readState(dir: string): WindowState | null {
  try {
    return parseWindowState(readFileSync(join(dir, WINDOW_STATE_FILE), 'utf8'))
  } catch {
    return null
  }
}

export function createMainWindow(o: {
  userData: string
  origin: string
  version: string
  /** the setup areas the loaded providers bring, for the preload. */
  setupAreas: readonly string[]
}): MainWindow {
  const areas = screen.getAllDisplays().map((d) => d.workArea)
  const state = initialState(readState(o.userData), areas)
  const window = new BaseWindow({
    width: state.width,
    height: state.height,
    ...(state.x === undefined || state.y === undefined ? {} : { x: state.x, y: state.y }),
    title: 'Grover',
    show: false,
  })
  const view = secureView({
    partition: MAIN_PARTITION,
    preload: preloadPath(),
    additionalArguments: [
      `--grover-origin=${o.origin}`,
      `--grover-shell=${o.version}`,
      `--grover-setup=${o.setupAreas.join(',')}`,
    ],
  })
  window.contentView.addChildView(view)
  const fit = (): void => {
    const b = window.getContentBounds()
    view.setBounds({ x: 0, y: 0, width: b.width, height: b.height })
  }
  fit()
  window.on('resize', fit)
  if (state.maximized) window.maximize()

  let timer: NodeJS.Timeout | null = null
  const save = (): void => {
    timer = null
    if (window.isDestroyed()) return
    const b = window.isMaximized() ? window.getNormalBounds() : window.getBounds()
    const next: WindowState = {
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
      maximized: window.isMaximized(),
    }
    try {
      writeFileSync(join(o.userData, WINDOW_STATE_FILE), JSON.stringify(next))
    } catch {
      // a window state that cannot be saved is not worth a crash
    }
  }
  const later = (): void => {
    timer ??= setTimeout(save, 400)
  }
  window.on('resize', later)
  window.on('move', later)
  window.on('close', () => {
    if (timer) clearTimeout(timer)
    save()
  })
  window.show()
  return { window, view }
}
