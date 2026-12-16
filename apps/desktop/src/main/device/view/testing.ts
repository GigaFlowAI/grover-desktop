import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  readViewAnswer,
  type Manifest,
  type ViewMethod,
  type ViewRead,
} from '@grover/device-protocol'
import { fakeTabs, type FakePage, type FakeTabs } from '../../../fakes'
import { tabsManifest } from '../testing'
import { memoryCookies } from './cookies'
import { createViewHost, type ViewHost } from './host'

// what the view specs share: a view host over
// `fakeTabs`, the protocol's 1.3 fixtures (read as files), and a call that answers the way
// the cloud reads it (`readViewAnswer`).

export const FIXTURES = join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  '..',
  'packages',
  'device-protocol',
  'fixtures',
  '1.3',
)
export const readFixture = (p: string): Record<string, unknown> =>
  JSON.parse(readFileSync(join(FIXTURES, p), 'utf8')) as Record<string, unknown>

/** The fixtures' session key. */
export const SESSION = '4f1c2d3e5a6b7c8d9e0f1a2b3c4d5e6f'
export const SITE = 'https://example.com/'
export const DOCS = 'https://example.org/docs'
export const BLOCKED = ['trygrover.ai']

export const FORM: FakePage = {
  title: 'Example',
  lines: [
    '- heading "Example"',
    '- link "More information" [ref=e1]',
    '- textbox "Search" [ref=e2]',
    '- textbox "Password" [ref=e3]',
    '- textbox "Code" protected [ref=e4]',
    '- button "Go" [ref=e5]',
  ],
}

export interface ViewRig {
  readonly tabs: FakeTabs
  readonly cookies: ReturnType<typeof memoryCookies>
  readonly host: ViewHost
  /** The clock the host reads (ms). */
  clock: number
  call<M extends ViewMethod>(m: M, args: unknown): Promise<ViewRead<M>>
  /** Opens the session and one page of SITE; answers the page id. */
  page(profile?: 'me' | 'ephemeral'): Promise<string>
}

export function viewRig(pages: Record<string, FakePage> = {}): ViewRig {
  const tabs = fakeTabs({ [SITE]: FORM, [DOCS]: { title: 'Docs', lines: [] }, ...pages })
  const cookies = memoryCookies()
  const rig: ViewRig = {
    tabs,
    cookies,
    clock: 1_000_000,
    host: null as unknown as ViewHost,
    async call(m, args) {
      return readViewAnswer(m, (await rig.host.call(m, args)) as never)
    },
    async page(profile = 'ephemeral') {
      await rig.call('view_session_open', {
        session: SESSION,
        profile,
        viewport: { width: 1280, height: 800 },
        blocked: BLOCKED,
      })
      const p = await rig.call('view_page_open', { session: SESSION, url: SITE })
      if (!p.ok) throw new Error(`page_open: ${p.code}`)
      return p.value.id
    },
  }
  ;(rig as { host: ViewHost }).host = createViewHost({
    tabs,
    cookies,
    log: () => undefined,
    now: () => rig.clock,
    sweepMs: 0,
  })
  return rig
}

/** a desktop's manifest with the view host ready. */
export function viewManifest(): Manifest {
  const m = tabsManifest()
  return {
    ...m,
    capabilities: {
      ...m.capabilities,
      'browser.view': { version: 1, on: true, paused: false, permissions: {} },
    },
  }
}
