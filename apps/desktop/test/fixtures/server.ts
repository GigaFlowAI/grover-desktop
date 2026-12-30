import type { IncomingMessage, ServerResponse } from 'node:http'
import {
  DRAG_TILE_LABEL,
  PERMISSION_PANES,
  SETUP_DONE_WORDS,
  SETUP_HINTS,
  STEP_WORDS,
  TEXTS_PERMISSIONS,
  STILL_WAITING_HINT_MS,
} from '@grover/device-protocol'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fakeDeviceSocket, type FakeDeviceSocket } from '../../src/fakes/device-socket'
import {
  SKUS,
  accountPage,
  authorizePage,
  canvasGamePage,
  canvasGamePanelPage,
  canvasPage,
  cartPage,
  checkoutPage,
  copyFramePage,
  copyPage,
  formPage,
  groupCanvasPage,
  homePage,
  loginPage,
  setupPage,
  thanksPage,
  type Sku,
} from './pages'

// everything an e2e spec needs from the network, on
// 127.0.0.1, so no test touches the internet. Three origins, as in life:
//   grover  the app's origin: `/`, `/canvas` (calls the bridge), `/desktop/start` (setup@1) and
//           its `/desktop/pair-start`, `/api/v1/health`, and the device
//           socket at `/api/v1/local/socket` (a `fakeDeviceSocket`, Grover's side of the device channel)
//   shop    an outside site: `/cart`, `/checkout`, `/form`, `/login`, `/account`
//   oauth   an OAuth provider: `/authorize`, `/token`
// What the sites received is in `state`, for a spec to assert.

export const LOGIN = { user: 'host', password: 'hunter2' } as const

export interface FixtureState {
  /** Items in the shop's cart, by name. */
  cart: string[]
  /** Every POST /form, as sent (so a spec can check what was typed, and what was masked). */
  forms: Record<string, string>[]
  /** The signed-in user of the shop cookie jar (one browser at a time), or null. */
  user: string | null
  /** Every request path the oauth provider saw. */
  oauth: string[]
}

export interface Fixtures {
  readonly grover: string
  readonly shop: string
  readonly oauth: string
  readonly device: FakeDeviceSocket
  readonly state: FixtureState
  close(): Promise<void>
}

