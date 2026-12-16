import type { MenuItemConstructorOptions } from 'electron'

// the menu. Reload, Back, Forward, Zoom and the app version;
// Developer Tools only when the app is not packaged. Every item acts on the main view through
// `actions` (a role would reach for a `BrowserWindow`, and the shell uses a `BaseWindow`).
// a dev build (`devBuild`) adds a Developer menu: pairing with a link from the
// clipboard, Turn on Texts (the `setup@1` calls, on a Mac) and the Developer Tools. A
// release build never has it; there the web's texts steps turn texts on.

export interface MenuActions {
  reload: () => void
  back: () => void
  forward: () => void
  zoomIn: () => void
  zoomOut: () => void
  zoomReset: () => void
  devTools: () => void
  /** dev build only. */
  pairFromClipboard?: () => void
  /** dev build only, and only where a provider brings texts. */
  texts?: { readonly on: boolean; readonly toggle: () => void }
}

/** An item a capability provider adds (Pause Texts, Chats Grover Never Reads…). */
export interface ExtraItem {
  readonly id: string
  readonly label: string
  readonly enabled?: boolean
  readonly click: () => void
}

export interface MenuInput {
  readonly isPackaged: boolean
  readonly version: string
  /** From `platform.ts`, the one platform check. */
  readonly platform: 'darwin' | 'win32' | 'linux'
  readonly actions: MenuActions
  /** The providers' items; on macOS under Grover, elsewhere under Help. */
  readonly extra?: readonly ExtraItem[]
  /** the dev flavour (`Grover (Dev)`); never set in a release build. */
  readonly devBuild?: boolean
}

export function menuTemplate(i: MenuInput): MenuItemConstructorOptions[] {
  const a = i.actions
  const mac = i.platform === 'darwin'
  const view: MenuItemConstructorOptions[] = [
    { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: a.reload },
    { label: 'Back', accelerator: mac ? 'Cmd+[' : 'Alt+Left', click: a.back },
    { label: 'Forward', accelerator: mac ? 'Cmd+]' : 'Alt+Right', click: a.forward },
    { type: 'separator' },
    { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', click: a.zoomIn },
    { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: a.zoomOut },
    { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: a.zoomReset },
  ]
  if (!i.isPackaged) {
    view.push(
      { type: 'separator' },
      { label: 'Developer Tools', accelerator: 'CmdOrCtrl+Alt+I', click: a.devTools },
    )
  }
  const extra: MenuItemConstructorOptions[] = (i.extra ?? []).map((e) => ({
    id: e.id,
    label: e.label,
    enabled: e.enabled ?? true,
    click: e.click,
  }))
  const extraBlock: MenuItemConstructorOptions[] =
    extra.length > 0 ? [{ type: 'separator' }, ...extra] : []
  const template: MenuItemConstructorOptions[] = []
  if (mac) {
    template.push({
      label: 'Grover',
      submenu: [
        { label: `About Grover ${i.version}`, enabled: false },
        ...extraBlock,
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    })
  }
  template.push(
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    { label: 'View', submenu: view },
    ...(i.devBuild ? [developerMenu(a)] : []),
    {
      label: 'Help',
      submenu: [
        { label: `Grover ${i.version}`, enabled: false },
        ...(mac ? [] : extraBlock),
        ...(mac ? [] : [{ type: 'separator' as const }, { role: 'quit' as const }]),
      ],
    },
  )
  return template
}

/** the dev build's Developer menu. */
function developerMenu(a: MenuActions): MenuItemConstructorOptions {
  return {
    label: 'Developer',
    submenu: [
      {
        label: 'Pair with a Link from the Clipboard',
        enabled: !!a.pairFromClipboard,
        click: () => a.pairFromClipboard?.(),
      },
      ...(a.texts
        ? [{ label: a.texts.on ? 'Turn off Texts' : 'Turn on Texts', click: a.texts.toggle }]
        : []),
      { type: 'separator' },
      { label: 'Developer Tools', accelerator: 'CmdOrCtrl+Alt+I', click: a.devTools },
    ],
  }
}
