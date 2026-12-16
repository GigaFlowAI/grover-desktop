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

  it('everything else is denied, as is any other origin or any other contents', () => {
    for (const p of [
      'geolocation',
      'clipboard-read',
      'midi',
      'openExternal',
      'fullscreen',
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
})
