import { createTokens, RefusedError } from './tokens'
import { TEST_USER_AGENT, memorySecrets, rig, type Rig } from './testing'
import { safeStorageSecret, type FilesLike, type SafeStorageLike } from './safe-store'

let r: Rig | undefined
afterEach(async () => {
  await r?.close()
  r = undefined
})

function files() {
  const store = new Map<string, Buffer>()
  const f: FilesLike = {
    readFile: (p) =>
      store.has(p) ? Promise.resolve(store.get(p) as Buffer) : Promise.reject(new Error('ENOENT')),
    writeFile: (p, d) => (store.set(p, d), Promise.resolve()),
    rm: (p) => (store.delete(p), Promise.resolve()),
  }
  return { f, store }
}
const safe = (available = true): SafeStorageLike => ({
  isEncryptionAvailable: () => available,
  encryptString: (s) => Buffer.from(`enc:${Buffer.from(s).toString('base64')}`),
  decryptString: (b) => Buffer.from(b.toString().replace('enc:', ''), 'base64').toString(),
})

describe('the refresh token is only in safeStorage', () => {
  it('what is written to disk is ciphertext, not the token', async () => {
    const { f, store } = files()
    const s = safeStorageSecret(safe(), f, '/x/device.bin')
    await s.set(JSON.stringify({ deviceId: 'd', refreshToken: 'refresh-secret' }))
    expect(store.get('/x/device.bin')?.toString()).not.toContain('refresh-secret')
    expect(await s.get()).toContain('refresh-secret')
  })

  it('when the OS cannot encrypt nothing is written and pairing fails', async () => {
    const { f, store } = files()
    const s = safeStorageSecret(safe(false), f, '/x/device.bin')
    await expect(s.set('x')).rejects.toThrow('key store')
    expect(store.size).toBe(0)
  })

  it('a Linux box with only the plain-text backend writes nothing', async () => {
    const { f, store } = files()
    const plain = { ...safe(), getSelectedStorageBackend: () => 'basic_text' }
    await expect(safeStorageSecret(plain, f, '/x/device.bin').set('x')).rejects.toThrow('key store')
    expect(store.size).toBe(0)
    const keyring = { ...safe(), getSelectedStorageBackend: () => 'gnome_libsecret' }
    await safeStorageSecret(keyring, f, '/x/device.bin').set('x')
    expect(store.size).toBe(1)
  })

  it('a refused refresh clears the token, says reconnect and stops answering', async () => {
    r = await rig()
    await r.pair()
    r.api.endDevice()
    r.api.expireAccess()
    const states: string[] = []
    r.device.onState((s) => states.push(s))
    r.socket.drop()
    await new Promise((res) => setTimeout(res, 300))
    expect(states).toContain('reconnect')
    expect(r.device.state()).toBe('reconnect')
    expect(r.secrets.value).toBeNull()
    expect(r.socket.connected()).toBe(false) // it does not redial
    expect(r.device.status().paired).toBe(false)
  })

  it('concurrent refreshes make one request (a token used twice ends the device)', async () => {
    const secrets = memorySecrets()
    await secrets.set(JSON.stringify({ deviceId: 'd', refreshToken: 'r1' }))
    let calls = 0
    const t = createTokens({
      secrets,
      log: () => undefined,
      apiBase: 'http://x/api/v1',
      userAgent: TEST_USER_AGENT,
      fetch: async () => {
        calls++
        await new Promise((res) => setTimeout(res, 20))
        return {
          status: 200,
          json: () =>
            Promise.resolve({
              accessToken: 'a2',
              accessExpiresAt: new Date(Date.now() + 600_000).toISOString(),
              refreshToken: 'r2',
            }),
        }
      },
    })
    await t.load()
    const all = await Promise.all([t.accessToken(), t.accessToken(), t.accessToken()])
    expect(all).toEqual(['a2', 'a2', 'a2'])
    expect(calls).toBe(1)
    expect(secrets.value).toContain('r2')
  })

  it('a network error is not a refusal: the token stays and the next try goes on', async () => {
    const secrets = memorySecrets()
    await secrets.set(JSON.stringify({ deviceId: 'd', refreshToken: 'r1' }))
    const t = createTokens({
      secrets,
      log: () => undefined,
      apiBase: 'http://x/api/v1',
      userAgent: TEST_USER_AGENT,
      fetch: () => Promise.resolve({ status: 503, json: () => Promise.resolve({}) }),
    })
    await t.load()
    await expect(t.accessToken()).rejects.not.toBeInstanceOf(RefusedError)
    expect(t.state()).toBe('paired')
    expect(secrets.value).toContain('r1')
  })

  it('an unreadable secret is dropped, never guessed', async () => {
    const secrets = memorySecrets()
    await secrets.set('garbage')
    const t = createTokens({
      secrets,
      log: () => undefined,
      apiBase: 'x',
      userAgent: TEST_USER_AGENT,
      fetch: jest.fn(),
    })
    await t.load()
    expect(t.state()).toBe('unpaired')
    expect(secrets.value).toBeNull()
  })
})
