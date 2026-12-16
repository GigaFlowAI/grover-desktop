import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import {
  adapterCapabilities,
  agentAdapterDescriptorSchema,
  detected,
  MCP_SERVER,
  planEnvNames,
  SESSION_TOKEN_ENV,
  SESSION_TOOLS,
  type AgentAdapter,
  type LaunchContext,
  type LaunchPlan,
} from '../contracts/agent-adapter'
import { checkImplements } from '../contracts/implements'
import { isInsideRoot, isUnder } from '../contracts/paths'
import { PACKAGE_ROOT } from './folders'
import { mcpFormatReader } from './mcp-formats'

// The AgentAdapter@1 conformance kit: every registered adapter passes it, with no test
// row to add (`agent-adapter.kit.spec.ts` loops over the registry). It checks the descriptor, that
// `launch` is pure, and the plan against the descriptor, over two contexts that differ in every
// field: instructions and the first turn where declared, one MCP server `grover` at the context's
// URL in the declared format (read by that format's reader) naming only the three tools, the token
// only by reference from the config dir, env only declared names, the idle hook iff declared, and
// nothing of one context left in the other's plan.

export interface AdapterKitOptions {
  /** The adapter's own folder (`adapters/<id>/`, or a fake's), read for its imports. */
  readonly folder: string
}

/** Made-up values: none of them is text any model sees. */
export const KIT_CONTEXT: LaunchContext = {
  workspaceDir: '/sessions/s-kit/workspace',
  configDir: '/sessions/s-kit/config',
  idleFile: '/sessions/s-kit/config/idle',
  chat: { id: 'chat-kit', name: 'Kit chat' },
  mcpUrl: 'https://grover.example.test/api/v1/mcp',
  tokenEnv: SESSION_TOKEN_ENV,
  instructions: 'kit-instructions-4f1c',
  firstTurn: 'kit-first-turn-9a2e',
}

/** A second context, different in every field, so a plan that ignores one shows. */
export const KIT_CONTEXT_B: LaunchContext = {
  workspaceDir: '/runs/r-b7/ws',
  configDir: '/runs/r-b7/agent-config',
  idleFile: '/runs/r-b7/agent-config/waiting',
  chat: { id: 'chat-b7', name: 'Second chat' },
  mcpUrl: 'https://other.example.test/mcp/b7',
  tokenEnv: 'GROVER_KIT_TOKEN_B7',
  instructions: 'kit-instructions-b7d3',
  firstTurn: 'kit-first-turn-b7e5',
}

/** The context's values a plan may carry: each must come from the context it was given. */
const contextValues = (c: LaunchContext): string[] => [
  c.workspaceDir,
  c.configDir,
  c.idleFile,
  c.chat.id,
  c.chat.name,
  c.mcpUrl,
  c.tokenEnv,
  c.instructions,
  c.firstTurn,
]

