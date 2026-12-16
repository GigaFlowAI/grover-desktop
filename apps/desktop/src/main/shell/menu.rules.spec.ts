import type { MenuItemConstructorOptions } from 'electron'
import { menuTemplate, type MenuActions } from './menu.rules'
import { devPairMessage } from './dev-pair.rules'

const actions: MenuActions = {
  reload: jest.fn(),
  back: jest.fn(),
  forward: jest.fn(),
  zoomIn: jest.fn(),
  zoomOut: jest.fn(),
  zoomReset: jest.fn(),
  devTools: jest.fn(),
}
const labels = (items: MenuItemConstructorOptions[]): string[] =>
  items.flatMap((i) => [i.label ?? '', ...(Array.isArray(i.submenu) ? labels(i.submenu) : [])])

describe('menu', () => {
  it('Reload, Back, Forward, Zoom and the version', () => {
    const l = labels(
      menuTemplate({ isPackaged: true, version: '1.2.3', platform: 'linux', actions }),
    )
    for (const want of [
      'Reload',
      'Back',
      'Forward',
      'Zoom In',
      'Zoom Out',
      'Actual Size',
      'Grover 1.2.3',
    ])
      expect(l).toContain(want)
  })

  it('Developer Tools only when the app is not packaged', () => {
    const has = (isPackaged: boolean, platform: 'darwin' | 'win32' | 'linux'): boolean =>
      labels(menuTemplate({ isPackaged, version: '1.0.0', platform, actions })).includes(
        'Developer Tools',
      )
    expect(has(true, 'darwin')).toBe(false)
    expect(has(true, 'win32')).toBe(false)
    expect(has(false, 'linux')).toBe(true)
  })

  it('an item acts on the main view, never through a role that wants a BrowserWindow', () => {
    const view = menuTemplate({
      isPackaged: false,
      version: '1.0.0',
      platform: 'linux',
      actions,
    }).find((m) => m.label === 'View')
    const items = (view?.submenu ?? []) as MenuItemConstructorOptions[]
    expect(
      items
        .filter((i) => i.label)
        .every((i) => i.role === undefined && typeof i.click === 'function'),
    ).toBe(true)
  })
})

describe('the dev build has a Developer menu; a release build never does', () => {
  const pairFromClipboard = jest.fn()
  const developer = (devBuild: boolean | undefined): MenuItemConstructorOptions | undefined =>
    menuTemplate({
      isPackaged: true,
      version: '0.1.0',
      platform: 'darwin',
      actions: { ...actions, pairFromClipboard },
      ...(devBuild === undefined ? {} : { devBuild }),
    }).find((m) => m.label === 'Developer')

  it('pairing from the clipboard and the Developer Tools, in a packaged dev build', () => {
    const items = (developer(true)?.submenu ?? []) as MenuItemConstructorOptions[]
    expect(labels(items)).toEqual(['Pair with a Link from the Clipboard', '', 'Developer Tools'])
    ;(items[0]?.click as () => void)()
    expect(pairFromClipboard).toHaveBeenCalledTimes(1)
  })

  it('Developer › Turn on Texts runs the setup@1 call where texts exist, and reads Turn off once on', () => {
    const toggle = jest.fn()
    const dev = (texts: MenuActions['texts']) =>
      (menuTemplate({
        isPackaged: true,
        version: '0.1.0',
        platform: 'darwin',
        devBuild: true,
        actions: { ...actions, pairFromClipboard, ...(texts ? { texts } : {}) },
      }).find((m) => m.label === 'Developer')?.submenu ?? []) as MenuItemConstructorOptions[]
    const off = dev({ on: false, toggle })
    expect(labels(off)).toEqual([
      'Pair with a Link from the Clipboard',
      'Turn on Texts',
      '',
      'Developer Tools',
    ])
    ;(off[1]?.click as () => void)()
    expect(toggle).toHaveBeenCalledTimes(1)
    expect(labels(dev({ on: true, toggle }))).toContain('Turn off Texts')
    // no texts provider (Windows, Linux), no item.
    expect(labels(dev(undefined))).not.toContain('Turn on Texts')
  })

  it('no Developer menu in a release build', () => {
    expect(developer(false)).toBeUndefined()
    expect(developer(undefined)).toBeUndefined()
  })
})

describe('the dev pairing dialog', () => {
  it('each outcome has its words, and none shows the link', () => {
    expect(devPairMessage({ ok: true, deviceId: 'd1' })).toBe('This Mac is connected to Grover.')
    expect(devPairMessage('not_ready')).toMatch(/still starting/)
    for (const why of ['invalid_link', 'already_used', 'refused', 'failed'] as const)
      expect(devPairMessage({ ok: false, why })).toMatch(/\.$/)
    expect(devPairMessage({ ok: false, why: 'failed' })).toMatch(/local dev is running/)
  })
})
