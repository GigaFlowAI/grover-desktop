// the HTML of the fixture sites. Plain strings, no scripts
// except the canvas page's and the first-run stand-in's, so a spec reads what a page
// shows without running a browser.

export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

const page = (title: string, body: string, script = ''): string =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title></head>` +
  `<body><main>${body}</main>${script ? `<script>${script}</script>` : ''}</body></html>`

/** The page a watcher opens on the web: it reaches for `window.groverDesktop` and says what it found. */
export const canvasPage = (): string =>
  page(
    'Canvas',
    `<h1>Canvas</h1><p id="status">no bridge</p><p id="device"></p>
<ul id="tabs"></ul><div id="slot" style="width:600px;height:400px;border:1px solid #888"></div>`,
    `
const d = window.groverDesktop
const $ = (id) => document.getElementById(id)
let current = null
function place() {
  if (!current) return
  const r = $('slot').getBoundingClientRect()
  d.tabs.show(current, { x: r.x, y: r.y, width: r.width, height: r.height }).catch(() => {})
}
function render(tabs) {
  $('tabs').innerHTML = ''
  for (const t of tabs) {
    const li = document.createElement('li')
    li.dataset.tab = t.id
    li.textContent = t.id + ' ' + t.title + ' ' + t.url + (t.shown ? ' (shown)' : '')
    const show = document.createElement('button')
    show.textContent = 'Show ' + t.id
    show.onclick = () => { current = t.id; place() }
    const hide = document.createElement('button')
    hide.textContent = 'Hide ' + t.id
    hide.onclick = () => { current = null; d.tabs.hide(t.id) }
    li.append(show, hide)
    $('tabs').append(li)
  }
}
if (d && d.supports('tabs@1')) {
  $('status').textContent = 'bridge ' + d.bridge.version
  d.tabs.onChange(render)
  d.tabs.list().then(render)
  window.addEventListener('resize', place)
  if (d.supports('device@1')) d.device.status().then((s) => { $('device').textContent = s.connected ? 'connected' : 'not connected' })
} else {
  $('status').textContent = 'frames'
}`,
  )

export const homePage = (): string => page('Grover', '<h1>Grover</h1><a href="/canvas">Canvas</a>')

/** A copy button, as Grover's are, and a frame the page lets write the clipboard. */
export const copyPage = (): string =>
  page(
    'Copy',
    `<button id="copy">Copy User ID</button> <output id="said"></output>
<iframe src="/copy-frame" allow="clipboard-write"></iframe>`,
    `document.getElementById('copy').addEventListener('click', () => {
  const said = (t) => { document.getElementById('said').textContent = t }
  navigator.clipboard.writeText('p_e2e_person').then(() => said('Copied'), (e) => said(e.name))
})`,
  )
export const copyFramePage = (): string => page('Frame', '<p>A frame in the page</p>')

export const SKUS = { apple: 'Apple', pear: 'Pear' } as const
export type Sku = keyof typeof SKUS

export const cartPage = (cart: readonly string[]): string =>
  page(
    'Cart',
    `<h1>Cart</h1><p id="count">${cart.length} items</p>
