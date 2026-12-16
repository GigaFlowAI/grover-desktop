import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// the texts core is public with the desktop app, so of the
// workspace's packages it uses only the device protocol, and never reaches into an app.
const ROOT = join(__dirname, '..')
const files = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? files(join(dir, e.name))
      : /\.(ts|cjs|mjs)$/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  )
const importsOf = (src: string): string[] =>
  [...src.matchAll(/(?:^|\n)\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/g)].map(
    (m) => m[1] ?? '',
  )

describe('the texts core imports only @grover/device-protocol of the workspace', () => {
  it('package.json lists no workspace package but @grover/device-protocol', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as Record<
      string,
      Record<string, string> | undefined
    >
    const names = [
      'dependencies',
      'devDependencies',
      'peerDependencies',
      'optionalDependencies',
    ].flatMap((k) => Object.keys(pkg[k] ?? {}))
    expect(names.filter((n) => /^@(grover|vera)\//.test(n))).toEqual(['@grover/device-protocol'])
  })

  it('no source or spec imports another workspace package or an app', () => {
    const bad = files('src').flatMap((f) =>
      importsOf(readFileSync(join(ROOT, f), 'utf8'))
        .filter(
          (i) =>
            (/^@(grover|vera)\//.test(i) && i !== '@grover/device-protocol') ||
            /(^|\/)(packages|apps)\//.test(i),
        )
        .map((i) => `${f}: ${i}`),
    )
    expect(bad).toEqual([])
  })
})
