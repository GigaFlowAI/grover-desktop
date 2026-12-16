import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { downloadPath, downloadsRoot, saveDownload, tabDownloadsDir } from './downloads'

describe('downloads', () => {
  it('land in ~/Downloads/Grover/<tab>', () => {
    expect(downloadsRoot('/home/h')).toBe('/home/h/Downloads/Grover')
    expect(tabDownloadsDir('tab-1', downloadsRoot('/home/h'))).toBe(
      '/home/h/Downloads/Grover/tab-1',
    )
  })

  it('a file name cannot leave the tab folder', () => {
    for (const bad of [
      '../../etc/passwd',
      '..\\..\\x.exe',
      '/abs/path.txt',
      '...',
      '',
      '.bashrc',
    ]) {
      const p = downloadPath('/d/tab', bad)
      expect(p.startsWith('/d/tab/')).toBe(true)
      expect(p.slice('/d/tab/'.length)).not.toMatch(/[/\\]|^\./)
    }
    expect(downloadPath('/d/tab', 'report 2026.pdf')).toBe('/d/tab/report 2026.pdf')
    expect(tabDownloadsDir('../x', '/r')).toBe('/r/___x')
  })

  it('sets the save path (so no dialog) and nothing else', () => {
    const calls: string[] = []
    const path = saveDownload(
      { getFilename: () => 'a.pdf', setSavePath: (p) => calls.push(p) },
      '/d/t',
    )
    expect(calls).toEqual(['/d/t/a.pdf'])
    expect(path).toBe('/d/t/a.pdf')
  })

  it('a second download of the same name does not overwrite the first', () => {
    const taken = new Set(['/d/t/a.pdf', '/d/t/a (1).pdf'])
    const item = { getFilename: () => 'a.pdf', setSavePath: () => undefined }
    expect(saveDownload(item, '/d/t', (p) => taken.has(p))).toBe('/d/t/a (2).pdf')
  })

  it('two downloads of one name at once get distinct paths, and the name frees on done', () => {
    const reserved = new Set<string>()
    const done: Array<() => void> = []
    const item = () => ({
      getFilename: () => 'a.pdf',
      setSavePath: () => undefined,
      once: (_e: 'done', l: () => void) => void done.push(l),
    })
    const none = () => false
    const a = saveDownload(item(), '/d/t', none, reserved)
    const b = saveDownload(item(), '/d/t', none, reserved)
    const c = saveDownload(item(), '/d/t', none, reserved)
    expect([a, b, c]).toEqual(['/d/t/a.pdf', '/d/t/a (1).pdf', '/d/t/a (2).pdf'])
    done[0]?.()
    expect(saveDownload(item(), '/d/t', none, reserved)).toBe('/d/t/a.pdf')
  })

  it('a path is not held when setting it fails', () => {
    const reserved = new Set<string>()
    const bad = {
      getFilename: () => 'a.pdf',
      setSavePath: () => {
        throw new Error('no')
      },
    }
    expect(() => saveDownload(bad, '/d/t', () => false, reserved)).toThrow()
    expect(reserved.size).toBe(0)
  })

  it('no file of the tabs folder can open a download (no shell, no openPath)', () => {
    for (const f of readdirSync(__dirname).filter(
      (n) => n.endsWith('.ts') && !n.endsWith('spec.ts'),
    )) {
      const src = readFileSync(join(__dirname, f), 'utf8')
      expect(src).not.toMatch(/\bshell\.(openPath|openExternal|showItemInFolder)|child_process/)
    }
  })
})
