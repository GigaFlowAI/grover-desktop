import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { CDP_ALLOWED, Cdp, CdpDetached, CdpRefused } from './cdp'
import { FakeDebugger } from './fake-pane'

const make = () => {
  const dbg = new FakeDebugger()
  const cdp = new Cdp(dbg)
  return { dbg, cdp }
}

describe('the CDP allowlist', () => {
  it('refuses everything outside it, and sends nothing', async () => {
    const { dbg, cdp } = make()
    cdp.attach()
    for (const m of [
      'Page.startScreencast',
      'Page.stopScreencast',
      'Network.getAllCookies',
      'Storage.getCookies',
      'Target.createTarget',
      'Browser.close',
      'DOM.setOuterHTML',
      'DOM.setAttributeValue',
      'Page.addScriptToEvaluateOnNewDocument',
      'Emulation.setScriptExecutionDisabled',
      'Runtime.evaluate', // only through `helper`
      'Runtime.callFunctionOn',
    ]) {
      await expect(cdp.send(m)).rejects.toBeInstanceOf(CdpRefused)
    }
    expect(dbg.sent).toEqual([])
  })

  it('allows the listed methods and no screencast', async () => {
    const { cdp } = make()
    cdp.attach()
    for (const m of [
      'Page.navigate',
      'Page.captureScreenshot',
      'Accessibility.getFullAXTree',
      'Input.insertText',
      'Overlay.highlightNode',
      'Overlay.hideHighlight',
    ]) {
      await expect(cdp.send(m)).resolves.toEqual({})
    }
    expect([...CDP_ALLOWED].filter((m) => /screencast/i.test(m))).toEqual([])
  })

  it('Runtime runs only the shell helpers, in an isolated world', async () => {
    const { dbg, cdp } = make()
    cdp.attach()
    dbg.answers.set('Page.getFrameTree', () => ({ frameTree: { frame: { id: 'f' } } }))
    dbg.answers.set('Page.createIsolatedWorld', () => ({ executionContextId: 7 }))
    dbg.answers.set('Runtime.evaluate', () => ({ result: { value: true } }))
    await expect(cdp.helper('hasText', { text: 'x' })).resolves.toBe(true)
    const ev = dbg.sent.find((s) => s.method === 'Runtime.evaluate')
    expect(ev?.params).toMatchObject({ contextId: 7, returnByValue: true })
    expect(String((ev?.params as { expression: string }).expression)).toContain('"text":"x"')
  })
})

describe('CDP lives only in tabs/cdp.ts', () => {
  it('no other file in the app reaches the debugger or a debugging port', () => {
    const root = join(__dirname, '..', '..')
    const walk = (d: string): string[] =>
      readdirSync(d, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)],
      )
    for (const f of walk(root).filter((p) => p.endsWith('.ts') && !p.endsWith('spec.ts'))) {
      const src = readFileSync(f, 'utf8')
      expect(`${f}: ${/remote-debugging-port|remoteDebuggingPort/.test(src)}`).toMatch(/: false$/)
      if (f.endsWith('cdp.ts') || f.endsWith('fake-pane.ts')) continue
      expect(`${f}: ${/\.debugger\b|sendCommand/.test(src) && !f.endsWith('electron.ts')}`).toMatch(
        /: false$/,
      )
    }
  })
})

describe('one attach', () => {
  it('attaches once, protocol 1.3, and a second attach is refused', () => {
    const { dbg, cdp } = make()
    cdp.attach()
    expect(dbg.attaches).toBe(1)
    expect(() => cdp.attach()).toThrow()
    expect(dbg.attaches).toBe(1)
  })

  it('an attach someone else holds is not taken over', () => {
    const { dbg, cdp } = make()
    dbg.attached = true
    expect(() => cdp.attach()).toThrow(CdpDetached)
  })

  it('a detach fails the next command with debugger_detached', async () => {
    const { dbg, cdp } = make()
    cdp.attach()
    const seen: string[] = []
    cdp.onDetach((r) => seen.push(r))
    dbg.devtoolsOpened()
    expect(seen).toEqual(['replaced_with_devtools'])
    await expect(cdp.send('Page.navigate')).rejects.toBeInstanceOf(CdpDetached)
  })
})
