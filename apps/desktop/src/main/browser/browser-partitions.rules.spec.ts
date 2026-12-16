import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isCanvasPartition } from '../canvas/canvas-tab'
import {
  APP_PARTITION,
  BROWSER_PARTITION,
  HOST_PARTITION,
  isBrowserPartition,
  isTabPartition,
} from '../tabs/partitions'
import {
  DANA,
  fakeBrowserFiles,
  fakePersonTabs,
  fakePersonTabsWithStore,
  fakePersonViews,
  savedFileFor,
} from '../../fakes'
import { createPersonTabs } from './person-tabs'

// which session a person's browser tab
// runs in, and the wall between it and Grover's.

const place = {
  viewport: () => ({ width: 1280, height: 800 }),
  zoom: () => 1,
  offset: () => ({ x: 0, y: 0 }),
}

describe("a person tab runs in the person's profile or its own Private one", () => {
  it('a normal tab uses persist:grover-browser-me and a Private one an in-memory grover-browser-<uuid>', () => {
    const views = fakePersonViews()
    const tabs = fakePersonTabs(views)
    tabs.open({ threadId: 'th_crew', url: 'docs.example.com' })
    tabs.open({ threadId: 'th_crew', url: 'one.example.com', private: true })
    tabs.open({ threadId: 'th_crew', url: 'two.example.com', private: true })
    const [a, b, c] = views.made.map((v) => v.partition)
    expect(a).toBe(BROWSER_PARTITION)
    expect(b).toMatch(/^grover-browser-[0-9a-f-]{8,}$/)
    expect(b).not.toBe(c) // a Private tab's partition is its own
    for (const p of [a, b, c] as string[]) {
      expect(isBrowserPartition(p)).toBe(true)
      // never Grover's work-tab profile, an ephemeral work tab, the canvas or the app
      expect(p).not.toBe(HOST_PARTITION)
      expect(p).not.toBe(APP_PARTITION)
      expect(p.startsWith('grover-tab-')).toBe(false)
      expect(p.startsWith('grover-canvas-')).toBe(false)
      expect(isTabPartition(p)).toBe(false)
      expect(isCanvasPartition(p)).toBe(false)
    }
  })

  it("a pop-up shares its opener's profile", () => {
    const views = fakePersonViews()
    const tabs = fakePersonTabs(views)
    tabs.open({ threadId: 'th_crew', url: 'one.example.com', private: true })
    views.made[0]?.popup('https://pay.example.com/')
    expect(views.made[1]?.partition).toBe(views.made[0]?.partition)
  })

  it('the manager only ever picks browser partitions', () => {
    // A views factory is handed whatever partition the manager picked; assert it picked only browser ones.
    const seen: string[] = []
    const views = fakePersonViews()
    const wrap = {
      ...views,
      create: (o: Parameters<typeof views.create>[0]) => {
        seen.push(o.partition)
        return views.create(o)
      },
    }
    const tabs = createPersonTabs({ views: wrap, placement: place })
    tabs.open({ threadId: 'th_crew', url: 'a.example.com' })
    tabs.open({ threadId: 'th_crew', url: 'b.example.com', private: true })
    expect(seen.every(isBrowserPartition)).toBe(true)
  })
})

describe('a restored tab gets its profile fresh, never persist:grover-tabs-me', () => {
  it('a restored tab, even from a file that names another partition, runs in persist:grover-browser-me', async () => {
    const files = fakeBrowserFiles(
      savedFileFor(DANA, {
        th_crew: [{ url: 'https://docs.example.com/', title: 'Crew handbook' }],
      }),
    )
    const views = fakePersonViews()
    const tabs = await fakePersonTabsWithStore(views, files)
    tabs.show(tabs.list('th_crew')[0]!.id, { x: 10, y: 10, width: 400, height: 300 })
    const p = views.made[0]?.partition as string
    expect(p).toBe(BROWSER_PARTITION)
    expect(p).not.toBe(HOST_PARTITION)
    expect(isTabPartition(p)).toBe(false)
    expect(isCanvasPartition(p)).toBe(false)
  })
})

describe('the canvas is untouched, no preload, the network on', () => {
  const dir = __dirname
  const sources = readdirSync(dir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
    .map((f) => [f, readFileSync(join(dir, f), 'utf8')] as const)
  const code = (src: string): string =>
    src
      .split('\n')
      .filter(
        (l) =>
          !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/*'),
      )
      .map((l) => l.replace(/\s\/\/.*$/, '')) // a trailing comment
      .join('\n')

  it('nothing in main/browser/ imports, creates, reads or changes the canvas tab, its guard, its proxy or its session', () => {
    expect(sources.length).toBeGreaterThan(0)
    for (const [file, src] of sources) {
      const c = code(src)
      expect(c).not.toMatch(
        /canvas-tab|canvas-guard|canvas-electron|canvas-address|guardCanvas|canvasPartition/,
      )
      expect(c).not.toMatch(/setProxy|DEAD_PROXY|isCanvasPartition/)
      expect([file, /grover-canvas/.test(c)]).toEqual([file, false])
    }
  })

  it('a person tab sets no proxy and no request guard: the network is on', () => {
    const electron = code(readFileSync(join(dir, 'browser-electron.ts'), 'utf8'))
    expect(electron).not.toMatch(/setProxy|onBeforeRequest|webRequest|setWebRTCIPHandlingPolicy/)
  })

  it('built by secureView() with no preload and no bridge', () => {
    const electron = code(readFileSync(join(dir, 'browser-electron.ts'), 'utf8'))
    expect(electron).toMatch(/secureView\(\{ partition \}\)/)
    expect(electron).not.toMatch(/preload|additionalArguments|groverDesktop|contextBridge/)
    expect(electron).toMatch(/assertBrowserPartition\(partition\)/)
  })
})
