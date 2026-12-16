import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// the protocol package is public (Apache-2.0)
// and stands alone: it depends on zod only, and its code imports nothing else, no Node built-in
// either (the iPhone app's bundler and a browser load it too). Specs may read fixtures with Node.
const ROOT = join(__dirname, '..')
const files = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
  )
const importsOf = (src: string): string[] =>
  [
    ...src.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/g),
    ...src.matchAll(/(?:^|\n)\s*import\s+['"]([^'"]+)['"]/g),
    ...src.matchAll(/\b(?:require|import)\(\s*['"]([^'"]+)['"]\s*\)/g),
  ].map((m) => m[1] ?? '')

describe('the protocol package has no private dependency', () => {
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as Record<
    string,
    Record<string, string> | string
  >

  it('package.json depends on zod only, and is Apache-2.0', () => {
    expect(Object.keys((pkg['dependencies'] as Record<string, string>) ?? {})).toEqual(['zod'])
    expect(pkg['license']).toBe('Apache-2.0')
    const all = [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ].flatMap((k) => Object.keys((pkg[k] as Record<string, string> | undefined) ?? {}))
    expect(all.filter((n) => n.startsWith('@grover/') || n.startsWith('@vera/'))).toEqual([])
  })

  it.each(files('src').filter((f) => !f.endsWith('.spec.ts')))(
    '%s imports only zod and its own files',
    (f) => {
      const bad = importsOf(readFileSync(join(ROOT, f), 'utf8')).filter(
        (i) => i !== 'zod' && !/^\.{1,2}\//.test(i),
      )
      expect(bad).toEqual([])
    },
  )

  it.each(files('src'))('%s never reaches out of the package', (f) => {
    const out = importsOf(readFileSync(join(ROOT, f), 'utf8')).filter(
      (i) => /^@(grover|vera)\//.test(i) || /^(\.\.\/){2,}/.test(i),
    )
    expect(out).toEqual([])
  })
})
