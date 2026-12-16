import { isPrivateAddress, refusedAddress, refusedRequest } from '../../../contracts/view-address'
import { guardViewPage, mayRequest, type RequestSession } from '../../tabs/view-guard'
import { BLOCKED, SESSION, SITE, readFixture, viewRig } from './testing'

// Grover's view opens only public `https:` pages. The
// desktop's mirrored rule answers the protocol's shared cases exactly as the server's does; it runs
// on page open and navigate, on every redirect and sub-resource of a view page, and refuses a name
// that resolves to a private address.

interface Case {
  why: string
  url: string
}
const cases = readFixture('addresses.json') as unknown as {
  blocked: string[]
  refused: Case[]
  allowed: Case[]
  privateAddresses: string[]
  publicAddresses: string[]
}

describe('the mirrored address rule', () => {
  it.each(cases.refused)('refuses $why ($url)', ({ url }) => {
    expect(refusedAddress(url, cases.blocked)).toBe('refused_address')
  })

  it.each(cases.allowed)('allows $why ($url)', ({ url }) => {
    expect(refusedAddress(url, cases.blocked)).toBeNull()
  })

  it('resolved addresses: private ones are refused, public ones pass', () => {
    for (const a of cases.privateAddresses) expect([a, isPrivateAddress(a)]).toEqual([a, true])
    for (const a of cases.publicAddresses) expect([a, isPrivateAddress(a)]).toEqual([a, false])
  })

  it('a page’s own inline data passes; a secure socket is held to the rule', () => {
    expect(refusedRequest('data:image/png;base64,AAAA', BLOCKED)).toBeNull()
    expect(refusedRequest('blob:https://example.com/1', BLOCKED)).toBeNull()
    expect(refusedRequest('wss://example.com/live', BLOCKED)).toBeNull()
    expect(refusedRequest('wss://127.0.0.1/live', BLOCKED)).toBe('refused_address')
    expect(refusedRequest('ws://example.com/live', BLOCKED)).toBe('refused_address')
  })
})

describe('a name that resolves to a private address is refused', () => {
  it('any private answer, or none, refuses; public answers pass', async () => {
    const t = Date.now()
    const dns = (answers: Record<string, string[]>) => (host: string) =>
      answers[host] ? Promise.resolve(answers[host]) : Promise.reject(new Error('ENOTFOUND'))
    const resolve = dns({
      'rebind-a.example': ['93.184.216.34', '10.0.0.1'],
      'public-a.example': ['93.184.216.34'],
      'v6-a.example': ['fd00::1'],
    })
    expect(await mayRequest('https://rebind-a.example/', [], resolve, t)).toBe(false)
    expect(await mayRequest('https://v6-a.example/', [], resolve, t)).toBe(false)
    expect(await mayRequest('https://nowhere-a.example/', [], resolve, t)).toBe(false)
    expect(await mayRequest('https://public-a.example/', [], resolve, t)).toBe(true)
    expect(await mayRequest('https://8.8.8.8/', [], resolve, t)).toBe(true)
    expect(await mayRequest('https://app.trygrover.ai/', BLOCKED, resolve, t)).toBe(false)
  })

  it('the session’s one listener holds only view pages; a work tab’s request passes', async () => {
    let listener:
      | ((d: { url: string; webContentsId?: number }, cb: (r: { cancel: boolean }) => void) => void)
      | undefined
    const session: RequestSession = {
      webRequest: {
        onBeforeRequest: (l) => {
          if (listener) throw new Error('a second listener replaces the first')
          listener = l
        },
      },
    }
    const resolve = (): Promise<string[]> => Promise.resolve(['93.184.216.34'])
    const unguard = guardViewPage(session, 7, BLOCKED, resolve)
    guardViewPage(session, 8, BLOCKED, resolve)
    const ask = (url: string, webContentsId: number) =>
      new Promise<boolean>((res) => listener!({ url, webContentsId }, (r) => res(r.cancel)))
    expect(await ask('https://127.0.0.1/admin', 7)).toBe(true) // a redirect into the network
    expect(await ask('https://app.trygrover.ai/x', 8)).toBe(true) // Grover's own host
    expect(await ask('https://guard-ok.example/', 7)).toBe(false)
    expect(await ask('https://127.0.0.1/admin', 99)).toBe(false) // a work tab: untouched
    unguard()
    expect(await ask('https://127.0.0.1/admin', 7)).toBe(false) // the page is gone
  })

  it('in a partition of view pages only, a worker’s request (no page id) meets the rule', async () => {
    let listener:
      | ((d: { url: string; webContentsId?: number }, cb: (r: { cancel: boolean }) => void) => void)
      | undefined
    const session: RequestSession = {
      webRequest: { onBeforeRequest: (l) => void (listener = l) },
    }
    const resolve = (): Promise<string[]> => Promise.resolve(['93.184.216.34'])
    guardViewPage(session, 7, BLOCKED, resolve, { viewOnly: true })
    const ask = (url: string, webContentsId?: number) =>
      new Promise<boolean>((res) =>
        listener!(webContentsId === undefined ? { url } : { url, webContentsId }, (r) =>
          res(r.cancel),
        ),
      )
    expect(await ask('https://10.0.0.1/')).toBe(true)
    expect(await ask('https://127.0.0.1/admin', 42)).toBe(true)
    expect(await ask('https://guard-ok.example/')).toBe(false)
  })
})

describe('the host applies the rule before anything loads', () => {
  it('page_open and navigate refuse a private or Grover address and open nothing', async () => {
    const v = viewRig()
    const page = await v.page()
    expect(await v.call('view_page_open', { session: SESSION, url: 'https://10.0.0.5/' })).toEqual({
      ok: false,
      code: 'refused_address',
    })
    expect(
      await v.call('view_navigate', { session: SESSION, page, url: 'https://app.trygrover.ai/' }),
    ).toEqual({ ok: false, code: 'refused_address' })
    expect((await v.tabs.list()).map((t) => t.url)).toEqual([SITE])
  })

  it('a download on a view page is refused; the page is marked a view page', async () => {
    const file = 'https://example.com/file.zip'
    const v = viewRig({ [file]: { title: 'file', lines: [], download: true } })
    const page = await v.page()
    expect(v.tabs.opened.get(page)?.view?.blocked).toEqual(BLOCKED)
    expect(await v.call('view_navigate', { session: SESSION, page, url: file })).toEqual({
      ok: false,
      code: 'download_refused',
    })
  })
})