/** Modules a pure `launch` may not import, and globals it may not read. */
const IMPURE_IMPORT =
  /(?:from\s+|require\(\s*|import\(\s*)['"](?:node:)?(?:fs|fs\/promises|child_process|net|http|https|http2|dgram|dns|tls|os|worker_threads|cluster)['"]/
const IMPURE_GLOBAL = /\bprocess\.|\bfetch\(|\bDate\.now\(|\bnew Date\(|\bMath\.random\(/
const IMPORT_SPEC = /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm

/** The contracts an adapter may import from outside its folder. */
export const CONTRACTS_DIR = join(PACKAGE_ROOT, 'src', 'contracts')

/** A file's relative imports that leave its adapter's folder for anywhere but the contracts. */
export function strayImports(file: string, text: string, folder: string): string[] {
  return [...text.matchAll(IMPORT_SPEC)]
    .map((m) => m[1] ?? '')
    .filter((spec) => spec.startsWith('.'))
    .filter((spec) => {
      const to = resolve(dirname(file), spec)
      return !isUnder(to, folder) && !isUnder(to, CONTRACTS_DIR)
    })
}

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) return name === 'fixtures' ? [] : sourceFiles(p)
    return /\.(ts|js|mjs|cjs)$/.test(name) && !/\.spec\.ts$/.test(name) ? [p] : []
  })

const deepFreeze = <T>(v: T): T => {
  if (v && typeof v === 'object') {
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k])
    Object.freeze(v)
  }
  return v
}

/** Every `grover_…` tool word in a text (an `mcp__grover__x` name counts as `x`). */
const toolWords = (text: string): string[] =>
  [...text.matchAll(/(?<![a-z0-9])grover_(?=[a-z])[a-z]+(?:_[a-z]+)*/g)].map((m) => m[0])

/** Whether a text names an env var by reference (`$NAME`, `${NAME}`) or by name. */
const namesEnv = (text: string, name: string): boolean =>
  new RegExp(`(?<![A-Za-z0-9_])${name}(?![A-Za-z0-9_])`).test(text)

/** Everything of a plan a context value could land in. */
const planText = (p: LaunchPlan): string =>
  [
    ...p.argv,
    ...Object.entries(p.env).flat(),
    ...p.files.flatMap((f) => [f.path, f.text]),
    ...p.typeAfterStart,
  ].join('\n')

export function agentAdapterKit(adapter: AgentAdapter, o: AdapterKitOptions): void {
  const d = adapter.descriptor
  const caps = adapterCapabilities(d)
  const freeze = (c: LaunchContext) => deepFreeze({ ...c, chat: { ...c.chat } })
  const texts = (p: LaunchPlan) => [...p.argv, ...p.files.map((f) => f.text)].join('\n')

  describe(`${d.id}: the AgentAdapter@1 kit`, () => {
    it('the descriptor is valid AgentAdapter@1 and declares a known major', () => {
      expect(() => agentAdapterDescriptorSchema.parse(d)).not.toThrow()
      expect(checkImplements('agent-adapter', d.implements).major).toBe(1)
    })

    it('launch is pure: its folder imports no fs, process or network module, nothing outside itself but the contracts, and reads no clock', () => {
      const files = sourceFiles(o.folder)
      expect(files.length).toBeGreaterThan(0)
      for (const f of files) {
        const text = readFileSync(f, 'utf8')
        const file = relative(o.folder, f)
        expect({
          file,
          impure: IMPURE_IMPORT.test(text),
          global: IMPURE_GLOBAL.exec(text)?.[0] ?? null,
          stray: strayImports(f, text, o.folder),
        }).toEqual({ file, impure: false, global: null, stray: [] })
      }
    })

    it('the declared MCP config format has a reader in the kit', () => {
      if (!caps.mcp) return
      expect(() => mcpFormatReader(caps.mcp?.configFormat ?? '')).not.toThrow()
    })

    it('detect reads a version, and says the install line when the agent is missing', () => {
      expect(detected(d, { code: 0, stdout: `${d.name} 999.0.0\n` })).toEqual({
        state: 'ready',
        version: '999.0.0',
      })
      expect(detected(d, { code: 127, stdout: '' })).toEqual({
        state: 'missing',
        fix: d.detect.install,
      })
    })

    it('two contexts give two plans, each carrying its own context and nothing of the other', () => {
      const a = adapter.launch(freeze(KIT_CONTEXT))
      const b = adapter.launch(freeze(KIT_CONTEXT_B))
      expect(a).not.toEqual(b)
      const inA = planText(a)
      const inB = planText(b)
      for (const v of contextValues(KIT_CONTEXT))
        expect({ v, inB: inB.includes(v) }).toEqual({ v, inB: false })
      for (const v of contextValues(KIT_CONTEXT_B))
        expect({ v, inA: inA.includes(v) }).toEqual({ v, inA: false })
    })

    for (const [label, context] of [
      ['context A', KIT_CONTEXT],
      ['context B', KIT_CONTEXT_B],
    ] as const)
      describe(label, () => {
        const ctx = freeze(context)
        const plan = (): LaunchPlan => adapter.launch(ctx)

        it('the same context gives the same plan, and launch changes nothing it is given (it is frozen)', () => {
          expect(plan()).toEqual(plan())
        })

        it('the instructions and the first turn reach the agent where the descriptor says', () => {
          const p = plan()
          const typed = p.typeAfterStart.join('\n')
          if (caps.instructions === 'flag') expect(p.argv).toContain(ctx.instructions)
          if (caps.instructions === 'file')
            expect(p.files.some((f) => f.text.includes(ctx.instructions))).toBe(true)
          if (caps.instructions === 'first-turn') {
            expect(p.typeAfterStart[0]).toContain(ctx.instructions)
            expect(p.argv.join('\n')).not.toContain(ctx.instructions)
          }
          if (caps.firstTurn === 'argv') {
            expect(p.argv).toContain(ctx.firstTurn)
            expect(typed).not.toContain(ctx.firstTurn)
          } else expect(p.typeAfterStart.at(-1)).toContain(ctx.firstTurn)
          const typesSomething = caps.instructions === 'first-turn' || caps.firstTurn === 'typed'
          expect(p.typeAfterStart.length > 0).toBe(typesSomething)
        })

        it('one MCP server, grover, at the context URL, in the declared format, from the config dir', () => {
          const mcp = caps.mcp
          if (!mcp) return
          const read = mcpFormatReader(mcp.configFormat)
          const p = plan()
          const configs = p.files
            .map((f) => ({ f, servers: read(f.text) }))
            .filter((x) => x.servers !== null)
          expect(configs).toHaveLength(1)
          const config = configs[0]
          if (!config?.servers) throw new Error('no MCP config in the plan')
          const { f, servers } = config
          expect(f.root).toBe('config')
          expect(servers.map((s) => s.name)).toEqual([MCP_SERVER])
          const server = servers[0]
          expect(server?.url).toBe(ctx.mcpUrl)
          expect(mcp.transports).toContain(server?.transport)
          expect(['http', 'sse']).toContain(server?.transport)
          if (mcp.auth === 'header')
            expect(
              Object.values(server?.headers ?? {}).some((v) => namesEnv(v, ctx.tokenEnv)),
            ).toBe(true)
          if (mcp.auth === 'env-bearer') expect(namesEnv(f.text, ctx.tokenEnv)).toBe(true)
        })

        it('the plan names only the three Grover tools, and all three where it limits tools', () => {
          const p = plan()
          for (const w of toolWords(texts(p))) expect(SESSION_TOOLS).toContain(w)
          if (caps.mcp && caps.toolLimit !== 'none')
            for (const name of Object.values(caps.mcp.tools)) expect(texts(p)).toContain(name)
        })

        it('the token is never in argv or a workspace file: env only, named from the config dir', () => {
          const p = plan()
          for (const a of p.argv) expect(namesEnv(a, ctx.tokenEnv)).toBe(false)
          expect(Object.keys(p.env)).not.toContain(ctx.tokenEnv)
          for (const f of p.files) {
            expect(isInsideRoot(f.path)).toBe(true)
            if (namesEnv(f.text, ctx.tokenEnv)) expect(f.root).toBe('config')
          }
          // Config files hold the agent's settings; none may be laid out under the workspace root.
          const mcp = caps.mcp
          if (mcp)
            for (const f of p.files.filter((x) => x.root === 'workspace'))
              expect(mcpFormatReader(mcp.configFormat)(f.text)).toBeNull()
        })

        it('the plan sets only the env names its descriptor declares', () => {
          const allowed = planEnvNames(d)
          for (const name of Object.keys(plan().env)) expect(allowed).toContain(name)
        })

        it('the idle file is written by a hook or notify program iff the descriptor says so', () => {
          const p = plan()
          const referenced = [...p.argv, ...p.files.map((f) => f.text)].some((t) =>
            t.includes(ctx.idleFile),
          )
          expect(referenced).toBe(caps.idle.signal !== 'output-quiet')
        })
      })
  })
}