type Handler = (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void> | void
const html = (res: ServerResponse, body: string, status = 200): void => {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' }).end(body)
}
/** what the API's keyed serve route answers a canvas with. */
const CANVAS_CSP =
  "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; frame-src 'none'; base-uri 'none'"
/** a copy of the flags the web frames a chat's canvas app with, and its proxy sends. */
const CANVAS_APP_SANDBOX = 'allow-scripts allow-forms allow-popups allow-modals allow-pointer-lock'
const canvasHtml = (res: ServerResponse, body: string): void => {
  res
    .writeHead(200, {
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': CANVAS_CSP,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    })
    .end(body)
}
const redirect = (res: ServerResponse, to: string, headers: Record<string, string> = {}): void => {
  res.writeHead(303, { location: to, ...headers }).end()
}
const json = (res: ServerResponse, body: unknown): void => {
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
}
async function formBody(req: IncomingMessage): Promise<Record<string, string>> {
  const chunks: Buffer[] = []
  for await (const c of req) chunks.push(c as Buffer)
  return Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')))
}

function router(
  routes: Record<string, Handler>,
): (req: IncomingMessage, res: ServerResponse) => boolean {
  return (req, res) => {
    const url = new URL(req.url ?? '/', 'http://fixture')
    const handler = routes[`${req.method ?? 'GET'} ${url.pathname}`]
    if (!handler) return false
    void Promise.resolve(handler(req, res, url)).catch(() => res.writeHead(500).end())
    return true
  }
}

function listen(server: Server): Promise<string> {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
    ),
  )
}

export async function startFixtures(): Promise<Fixtures> {
  const state: FixtureState = { cart: [], forms: [], user: null, oauth: [] }

  const groverRoutes = router({
    'GET /': (_q, res) => html(res, homePage()),
    'GET /canvas': (_q, res) => html(res, canvasPage()),
    // The first-run stand-in, with the protocol's words, and its pair-start.
    'GET /desktop/start': (_q, res) =>
      html(
        res,
        setupPage({
          permissions: TEXTS_PERMISSIONS,
          panes: PERMISSION_PANES,
          steps: STEP_WORDS,
          hints: SETUP_HINTS,
          done: SETUP_DONE_WORDS,
          tile: DRAG_TILE_LABEL,
          hintMs: STILL_WAITING_HINT_MS,
        }),
      ),
    'POST /desktop/pair-start': (req, res) =>
      json(res, {
        link: `grover://pair?${new URLSearchParams({
          code: 'ABCDEFGH',
          host: req.headers.host ?? '',
          verifier: 'v'.repeat(43),
        }).toString()}`,
      }),
    'GET /api/v1/health': (_q, res) => json(res, { ok: true }),
    // A connect route: the API answers it with a redirect to the vendor's sign-in page.
    'GET /leave': (_q, res, url) => redirect(res, url.searchParams.get('to') ?? '/'),
    // A page with a copy button, and a frame of the same origin that may not copy.
    'GET /copy': (_q, res) => html(res, copyPage()),
    'GET /copy-frame': (_q, res) => html(res, copyFramePage()),
    // A chat's canvas app, framed on Grover's own origin as the web frames it.
    'GET /canvas-game': (_q, res) => html(res, canvasGamePanelPage(CANVAS_APP_SANDBOX)),
    'GET /api/v1/canvas-apps/e2e/': (_q, res) => {
      res.setHeader('content-security-policy', `sandbox ${CANVAS_APP_SANDBOX}`)
      html(res, canvasGamePage())
    },
    // The serve route's headers on a made-up canvas, versions 1 and 2 of one chat.
    'GET /api/v1/canvas/th_e2e/v/1': (_q, res) => canvasHtml(res, groupCanvasPage(1)),
    'GET /api/v1/canvas/th_e2e/v/2': (_q, res) => canvasHtml(res, groupCanvasPage(2)),
    // Versions 3 and 4 also send on any key they get.
    'GET /api/v1/canvas/th_e2e/v/3': (_q, res) => canvasHtml(res, groupCanvasPage(3, true)),
    'GET /api/v1/canvas/th_e2e/v/4': (_q, res) => canvasHtml(res, groupCanvasPage(4, true)),
  })
  const device = await fakeDeviceSocket({ http: groverRoutes })

  const shopRoutes = router({
    'GET /cart': (_q, res) => html(res, cartPage(state.cart)),
    'POST /cart/add': async (req, res) => {
      const { sku } = await formBody(req)
      if (sku && sku in SKUS) state.cart.push(SKUS[sku as Sku])
      redirect(res, '/cart')
    },
    'GET /checkout': (_q, res) => html(res, checkoutPage(state.cart)),
    'GET /form': (_q, res) => html(res, formPage()),
    'POST /form': async (req, res) => {
      const fields = await formBody(req)
      state.forms.push(fields)
      html(res, thanksPage(fields))
    },
    'GET /login': (_q, res) => html(res, loginPage()),
    'POST /login': async (req, res) => {
      const { user, password } = await formBody(req)
      if (user === LOGIN.user && password === LOGIN.password) {
        state.user = user
        redirect(res, '/account', { 'set-cookie': 'session=ok; HttpOnly; Path=/' })
      } else {
        html(res, loginPage(true), 401)
      }
    },
    'GET /account': (req, res) =>
      html(res, accountPage(req.headers.cookie?.includes('session=ok') ? state.user : null)),
  })
  const shop = createServer((req, res) => {
    if (!shopRoutes(req, res)) res.writeHead(404).end()
  })

  const oauthRoutes = router({
    'GET /authorize': (_q, res, url) => {
      state.oauth.push(url.pathname)
      const to = url.searchParams.get('redirect_uri')
      if (!to || !/^https?:\/\//.test(to)) return html(res, '<p>bad redirect_uri</p>', 400)
      html(res, authorizePage(to, url.searchParams.get('state') ?? ''))
    },
    'POST /token': async (req, res, url) => {
      state.oauth.push(url.pathname)
      const { code } = await formBody(req)
      json(
        res,
        code === 'fixture-code'
          ? { access_token: 'fixture-token', token_type: 'bearer' }
          : { error: 'invalid_grant' },
      )
    },
  })
  const oauth = createServer((req, res) => {
    if (!oauthRoutes(req, res)) res.writeHead(404).end()
  })

  const [shopOrigin, oauthOrigin] = await Promise.all([listen(shop), listen(oauth)])
  const close = (s: Server): Promise<void> =>
    new Promise((resolve) => {
      s.closeAllConnections()
      s.close(() => resolve())
    })
  return {
    grover: device.httpUrl,
    shop: shopOrigin,
    oauth: oauthOrigin,
    device,
    state,
    close: async () => void (await Promise.all([device.close(), close(shop), close(oauth)])),
  }
}
