import {
  VIEW_INPUTS,
  VIEW_PAGES_MAX,
  viewResult,
  type ViewAnswer,
  type ViewFailureCode,
  type ViewMethod,
  type ViewProfile,
} from '@grover/device-protocol'
import type { TabId } from '../../../contracts/bridge'
import {
  MAX_LIVE_TABS,
  TAB_IDLE_MS,
  type TabAction,
  type TabFailure,
  type TabsPort,
} from '../../../contracts/tabs'
import { refusedAddress } from '../../../contracts/view-address'
import type { Log } from '../../compose'
import { isTabPartition, viewPartitionFor } from '../../tabs/partitions'
import { memoryCookies, type ViewCookies } from './cookies'
import { isTextRef, toViewSnapshot } from './snapshot'

// the desktop as a host of
// Grover's view. It answers the `browser.view` methods for the cloud's view host and adds nothing
// else: no UI, no agent, no listener. It keeps no view state beyond its sessions' pages:
// the session's trail, driver and cards are the cloud's. A view page is a tab of the tabs port
// opened with the session's partition and marked a view page, kept apart from the agent's work
// tabs both ways: the work-tab tools never see one, and a view method never reaches a
// work tab (`no_page`). Every act runs only from a plan the person confirmed in the cloud
// (`view_act_plan`); this file never acts on its own.

export type ViewToolResult = ReturnType<typeof viewResult>

export interface ViewHostDeps {
  readonly tabs: TabsPort
  /** the partitions' cookie store (Electron's in the app; in memory by default). */
  readonly cookies?: ViewCookies
  readonly log: Log
  readonly now?: () => number
  /** a session that hears no call for this long closes itself. */
  readonly idleMs?: number
  /** How often idle sessions are looked for; 0 turns the sweep off (a spec calls `sweepIdle`). */
  readonly sweepMs?: number
}

export interface ViewHost {
  /** One view method's `tools/call` result (the answer or the failure as JSON text). */
  call(name: ViewMethod, args: unknown): Promise<ViewToolResult>
  /** True for a tab id that is or was a view page (never a work tab; tab ids are never reused). */
  isViewTab(tab: TabId): boolean
  /** closes every session idle for `idleMs`. */
  sweepIdle(): Promise<void>
  /** The app is stopping: the sweep stops (the tabs port closes the views). */
  stop(): void
}

interface Session {
  readonly key: string
  readonly profile: ViewProfile
  readonly partition: string
  readonly blocked: readonly string[]
  readonly pages: Set<TabId>
  lastCall: number
}

class Refused extends Error {
  constructor(readonly code: ViewFailureCode) {
    super(code)
  }
}

/** A tabs port failure in the view's words. */
function codeOf(f: TabFailure): ViewFailureCode {
  switch (f.code) {
    case 'stale_ref':
    case 'busy':
    case 'timeout':
    case 'refused_address':
    case 'download_refused':
      return f.code
    case 'invalid':
      return 'invalid'
    default:
      return 'no_page' // not_found, a crashed or detached page: the page is gone
  }
}

const TITLE = 'Grover’s view'

