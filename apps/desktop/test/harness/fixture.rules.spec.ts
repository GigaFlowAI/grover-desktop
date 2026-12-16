import WebSocket from 'ws'
import { LOGIN, startFixtures, type Fixtures } from '../fixtures/server'

// the fixture server plays everything an e2e spec would
// otherwise fetch from the network: the Grover origin with a canvas page, a device socket, a cart,
// a form, a login and an OAuth provider, all on 127.0.0.1.
let fx: Fixtures
beforeAll(async () => void (fx = await startFixtures()))
afterAll(async () => fx.close())

const get = (url: string, init?: RequestInit) => fetch(url, { redirect: 'manual', ...init })
const post = (url: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
  get(url, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(fields).toString(),
  })

describe('three origins on 127.0.0.1', () => {
  it('grover, shop and oauth are different origins on the loopback address', () => {
    const origins = [fx.grover, fx.shop, fx.oauth].map((u) => new URL(u))
    expect(new Set(origins.map((u) => u.origin)).size).toBe(3)
    for (const u of origins) expect(u.hostname).toBe('127.0.0.1')
  })

  it('an unknown path is a 404 on each', async () => {
    for (const o of [fx.grover, fx.shop, fx.oauth])
      expect((await get(`${o}/nope`)).status).toBe(404)
  })
})

describe('the Grover origin', () => {
  it('/canvas is a page that reaches for window.groverDesktop and falls back to frames', async () => {
    const res = await get(`${fx.grover}/canvas`)
    const body = await res.text()
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toMatch(/text\/html/)
    expect(body).toContain('window.groverDesktop')
    expect(body).toContain("supports('tabs@1')")
    expect(body).toContain('d.tabs.show(current, {')
    expect(body).toContain('>no bridge<')
    expect(body).toContain("'frames'")
  })

  it('/ and the health route answer', async () => {
    expect((await get(`${fx.grover}/`)).status).toBe(200)
    expect(await (await get(`${fx.grover}/api/v1/health`)).json()).toEqual({ ok: true })
  })

  it('the device socket is on the same origin, and a hello reaches the fake', async () => {
    const ws = new WebSocket(fx.device.url)
    await new Promise<void>(
      (resolve, reject) => (ws.once('open', resolve), ws.once('error', reject)),
    )
    ws.send(
      JSON.stringify({
        type: 'hello',
        protocol: '1.2',
        manifest: {
          v: 1,
          platform: 'linux',
          osVersion: '1',
          appVersion: '0.1.0',
          capabilities: {
            'browser.tabs': { version: 1, on: true, paused: false, permissions: {} },
          },
        },
        tools: [],
      }),
    )
    await fx.device.waitForHello()
    expect(new URL(fx.device.url).host).toBe(new URL(fx.grover).host)
    ws.terminate()
  })
})

describe('the shop', () => {
  it('the cart takes an item and shows it', async () => {
    expect(await (await get(`${fx.shop}/cart`)).text()).toContain('0 items')
    const add = await post(`${fx.shop}/cart/add`, { sku: 'apple' })
    expect([add.status, add.headers.get('location')]).toEqual([303, '/cart'])
    const page = await (await get(`${fx.shop}/cart`)).text()
    expect(page).toContain('1 items')
    expect(page).toContain('<li>Apple</li>')
    expect(fx.state.cart).toEqual(['Apple'])
    expect(await (await get(`${fx.shop}/checkout`)).text()).toContain('1 items to buy')
  })

  it('an unknown sku adds nothing', async () => {
    const before = fx.state.cart.length
    await post(`${fx.shop}/cart/add`, { sku: 'rocket' })
    expect(fx.state.cart).toHaveLength(before)
  })

  it('the form has a text field, a select and a card field, and records what was sent', async () => {
    const page = await (await get(`${fx.shop}/form`)).text()
    expect(page).toContain('<select name="size">')
    expect(page).toContain('autocomplete="cc-number"')
    const sent = await post(`${fx.shop}/form`, {
      name: 'Ada <b>',
      email: 'a@x.test',
      size: 'm',
      card: '4242',
    })
    expect(await sent.text()).toContain('Ada &#60;b&#62;')
    expect(fx.state.forms.at(-1)).toEqual({
      name: 'Ada <b>',
      email: 'a@x.test',
      size: 'm',
      card: '4242',
    })
  })

  it('the login has a password field; a wrong password is 401, the right one signs in', async () => {
    expect(await (await get(`${fx.shop}/login`)).text()).toContain('type="password"')
    expect((await post(`${fx.shop}/login`, { user: LOGIN.user, password: 'wrong' })).status).toBe(
      401,
    )
    expect(await (await get(`${fx.shop}/account`)).text()).toContain('Signed out')
    const ok = await post(`${fx.shop}/login`, LOGIN)
    expect([ok.status, ok.headers.get('location')]).toEqual([303, '/account'])
    expect(
      await (await get(`${fx.shop}/account`, { headers: { cookie: 'session=ok' } })).text(),
    ).toContain('Signed in as host')
  })
})

describe('the OAuth provider', () => {
  it('authorize offers an Allow link back to the redirect uri with a code and the state', async () => {
    const cb = `${fx.grover}/oauth/callback`
    const page = await (
      await get(`${fx.oauth}/authorize?redirect_uri=${encodeURIComponent(cb)}&state=s1`)
    ).text()
    expect(page).toContain(`href="${cb}?code=fixture-code&#38;state=s1"`)
  })

  it('a redirect uri that is not http(s) is refused', async () => {
    expect((await get(`${fx.oauth}/authorize?redirect_uri=javascript:1`)).status).toBe(400)
    expect((await get(`${fx.oauth}/authorize`)).status).toBe(400)
  })

  it('the token route trades the code for a token, and nothing else', async () => {
    expect(await (await post(`${fx.oauth}/token`, { code: 'fixture-code' })).json()).toEqual({
      access_token: 'fixture-token',
      token_type: 'bearer',
    })
    expect(await (await post(`${fx.oauth}/token`, { code: 'other' })).json()).toEqual({
      error: 'invalid_grant',
    })
  })
})
