import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { saveDownload, type DownloadItemLike } from '../tabs/downloads'
import {
  isWebUrl,
  lockBrowserSession,
  refuseClientCertificate,
  saveDownloadsOf,
  type BrowserSessionLike,
} from './browser-session'

// a browser tab's session over a fake Session:
// permissions refused, downloads saved to the system Downloads folder with no dialog.

type DownloadListener = (e: unknown, item: DownloadItemLike, contents: { id: number }) => void

function fakeSession() {
  let request: ((c: unknown, p: string, cb: (g: boolean) => void) => void) | null = null
  let check: (() => boolean) | null = null
  const listeners = new Set<DownloadListener>()
  const ses: BrowserSessionLike = {
    setPermissionRequestHandler: (h) => void (request = h),
    setPermissionCheckHandler: (h) => void (check = h),
    on: (_e, l) => void listeners.add(l),
    removeListener: (_e, l) => void listeners.delete(l),
  }
  return {
    ses,
    ask: (permission: string): boolean | null => {
      let answer: boolean | null = null
      request?.({}, permission, (g) => (answer = g))
      return answer
    },
    check: (): boolean | null => check?.() ?? null,
    download: (item: DownloadItemLike, from: number) =>
      listeners.forEach((l) => l({}, item, { id: from })),
    listeners,
  }
}

describe('permissions are refused', () => {
  it.each(['media', 'geolocation', 'notifications', 'clipboard-read', 'midi', 'fullscreen'])(
    '%s is refused, asked or checked',
    (permission) => {
      const s = fakeSession()
      lockBrowserSession(s.ses)
      expect(s.ask(permission)).toBe(false)
      expect(s.check()).toBe(false)
    },
  )
})

describe('downloads go to the system Downloads folder, no dialog', () => {
  const item = (name: string) => {
    const saved: string[] = []
    let cancelled = false
    const i: DownloadItemLike = {
      getFilename: () => name,
      setSavePath: (p) => void saved.push(p),
      cancel: () => void (cancelled = true),
    }
    return { i, saved, cancelled: () => cancelled }
  }

  it("this view's download gets a save path (so Electron never asks) in the folder, and never a path outside it", () => {
    const s = fakeSession()
    saveDownloadsOf(
      s.ses,
      7,
      () => '/Users/priya/Downloads',
      undefined,
      (it, dir) => {
        const p = `${dir}/${it.getFilename()}`
        it.setSavePath(p)
        return p
      },
    )
    const d = item('rota.pdf')
    s.download(d.i, 7)
    expect(d.saved).toEqual(['/Users/priya/Downloads/rota.pdf'])
  })

  it('the saved callback hears the file name only, never the folder', () => {
    const s = fakeSession()
    const heard: string[] = []
    saveDownloadsOf(
      s.ses,
      7,
      () => '/Users/priya/Downloads',
      undefined,
      (it, dir) => `${dir}/${it.getFilename()}`,
      (name) => void heard.push(name),
    )
    s.download(item('rota-luis.pdf').i, 7)
    s.download(item('other.pdf').i, 8) // another tab's download
    expect(heard).toEqual(['rota-luis.pdf'])
  })

  it('a download is saved under a unique name (the same file twice is not overwritten)', () => {
    const s = fakeSession()
    const taken = new Set<string>()
    // the real saver, over a fake disk
    saveDownloadsOf(
      s.ses,
      7,
      () => '/Users/priya/Downloads',
      undefined,
      (it, dir) => saveDownload(it, dir, (p) => taken.has(p)),
    )
    const a = item('rota.pdf')
    s.download(a.i, 7)
    taken.add(a.saved[0] as string)
    const b = item('rota.pdf')
    s.download(b.i, 7)
    expect(a.saved).toEqual(['/Users/priya/Downloads/rota.pdf'])
    expect(b.saved).toEqual(['/Users/priya/Downloads/rota (1).pdf'])
  })

  it("another tab's download on the shared profile is not this view's to save", () => {
    const s = fakeSession()
    const log: string[] = []
    saveDownloadsOf(
      s.ses,
      7,
      () => '/dl',
      (c) => void log.push(c),
      () => 'x',
    )
    const d = item('x.pdf')
    s.download(d.i, 8)
    expect(log).toEqual([])
  })

  it('a save that fails cancels the download; it never falls back to a dialog, and the log has a code only', () => {
    const s = fakeSession()
    const log: string[] = []
    saveDownloadsOf(
      s.ses,
      7,
      () => '/dl',
      (c) => void log.push(c),
      () => {
        throw new Error('/dl/secret-payroll.xlsx: disk full')
      },
    )
    const d = item('secret-payroll.xlsx')
    s.download(d.i, 7)
    expect(d.cancelled()).toBe(true)
    expect(log).toEqual(['browser_download_failed'])
  })

  it('the returned function removes the listener', () => {
    const s = fakeSession()
    const off = saveDownloadsOf(s.ses, 7, () => '/dl')
    expect(s.listeners.size).toBe(1)
    off()
    expect(s.listeners.size).toBe(0)
  })

  it('the file is never opened: the Electron side imports no shell', () => {
    for (const f of ['browser-session.ts', 'browser-electron.ts']) {
      const src = readFileSync(join(__dirname, f), 'utf8')
      expect(src).not.toMatch(/\bshell\b.*from 'electron'|openPath|openExternal|showItemInFolder/)
    }
  })
})

describe('a page leaves for a web address only', () => {
  it('http(s) pass; javascript:, file:, data: and custom schemes do not', () => {
    expect(isWebUrl('https://docs.example.com/')).toBe(true)
    expect(isWebUrl('HTTP://docs.example.com/')).toBe(true)
    for (const u of [
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:text/html,hi',
      'grover://pair?x=1',
      'about:blank',
    ])
      expect(isWebUrl(u)).toBe(false)
  })
})

describe('a browser tab never sends a client certificate', () => {
  it('a browser tab is answered with no certificate and the default is stopped', () => {
    let prevented = false
    const answers: unknown[][] = []
    const handled = refuseClientCertificate(
      new Set([7]),
      7,
      { preventDefault: () => void (prevented = true) },
      (...a) => void answers.push(a),
    )
    expect(handled).toBe(true)
    expect(prevented).toBe(true)
    expect(answers).toEqual([[]])
  })

  it("Grover's own tabs are left as they are", () => {
    let touched = false
    const handled = refuseClientCertificate(
      new Set([7]),
      8,
      { preventDefault: () => void (touched = true) },
      () => void (touched = true),
    )
    expect(handled).toBe(false)
    expect(touched).toBe(false)
  })
})
