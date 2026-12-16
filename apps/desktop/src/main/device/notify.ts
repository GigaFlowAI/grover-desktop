import type { z } from 'zod'
import type { TabId, TabView } from '../../contracts/bridge'
import {
  NOTIFY,
  stepNoticeSchema,
  tabNoticeSchema,
  type DeviceNotification,
} from '../../contracts/device'
import type { TabEvent } from '../../contracts/tabs'
import type { Masker } from '../capture/mask'
import { MASK } from '../capture/mask'

// what is told to the API about every call and every
// tab change. Only ids and one masked line go up; a page's text never does.

const LINE_MAX = 80

/** A URL as origin and path only: no query, no fragment, no credentials. */
export function plainUrl(url: string): string {
  try {
    const u = new URL(url)
    return u.origin + u.pathname
  } catch {
    return url.split(/[?#]/)[0] ?? ''
  }
}

const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** The one-line summary of a call, masked: text typed into a secret field is `•••`. */
export function summaryOf(
  tool: string,
  args: Readonly<Record<string, unknown>>,
  masker: Masker | undefined,
): string {
  const str = (k: string): string => (typeof args[k] === 'string' ? args[k] : '')
  const ref = str('ref')
  const secret = masker?.isSecretRef(ref) ?? false
  const text = (s: string): string => (masker ? masker.text(s) : s)
  const quoted = (s: string): string =>
    secret ? MASK : `"${clip(text(s).replace(/\s+/g, ' '), LINE_MAX)}"`
  switch (tool) {
    case 'click':
      return `click ${ref}`
    case 'type':
      return `type ${ref} ${quoted(str('text'))}${args['submit'] === true ? ' and submit' : ''}`
    case 'select':
      return `select ${ref} ${quoted(str('value'))}`
    case 'press':
      return `press ${clip(str('key'), 40)}`
    case 'tab_open':
      return `open ${plainUrl(str('url'))}`
    case 'navigate':
      return str('url') ? `go to ${plainUrl(str('url'))}` : `go ${str('history')}`
    case 'wait_for':
      return 'wait'
    case 'tab_finish':
      return `finish ${str('outcome')}: ${clip(text(str('summary')).replace(/\s+/g, ' '), 120)}`
    default:
      return ref ? `${tool} ${ref}` : tool
  }
}

/**
 * a settled `tab_finish` says how the tab went in its own field, so the API
 * never reads it from the summary. Any other step has none.
 */
export function outcomeOf(
  tool: string,
  state: 'started' | 'settled' | 'failed',
  args: Readonly<Record<string, unknown>>,
): { readonly outcome?: 'done' | 'failed' } {
  if (tool !== 'tab_finish' || state !== 'settled') return {}
  const o = args['outcome']
  return o === 'done' || o === 'failed' ? { outcome: o } : {}
}

/** the `step` notification of a call. */
export function stepNotification(n: z.infer<typeof stepNoticeSchema>): DeviceNotification {
  return { jsonrpc: '2.0', method: NOTIFY.step, params: stepNoticeSchema.parse(n) }
}

/** the `tab` notification of a tab change. */
export function tabNotification(
  view: Pick<TabView, 'id' | 'title' | 'url' | 'loading'>,
  state: 'open' | 'closed' | 'failed',
  mask: (s: string) => string,
  reason?: 'pane_crashed' | 'idle' | 'debugger_detached',
): DeviceNotification {
  return {
    jsonrpc: '2.0',
    method: NOTIFY.tab,
    params: tabNoticeSchema.parse({
      tab: view.id,
      state,
      title: mask(view.title).slice(0, 300),
      url: plainUrl(view.url).slice(0, 2000),
      loading: view.loading,
      ...(reason ? { reason } : {}),
    }),
  }
}

/** One event of the port as a notification, or null when there is nothing to say. */
export function noticeOf(
  e: TabEvent,
  known: ReadonlyMap<TabId, TabView>,
  mask: (tab: TabId, s: string) => string,
): DeviceNotification | null {
  if (e.type === 'changed') {
    return tabNotification(e.tab, 'open', (s) => mask(e.tab.id, s))
  }
  const last = known.get(e.id) ?? { id: e.id, title: '', url: '', loading: false }
  const m = (s: string): string => mask(e.id, s)
  return e.type === 'closed'
    ? tabNotification(last, 'closed', m)
    : tabNotification(last, 'failed', m, e.reason)
}