export function createViewHost(d: ViewHostDeps): ViewHost {
  const now = d.now ?? Date.now
  const cookies = d.cookies ?? memoryCookies()
  const idleMs = d.idleMs ?? TAB_IDLE_MS
  const sessions = new Map<string, Session>()
  /** Every view page's tab id and its session (including one being opened). */
  const pagesOf = new Map<TabId, string>()
  /** Every tab id that was ever a view page, so its last event is never taken for a work tab's. */
  const ever = new Set<TabId>()

  d.tabs.events((e) => {
    if (e.type === 'changed') return
    const key = pagesOf.get(e.id)
    if (key === undefined) return
    pagesOf.delete(e.id)
    sessions.get(key)?.pages.delete(e.id)
  })

  const sessionOf = (key: string): Session => {
    const s = sessions.get(key)
    if (!s) throw new Refused('no_pane')
    s.lastCall = now()
    return s
  }
  const pageOf = (s: Session, page: TabId): TabId => {
    if (!s.pages.has(page)) throw new Refused('no_page')
    return page
  }
  const ok = <R extends { readonly ok: boolean }>(r: R): Exclude<R, TabFailure> => {
    if (!r.ok) throw new Refused(codeOf(r as unknown as TabFailure))
    return r as Exclude<R, TabFailure>
  }
  const pageView = async (page: TabId): Promise<ViewAnswer<'view_page_open'>> => {
    const v = (await d.tabs.list()).find((t) => t.id === page)
    if (!v) throw new Refused('no_page')
    return { id: v.id, title: v.title.slice(0, 300), url: v.url.slice(0, 2000) }
  }
  const snapshot = async (page: TabId): Promise<ViewAnswer<'view_snapshot'>> =>
    toViewSnapshot(ok(await d.tabs.snapshot(page)))

  async function close(s: Session): Promise<void> {
    sessions.delete(s.key)
    for (const page of [...s.pages]) {
      pagesOf.delete(page)
      await d.tabs.close(page)
    }
    s.pages.clear()
    // an in-memory profile is gone with its session; `me` is the person's and stays.
    if (s.profile === 'ephemeral') await cookies.clear(s.partition).catch(() => undefined)
  }

  /** the plan runs against the page it was made from, in order, stopping at a failure. */
  async function actPlan(
    page: TabId,
    plan: { snapshot: string; acts: readonly ViewPlanAct[] },
  ): Promise<ViewAnswer<'view_act_plan'>> {
    const before = await snapshot(page)
    // a page that changed since the plan's snapshot gets no input at all.
    if (before.hash !== plan.snapshot) throw new Refused('stale_ref')
    const lines = new Map(before.lines.map((l) => [l.ref, l]))
    for (const a of plan.acts) {
      if (a.kind === 'press') continue
      const line = lines.get(a.ref)
      if (!line || isTextRef(a.ref)) throw new Refused('stale_ref')
      // Grover never types into a password, one-time-code or card field.
      if (a.kind === 'type' && line.role === 'password') throw new Refused('masked_field')
    }
    let done = 0
    for (const a of plan.acts) {
      const action: TabAction =
        a.kind === 'press'
          ? { type: 'press', key: a.key }
          : a.kind === 'click'
            ? { type: 'click', ref: a.ref }
            : a.kind === 'type'
              ? { type: 'type', ref: a.ref, text: a.text }
              : { type: 'select', ref: a.ref, value: a.value }
      const r = await d.tabs.act(page, action)
      if (!r.ok) throw new Refused(codeOf(r)) // the first failure stops the plan
      done += 1
    }
    return { done, snapshot: await snapshot(page) }
  }

  async function run(name: ViewMethod, raw: unknown): Promise<ViewAnswer<ViewMethod>> {
    const parsed = VIEW_INPUTS[name].safeParse(raw)
    if (!parsed.success) throw new Refused('invalid')
    const a = parsed.data as Record<string, unknown> & {
      session: string
      page: TabId
    }
    switch (name) {
      case 'view_session_open': {
        const open = sessions.get(a.session)
        if (open) {
          open.lastCall = now()
          return { session: open.key }
        }
        // the device's 8 live views are shared with the work tabs.
        if ((await d.tabs.list()).length >= MAX_LIVE_TABS) throw new Refused('busy')
        const profile = a['profile'] as ViewProfile
        const partition = viewPartitionFor(profile)
        if (!isTabPartition(partition)) throw new Refused('invalid')
        sessions.set(a.session, {
          key: a.session,
          profile,
          partition,
          blocked: a['blocked'] as string[],
          pages: new Set(),
          lastCall: now(),
        })
        return { session: a.session }
      }
      case 'view_session_close': {
        const s = sessions.get(a.session)
        if (s) await close(s) // a session already gone is no error
        return { ok: true }
      }
      case 'view_sessions':
        return { sessions: [...sessions.keys()].slice(0, 64) }
      case 'view_page_open': {
        const s = sessionOf(a.session)
        if (s.pages.size >= VIEW_PAGES_MAX) throw new Refused('too_many_pages')
        const url = (a['url'] as string | undefined) ?? 'about:blank'
        if (refusedAddress(url, s.blocked)) throw new Refused('refused_address')
        let created: TabId | null = null
        const r = await d.tabs.open(
          { title: TITLE, url },
          {
            partition: s.partition,
            view: {
              blocked: s.blocked,
              onCreated: (id) => {
                created = id
                ever.add(id)
                pagesOf.set(id, s.key)
              },
            },
          },
        )
        if (!r.ok) {
          if (created !== null) pagesOf.delete(created)
          throw new Refused(codeOf(r))
        }
        ever.add(r.id)
        pagesOf.set(r.id, s.key)
        s.pages.add(r.id)
        return pageView(r.id)
      }
      case 'view_page_close': {
        const s = sessionOf(a.session)
        const page = pageOf(s, a.page)
        s.pages.delete(page)
        pagesOf.delete(page)
        await d.tabs.close(page)
        return { ok: true }
      }
      case 'view_pages': {
        const s = sessionOf(a.session)
        const pages = (await d.tabs.list())
          .filter((t) => s.pages.has(t.id))
          .map((v) => ({ id: v.id, title: v.title.slice(0, 300), url: v.url.slice(0, 2000) }))
        return { pages }
      }
      case 'view_navigate': {
        const s = sessionOf(a.session)
        const page = pageOf(s, a.page)
        const url = a['url'] as string | undefined
        // the address rule before anything loads (redirects are the pane's guard's).
        if (url !== undefined && refusedAddress(url, s.blocked))
          throw new Refused('refused_address')
        const step = a['history'] as 'back' | 'forward' | 'reload' | undefined
        ok(
          await d.tabs.act(
            page,
            url !== undefined
              ? { type: 'navigate', url }
              : { type: 'history', step: step ?? 'reload' },
          ),
        )
        return pageView(page)
      }
      case 'view_snapshot':
        return snapshot(pageOf(sessionOf(a.session), a.page))
      case 'view_act_plan': {
        const s = sessionOf(a.session)
        return actPlan(pageOf(s, a.page), a as unknown as ViewPlanInput)
      }
      case 'view_input': {
        const s = sessionOf(a.session)
        ok(await d.tabs.input(pageOf(s, a.page), a['input'] as ViewPlanInputEvent))
        return { ok: true }
      }
      case 'view_profile_state': {
        const s = sessionOf(a.session)
        const site = a['site'] as string
        // the person's own sign-ins never leave this computer and nothing is put in them.
        if (s.profile === 'me') return { site, cookies: {} }
        const state = a['state'] as { cookies: Record<string, string> } | undefined
        if (state) await cookies.set(s.partition, site, state.cookies)
        return { site, cookies: await cookies.get(s.partition, site) }
      }
    }
  }

  const every = d.sweepMs ?? 60_000
  let timer: ReturnType<typeof setInterval> | null = null
  const host: ViewHost = {
    async call(name, args) {
      try {
        return viewResult(await run(name, args))
      } catch (e) {
        if (e instanceof Refused) return viewResult({ code: e.code }, true)
        d.log('view_call_failed', { method: name, error: e instanceof Error ? e.name : 'error' })
        return viewResult({ code: 'invalid' }, true)
      }
    },
    isViewTab: (tab) => ever.has(tab),
    async sweepIdle() {
      const t = now()
      for (const s of [...sessions.values()])
        if (t - s.lastCall >= idleMs) {
          d.log('view_session_idle')
          await close(s)
        }
    },
    stop() {
      if (timer) clearInterval(timer)
      timer = null
    },
  }
  if (every > 0) {
    timer = setInterval(() => void host.sweepIdle(), every)
    timer.unref()
  }
  return host
}

type ViewPlanInput = { snapshot: string; acts: readonly ViewPlanAct[] }
type ViewPlanAct =
  | { kind: 'click'; ref: string }
  | { kind: 'type'; ref: string; text: string }
  | { kind: 'select'; ref: string; value: string }
  | { kind: 'press'; key: string }
type ViewPlanInputEvent = Parameters<TabsPort['input']>[1]