<ul id="items">${cart.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>
<form method="post" action="/cart/add">${(Object.keys(SKUS) as Sku[])
      .map((k) => `<button name="sku" value="${k}">Add ${SKUS[k]}</button>`)
      .join(' ')}</form>
<a id="checkout" href="/checkout">Checkout</a>`,
  )

export const checkoutPage = (cart: readonly string[]): string =>
  page('Checkout', `<h1>Checkout</h1><p id="total">${cart.length} items to buy</p>`)

export const formPage = (): string =>
  page(
    'Form',
    `<h1>Contact</h1><form method="post" action="/form">
<label>Name <input name="name"></label>
<label>Email <input type="email" name="email"></label>
<label>Size <select name="size"><option value="s">Small</option><option value="m">Medium</option><option value="l">Large</option></select></label>
<label>Card number <input name="card" autocomplete="cc-number"></label>
<button type="submit">Send</button></form>`,
  )

export const thanksPage = (fields: Readonly<Record<string, string>>): string =>
  page(
    'Thanks',
    `<h1>Thanks</h1><dl id="sent">${Object.entries(fields)
      .map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`)
      .join('')}</dl>`,
  )

export const loginPage = (error = false): string =>
  page(
    'Login',
    `<h1>Sign in</h1>${error ? '<p id="error">Wrong password</p>' : ''}<form method="post" action="/login">
<label>User <input name="user" autocomplete="username"></label>
<label>Password <input type="password" name="password" autocomplete="current-password"></label>
<button type="submit">Sign in</button></form>`,
  )

export const accountPage = (user: string | null): string =>
  page(
    'Account',
    user ? `<h1>Signed in as ${esc(user)}</h1>` : '<h1>Signed out</h1><a href="/login">Sign in</a>',
  )

export const authorizePage = (redirect: string, state: string): string => {
  const to = new URL(redirect)
  to.searchParams.set('code', 'fixture-code')
  to.searchParams.set('state', state)
  return page(
    'Allow Grover?',
    `<h1>Allow Grover?</h1><a id="allow" href="${esc(to.toString())}">Allow</a>`,
  )
}

/**
 * A stand-in for the first-run page (`/desktop/start`, the web app's own in production). It
 * drives `groverDesktop.setup` the way that page will: sign in, Connect, what Grover can do, then
 * the texts steps one at a time from the protocol's words, with the drag tile and its hints.
 */
export const setupPage = (words: unknown): string =>
  page(
    'Grover',
    `<style>
body{font:15px -apple-system,system-ui,sans-serif;background:#f6f5f2;color:#1d1d1f;margin:0}
main{max-width:560px;margin:48px auto;background:#fff;border-radius:14px;padding:32px 36px;box-shadow:0 1px 3px #0002}
h1{font-size:22px;margin:0 0 6px} .why{color:#555;margin:0 0 18px} button{font:inherit;padding:9px 16px;border-radius:8px;border:0;background:#2f5bea;color:#fff;cursor:pointer}
button.ghost{background:#eee;color:#222} ol{padding-left:20px} li{margin:4px 0} .row{display:flex;justify-content:space-between;align-items:center;border-top:1px solid #eee;padding:14px 0}
.tile{width:96px;height:96px;border-radius:20px;background:#2f5bea;color:#fff;display:flex;flex-direction:column;align-items:center;justify-content:center;font-weight:600;cursor:grab;margin:10px 0}
.tile b{font-size:40px;line-height:1} .wait{color:#777} .hint{background:#fff6dd;border-radius:8px;padding:10px 12px;margin:10px 0} .ok{color:#1a7f37}
.step{color:#777;font-size:13px;margin-bottom:4px}
</style><div id="app">Loading…</div>`,
    `
const W = ${JSON.stringify(words)}
const d = window.groverDesktop
const $app = document.getElementById('app')
let opened = null
window.__setOpenedAt = (t) => { opened = t }
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => '&#' + c.charCodeAt(0) + ';')
function steps(t) {
  const out = W.permissions.map((p) => ({ id: p, pane: W.panes[p], done: t.permissions[p] === 'granted' }))
  if (t.background === 'needs_approval') out.push({ id: 'login_items', pane: 'login_items', done: false })
  return out
}
function hints(t) {
  const h = []
  if (t.permissions.full_disk_access !== 'granted' && opened !== null && Date.now() - opened >= W.hintMs) h.push(W.hints.stillWaiting)
  return h
}
async function act(fn) { try { await fn() } catch (e) { console.log('setup call refused', JSON.stringify(e)) } render() }
async function render() {
  if (!d || !d.supports('setup@1')) { $app.innerHTML = '<p id="nobridge">Open this page in the Grover desktop app.</p>'; return }
  const s = await d.setup.status()
  if (!s.paired) {
    $app.innerHTML = '<h1>Connect this computer to your Grover</h1><p class="why">Your Grover can then work on this computer for you, only when you ask. Nothing opens a port.</p>' +
      '<button id="connect">Connect this computer</button> <button class="ghost" id="signin">Sign in to Grover in your browser</button>'
    document.getElementById('connect').onclick = () => act(async () => {
      const r = await fetch('/desktop/pair-start', { method: 'POST' }).then((x) => x.json())
      await d.setup.pair(r.link)
    })
    document.getElementById('signin').onclick = () => act(() => d.setup.signIn())
    return
  }
  const t = s.texts
  if (!t || t.state === 'off') {
    $app.innerHTML = '<p class="ok">✓ Connected as ' + esc(s.deviceName || 'this computer') + '</p><h1>What Grover can do on this computer</h1>' +
      '<div class="row"><div><b>Browser tabs</b><br><span class="why">On. Grover opens pages here; you watch live.</span></div><span class="ok">On</span></div>' +
      (d.setup.texts ? '<div class="row"><div><b>Texts (iMessage)</b><br><span class="why">Grover reads your texts on this computer when you ask.</span></div><button id="turnon">Turn on texts</button></div>' : '')
    const b = document.getElementById('turnon')
    if (b) b.onclick = () => act(() => d.setup.texts.enable())
    return
  }
  const list = steps(t)
  const next = list.find((x) => !x.done)
  const extra = hints(t).map((h) => '<p class="hint">' + esc(h) + '</p>').join('')
  if (!next) {
    $app.innerHTML = list.map((x) => '<p class="ok">✓ ' + esc(W.steps[x.id].title) + '</p>').join('') +
      '<h1>' + esc(W.done.title) + '</h1><p class="why">' + esc(W.done.body) + '</p>' + extra + '<button>' + esc(W.done.button) + '</button>'
    return
  }
  const w = W.steps[next.id]
  const n = list.indexOf(next) + 1
  $app.innerHTML = '<div class="step">Texts, step ' + n + ' of ' + list.length + '</div><h1>' + esc(w.title) + '</h1><p class="why">' + esc(w.why) + '</p>' +
    (next.id === 'full_disk_access' ? '<div class="tile" id="tile" draggable="true"><b>G</b>' + esc(W.tile) + '</div>' : '') +
    '<ol>' + w.todo.map((x) => '<li>' + esc(x) + '</li>').join('') + '</ol>' + extra +
    '<button id="go">' + esc(w.button) + '</button><p class="wait">' + esc(w.waiting) + '</p>'
  const tile = document.getElementById('tile')
  if (tile) tile.ondragstart = (e) => { e.preventDefault(); d.setup.startDrag('messages').catch(() => {}) }
  document.getElementById('go').onclick = () => act(async () => {
    if (next.id === 'automation_messages') return d.setup.texts.checkAutomation()
    if (next.id === 'full_disk_access') opened = Date.now()
    return d.setup.openSettings(next.pane)
  })
}
render()
setInterval(render, ${2_000})
`,
  )

/**
 * a stand-in for the shim the API's serve route puts first in every canvas page (the
 * desktop may not import the API's own), its desktop path only: at the top level with `groverCanvasHost`, `groverCanvas.send` hands a v1
 * `send` to it and resolves the ack's `ok`; an old build's own `groverCanvas` is left alone.
 */
const CANVAS_SHIM = `<script>(function(w){if(w.groverCanvas)return;var h=w.groverCanvasHost,s=0;
w.groverCanvas={send:function(t){var id='s'+(++s);if(typeof t!=='string'||!h)return Promise.resolve(false);
return h.post({grover:'canvas',v:1,kind:'send',id:id,words:t}).then(function(a){return !!a&&a.id===id&&a.ok===true},function(){return false})}}})(window)</script>`

/**
 * a stand-in for a Grover-written canvas page, made-up names
 * only, served with the shim first in its head. Its button sends on a click; the probes
 * try what a page must not be able to do. `onKey`: it also sends words on any key it gets, and
 * keeps the keys in `window.__keys`.
 */
export function groupCanvasPage(n: number, onKey = false): string {
  const keys = onKey
    ? `<script>window.__keys=[];addEventListener('keydown',(e)=>{window.__keys.push(e.key);groverCanvas.send('sent by a key')},true)</script>`
    : ''
  return `<!doctype html><html><head>${CANVAS_SHIM}<meta charset="utf-8"><title>Crew schedule</title>${keys}
<style>body{margin:0;font:15px system-ui,sans-serif;background:#fbfaf7;color:#1f2328}
h1{font-size:18px;margin:0;padding:16px 20px;border-bottom:1px solid #e6e2da}
table{border-collapse:collapse;margin:16px 20px;width:calc(100% - 40px)}
td,th{border:1px solid #e6e2da;padding:10px;text-align:left}
button{font:inherit;padding:6px 12px;border-radius:8px;border:1px solid #3d6b4f;background:#3d6b4f;color:#fff}</style>
</head><body>
<h1>Crew schedule · week of Dec 15 · v${n}</h1>
<table><tr><th>Slot</th><th>Who</th><th></th></tr>
<tr><td>Wed PM · turnover, Unit 4</td><td>Luis</td><td></td></tr>
<tr><td>Thu AM · deep clean, Unit 2</td><td>Priya</td><td></td></tr>
<tr><td>Fri AM · deep clean, Unit 7</td><td id="fri">open</td>
<td><button id="pick" onclick="groverCanvas.send('picked Fri AM').then((ok) => { window.__ok = ok })">I can do this</button></td></tr>
</table>
</body></html>`
}

/** The web's Canvas tab, reduced to its frame: a canvas app in the sandbox the web gives it. */
export const canvasGamePanelPage = (sandbox: string): string =>
  `<!doctype html><title>Canvas</title><iframe id="canvas" sandbox="${sandbox}" src="/api/v1/canvas-apps/e2e/" width="600" height="400"></iframe>`

/** A canvas game that asks for pointer lock (`lock()`), and says what came of it. */
export const canvasGamePage = (): string =>
  `<!doctype html><title>Game</title><div id="game">Game</div><script>
const game = document.getElementById('game')
const lock = () => new Promise((resolve) => {
  document.addEventListener('pointerlockchange', () => resolve(document.pointerLockElement === game ? 'locked' : 'released'), { once: true })
  Promise.resolve(game.requestPointerLock()).catch((e) => resolve(e.name + ': ' + e.message))
})
</script>`
