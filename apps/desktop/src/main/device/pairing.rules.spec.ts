import { PAIR_LINK, CODE, VERIFIER, rig, type Rig } from './testing'
import { parsePairLink } from './pairing'

let r: Rig | undefined
afterEach(async () => {
  await r?.close()
  r = undefined
})

describe('pairing with grover://pair', () => {
  it('only a grover://pair link with a code and a verifier is a pair link', () => {
    expect(parsePairLink(PAIR_LINK)).toEqual({ code: CODE, verifier: VERIFIER })
    expect(parsePairLink(`grover://pair?code=${CODE}`)).toBeNull() // no verifier: no PKCE
    expect(parsePairLink(`grover://open?code=${CODE}&verifier=${VERIFIER}`)).toBeNull()
    expect(parsePairLink(`https://x.example/pair?code=${CODE}&verifier=${VERIFIER}`)).toBeNull()
    expect(parsePairLink(`grover://pair?code=short&verifier=${VERIFIER}`)).toBeNull()
    expect(parsePairLink('not a url')).toBeNull()
  })

  it('the code is redeemed with its PKCE verifier and the device info; the tokens are kept', async () => {
    r = await rig()
    await r.pair()
    expect(r.api.redeemed).toEqual([
      {
        code: CODE,
        codeVerifier: VERIFIER,
        device: { name: 'test', platform: 'linux', osVersion: '6.1.0', helperVersion: '0.1.0' },
      },
    ])
    expect(r.device.status()).toEqual({ paired: true, connected: true, deviceId: 'dev-1' })
    expect(JSON.parse(r.secrets.value ?? '{}')).toEqual({
      deviceId: 'dev-1',
      refreshToken: 'refresh-1',
    })
  })

  it('the link’s host is never dialed (the API is the configured origin)', async () => {
    r = await rig()
    await r.pair() // PAIR_LINK says host=ignored.example; the redeem still reached the fake API
    expect(r.api.redeemed).toHaveLength(1)
  })

  it('nothing pairs without a valid link', async () => {
    r = await rig()
    await r.device.start()
    expect(await r.device.pair('grover://pair')).toEqual({ ok: false, why: 'invalid_link' })
    expect(r.api.redeemed).toHaveLength(0)
    expect(r.device.status().paired).toBe(false)
  })

  it('the same link twice sends the code once; the pairing stands', async () => {
    r = await rig()
    await r.pair()
    expect(await r.device.pair(PAIR_LINK)).toEqual({ ok: false, why: 'already_used' })
    expect(r.api.redeemed).toHaveLength(1)
    expect(r.device.state()).toBe('connected')
  })

  it('a code the API refuses leaves the existing pairing untouched', async () => {
    r = await rig()
    await r.pair()
    const other = PAIR_LINK.replace(CODE, 'ZZZZ2345')
    expect(await r.device.pair(other)).toEqual({ ok: false, why: 'refused' })
    expect(r.device.status()).toEqual({ paired: true, connected: true, deviceId: 'dev-1' })
    expect(JSON.parse(r.secrets.value ?? '{}')).toMatchObject({ refreshToken: 'refresh-1' })
  })
})
