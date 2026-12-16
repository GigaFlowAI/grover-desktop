import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const POLICY = "default-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'"
const read = (n: string): string =>
  readFileSync(join(__dirname, '..', '..', '..', 'static', n), 'utf8')

describe('CSP on the local pages', () => {
  it.each(['offline.html', 'update.html'])(
    '%s carries the policy and nothing inline',
    (page) => {
      const html = read(page).replace(/\s+/g, ' ')
      expect(html).toContain(`<meta http-equiv="Content-Security-Policy" content="${POLICY}" />`)
      expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i) // no inline script
      expect(html).not.toMatch(/\son[a-z]+=/i) // no inline handler
      expect(html).not.toMatch(/\sstyle=|<style/i) // default-src 'self' blocks inline style
      expect(html).not.toMatch(/https?:\/\//) // loads nothing remote
    },
  )
})
