import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const INJECTION =
  /insertCSS|executeJavaScript|executeJavaScriptInIsolatedWorld|insertText|webFrame|addScriptToEvaluateOnNewDocument|setUserAgent|userAgent|session\.webRequest|onHeadersReceived/

describe('parity, nothing injected into the main view', () => {
  it('neither the shell nor the preload runs a script or CSS in a page', () => {
    for (const dir of [__dirname, join(__dirname, '..', '..', 'preload')])
      for (const f of readdirSync(dir).filter((n) => n.endsWith('.ts') && !n.endsWith('.spec.ts')))
        expect({ f, injects: INJECTION.test(readFileSync(join(dir, f), 'utf8')) }).toEqual({
          f,
          injects: false,
        })
  })

  it('the preload touches no document', () => {
    const preload = readFileSync(join(__dirname, '..', '..', 'preload', 'index.ts'), 'utf8')
    expect(preload).not.toMatch(/document\.|innerHTML|appendChild|createElement/)
  })
})
