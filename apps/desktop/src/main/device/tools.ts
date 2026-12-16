import type { TabId } from '../../contracts/bridge'
import {
  LOCAL_FRAME_MAX,
  TAB_TOOLS,
  toolCallResultSchema,
  type ToolAnswer,
  type ToolCallResult,
} from '../../contracts/device'
import type { TabAction, TabFailure, TabsPort } from '../../contracts/tabs'
import { FRAME_SHOT } from '../capture/frames'
import { createMasker, type Masker } from '../capture/mask'
import { settle } from '../capture/settle'
import type { Log } from '../compose'

// the tab tools, as the cloud calls them.
// Reads (`readOnlyHint: true`) change nothing and carry no proof; acts settle with one.
// A stale ref is refused and no input is sent. There is no `evaluate`.

/** A screenshot answer is base64 in `data` (200,000 characters at most), so its JPEG stays small. */
const SCREENSHOT_SHOT = { ...FRAME_SHOT, quality: 60, maxBytes: 140 * 1024 } as const
const DATA_MAX = 200_000
/** The whole answer stays under the socket's frame limit with room for the frame's own fields. */
const ANSWER_MAX = LOCAL_FRAME_MAX - 64 * 1024

export interface ToolOutcome {
  readonly result: ToolCallResult
  /** The tab the call was about, when it has one. */
  readonly tab?: TabId
  /** The failure code, when the call failed. */
  readonly code?: string
}

export interface Tools {
  call(name: string, args: Readonly<Record<string, unknown>>): Promise<ToolOutcome>
  /** The masker of a tab (secret refs and what was typed into them), for summaries and notices. */
  masker(tab: TabId): Masker | undefined
  forget(tab: TabId): void
}

export interface ToolsDeps {
  readonly tabs: TabsPort
  readonly log: Log
  /** A step began on a tab (opens, closes, every call): restarts its idle clock. */
  readonly touched?: (tab: TabId) => void
}

const text = (t: string): ToolCallResult['content'] => [{ type: 'text', text: t.slice(0, 2000) }]

function failed(code: string, message?: string, tab?: TabId): ToolOutcome {
  const body = JSON.stringify({ code, ...(message ? { message } : {}) })
  return { result: { content: text(body), isError: true }, code, ...(tab ? { tab } : {}) }
}
const fromFailure = (f: TabFailure, tab?: TabId): ToolOutcome => failed(f.code, f.message, tab)

function answer(a: ToolAnswer, shown: string, tab?: TabId): ToolOutcome {
  return { result: { content: text(shown), structuredContent: a }, ...(tab ? { tab } : {}) }
}

export function createTools(d: ToolsDeps): Tools {
  const maskers = new Map<TabId, Masker>()
  const maskerOf = (tab: TabId): Masker => {
    let m = maskers.get(tab)
    if (!m) maskers.set(tab, (m = createMasker()))
    return m
  }

  /** An answer too large for one frame loses its proof, never its data. */
  function fit(o: ToolOutcome, tool: string): ToolOutcome {
    const sc = o.result.structuredContent
    if (!sc?.proof || JSON.stringify(o.result).length <= ANSWER_MAX) return o
    d.log('proof_missing', { tool, why: 'too_large' })
    const rest = { ...sc }
    delete rest.proof
    return { ...o, result: { ...o.result, structuredContent: rest } }
  }

  async function run(name: string, input: Record<string, unknown>): Promise<ToolOutcome> {
    const def = TAB_TOOLS.find((t) => t.name === name)
    if (!def) return failed('unknown_tool', `no tool ${name.slice(0, 60)}`)
    const parsed = def.input.safeParse(input)
    if (!parsed.success) return failed('invalid', parsed.error.issues[0]?.message)
    const a = parsed.data as Record<string, unknown> & { tab?: TabId }
    const tab = a.tab
    if (tab !== undefined) {
      // An id nobody opened gets no idle timer or masker (and no port call).
      if (!(await d.tabs.list()).some((v) => v.id === tab))
        return failed('not_found', undefined, tab)
      d.touched?.(tab)
    }
    const act = (action: TabAction): ReturnType<typeof settle> =>
      settle({ tabs: d.tabs, masker: maskerOf(tab ?? ''), log: d.log }, tab ?? '', action)

    switch (name) {
      case 'tab_open': {
        const r = await d.tabs.open({
          title: a['title'] as string,
          url: a['url'] as string,
          ...(a['profile'] ? { profile: a['profile'] as 'default' | 'ephemeral' } : {}),
        })
        if (!r.ok) return fromFailure(r)
        d.touched?.(r.id)
        return answer({ data: JSON.stringify({ tab: r.id }), links: [] }, `opened ${r.id}`, r.id)
      }
      case 'tab_list': {
        const views = await d.tabs.list()
        const data = JSON.stringify(views.map((v) => ({ tab: v.id, title: v.title, url: v.url })))
        return answer({ data: data.slice(0, DATA_MAX), links: [] }, `${views.length} tabs`)
      }
      case 'tab_finish': {
        const known = (await d.tabs.list()).some((v) => v.id === tab)
        if (!known) return failed('not_found', undefined, tab)
        return answer({ data: 'ok', links: [] }, `finished ${a['outcome'] as string}`, tab)
      }
      case 'tab_close': {
        const r = await d.tabs.close(tab ?? '')
        maskers.delete(tab ?? '')
        return r.ok ? answer({ data: 'ok', links: [] }, 'closed', tab) : fromFailure(r, tab)
      }
      case 'snapshot': {
        const r = await d.tabs.snapshot(tab ?? '')
        if (!r.ok) return fromFailure(r, tab)
        const lines = maskerOf(tab ?? '')
          .lines(r.lines)
          .join('\n')
          .slice(0, DATA_MAX)
        return answer({ data: lines, links: [] }, `${r.lines.length} lines`, tab)
      }
      case 'screenshot': {
        const r = await d.tabs.capture(tab ?? '', SCREENSHOT_SHOT)
        if (!r.ok) return fromFailure(r, tab)
        return answer({ data: r.jpeg, links: [] }, `screenshot ${r.width}x${r.height}`, tab)
      }
      case 'navigate':
        return settled(
          await act(
            a['url'] !== undefined
              ? { type: 'navigate', url: a['url'] as string }
              : { type: 'history', step: a['history'] as 'back' | 'forward' | 'reload' },
          ),
          tab,
        )
      default: {
        // read, scroll, wait_for, click, type, select, press: the same names as the port's actions
        const rest = { ...a }
        delete (rest as { tab?: unknown }).tab
        return settled(await act({ type: name, ...rest } as TabAction), tab)
      }
    }
  }

  const settled = (r: Awaited<ReturnType<typeof settle>>, tab: TabId | undefined): ToolOutcome => {
    if (!r.ok) return fromFailure(r, tab)
    const a: ToolAnswer = {
      ...(r.data === undefined ? {} : { data: r.data.slice(0, DATA_MAX) }),
      links: r.links,
      ...(r.proof ? { proof: r.proof } : {}),
    }
    return answer(a, r.data?.slice(0, 500) ?? `done: ${r.url}`, tab)
  }

  return {
    async call(name, args) {
      try {
        const out = fit(await run(name, { ...args }), name)
        return { ...out, result: toolCallResultSchema.parse(out.result) }
      } catch (e) {
        d.log('tool_error', { tool: name, error: e instanceof Error ? e.name : 'error' })
        return failed('failed')
      }
    },
    masker: (tab) => maskers.get(tab),
    forget: (tab) => void maskers.delete(tab),
  }
}
