import { mainPermissionAllowed } from './permissions.rules'

const O = 'https://app.example.test'
const ask = (permission: string, requestingUrl = `${O}/x`, isMainView = true) => ({
  permission,
  requestingUrl,
  isMainView,
})

describe('permissions of the main view', () => {
  it('notifications and media for the Grover origin', () => {
    expect(mainPermissionAllowed(ask('notifications'), O)).toBe(true)
    expect(mainPermissionAllowed(ask('media'), O)).toBe(true)
  })

  it('pointer lock for pages on the Grover origin (the canvas frame is one), no other site or contents', () => {
    const canvas = `${O}/api/v1/canvas-apps/abc/v/token/`
    // What Electron reports for the canvas's sandboxed frame: its address, not its opaque origin.
    expect(mainPermissionAllowed({ ...ask('pointerLock', canvas), isMainFrame: false }, O)).toBe(
      true,
    )
    expect(mainPermissionAllowed(ask('pointerLock', 'https://evil.test/game'), O)).toBe(false)
    expect(mainPermissionAllowed(ask('pointerLock', 'null'), O)).toBe(false)
    expect(mainPermissionAllowed(ask('pointerLock', canvas, false), O)).toBe(false)
  })

  it('everything else is denied, as is any other origin or any other contents', () => {
    for (const p of [
      'geolocation',
      'clipboard-read',
      'deprecated-sync-clipboard-read',
      'midi',
      'openExternal',
      'hid',
      'usb',
      'display-capture',
    ])
      expect(mainPermissionAllowed(ask(p), O)).toBe(false)
    expect(mainPermissionAllowed(ask('media', 'https://evil.test/'), O)).toBe(false)
    expect(mainPermissionAllowed(ask('media', 'file:///offline.html'), O)).toBe(false)
    expect(mainPermissionAllowed(ask('media', 'nonsense'), O)).toBe(false)
    expect(mainPermissionAllowed(ask('notifications', `${O}/x`, false), O)).toBe(false)
  })

  it('a copy button may write the clipboard, only from Grover’s own page: no frame, site, tab or unknown frame', () => {
    const write = (o: Partial<Parameters<typeof mainPermissionAllowed>[0]> = {}) =>
      mainPermissionAllowed({ ...ask('clipboard-sanitized-write'), isMainFrame: true, ...o }, O)
    expect(write()).toBe(true)
    // The canvas app's frame has an address on Grover's origin, but runs someone's own code.
    expect(
      write({ isMainFrame: false, requestingUrl: `${O}/api/v1/canvas-apps/abc/v/token/` }),
    ).toBe(false)
    expect(write({ isMainView: false })).toBe(false)
    expect(write({ requestingUrl: 'https://evil.test/' })).toBe(false)
    expect(mainPermissionAllowed(ask('clipboard-sanitized-write'), O)).toBe(false)
  })

  it('reading the clipboard stays refused, from the top frame too', () => {
    for (const p of ['clipboard-read', 'deprecated-sync-clipboard-read'])
      expect(mainPermissionAllowed({ ...ask(p), isMainFrame: true }, O)).toBe(false)
  })

  it('fullscreen only from the main view’s top frame on the Grover origin', () => {
    const full = (o: Partial<Parameters<typeof mainPermissionAllowed>[0]> = {}) =>
      mainPermissionAllowed({ ...ask('fullscreen'), isMainFrame: true, ...o }, O)
    expect(full()).toBe(true)
    expect(full({ isMainFrame: false })).toBe(false)
    expect(full({ isMainView: false })).toBe(false)
    expect(full({ requestingUrl: 'https://evil.test/' })).toBe(false)
    expect(mainPermissionAllowed(ask('fullscreen'), O)).toBe(false)
  })
})
