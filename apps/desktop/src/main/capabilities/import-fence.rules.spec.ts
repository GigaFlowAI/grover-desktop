import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'

// Mac-only code is fenced. Everything that
// works only on macOS lives under `src/main/capabilities/macos/` and is imported only by
// `macos/provider.ts` (its siblings may import each other); the provider is imported only by the
// registry, and only dynamically, after the platform check.
const SRC = join(__dirname, '..', '..')
const MACOS = join(__dirname, 'macos')
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : [],
  )
const staticImports = (src: string): string[] =>
  [...src.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/g)].map(
    (m) => m[1] ?? '',
  )
const dynamicImports = (src: string): string[] =>
  [...src.matchAll(/\b(?:require|import)\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1] ?? '')
const target = (from: string, spec: string): string | null =>
  spec.startsWith('.') ? resolve(dirname(from), spec) : null
const inMacos = (p: string | null): boolean => !!p && (p === MACOS || p.startsWith(MACOS + '/'))

describe('Mac-only code is fenced under capabilities/macos/', () => {
  const all = files(SRC).filter((f) => !f.endsWith('.spec.ts'))

  it('nothing outside macos/ imports into it, but the registry (dynamically)', () => {
    const bad = all
      .filter((f) => !inMacos(f))
      .flatMap((f) => {
        const src = readFileSync(f, 'utf8')
        const statics = staticImports(src).filter((s) => inMacos(target(f, s)))
        const dynamics = dynamicImports(src).filter((s) => inMacos(target(f, s)))
        const allowed = relative(SRC, f) === 'main/capabilities/registry.ts'
        return [
          ...statics.map((s) => `${relative(SRC, f)}: static ${s}`),
          ...(allowed ? [] : dynamics.map((s) => `${relative(SRC, f)}: dynamic ${s}`)),
        ]
      })
    expect(bad).toEqual([])
  })

  it('the registry loads exactly macos/provider, and only with import()', () => {
    const reg = readFileSync(join(__dirname, 'registry.ts'), 'utf8')
    expect(dynamicImports(reg).filter((s) => s.includes('macos'))).toEqual(['./macos/provider'])
    expect(staticImports(reg).filter((s) => s.includes('macos'))).toEqual([])
  })

  it('inside macos/, only the provider is an entry: no sibling imports the provider', () => {
    const bad = files(MACOS)
      .filter((f) => !f.endsWith('.spec.ts') && !f.endsWith('provider.ts'))
      .filter((f) => staticImports(readFileSync(f, 'utf8')).some((s) => s.endsWith('/provider')))
    expect(bad).toEqual([])
  })

  it('the Messages part and its core are not code the app loads', () => {
    const bad = all.flatMap((f) =>
      [...staticImports(readFileSync(f, 'utf8')), ...dynamicImports(readFileSync(f, 'utf8'))]
        .filter((s) => /local-imessage|native\/messages/.test(s))
        .map((s) => `${relative(SRC, f)}: ${s}`),
    )
    expect(bad).toEqual([])
  })
})
