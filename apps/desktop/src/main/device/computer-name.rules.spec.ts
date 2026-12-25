import { computerName } from './computer-name'

// the name this computer is paired and greets Grover with.

const read = (mac: string, host: string) => ({
  mac: () => Promise.resolve(mac),
  host: () => host,
})

describe('the computer’s own name', () => {
  it('a Mac sends the name System Settings shows', async () => {
    await expect(
      computerName('macos', read('Dana’s MacBook Pro\n', 'Danas-MacBook-Pro.local')),
    ).resolves.toBe('Dana’s MacBook Pro')
  })

  it('without it, and on other platforms, the host name without its domain', async () => {
    await expect(computerName('macos', read('', 'studio-mini.local'))).resolves.toBe('studio-mini')
    await expect(computerName('linux', read('ignored', 'den.lan'))).resolves.toBe('den')
  })

  it('a computer with no name keeps the placeholder, and a long one is cut', async () => {
    await expect(computerName('windows', read('', '  '))).resolves.toBe('Grover desktop (windows)')
    await expect(computerName('macos', read('x'.repeat(200), 'h'))).resolves.toHaveLength(80)
  })
})
