import type { TabId } from '../../../contracts/bridge'
import type { TabFailure, TabsPort } from '../../../contracts/tabs'

// the agent's work tabs, without the view's pages. Grover's
// tab tools run on this port: a view page is not listed, and every call on one answers
// `not_found`, like a tab nobody opened, so the work-tab tools can never read or act on a page
// the person watches in Grover's view (it is acted on only through a confirmed plan).

const notFound: TabFailure = { ok: false, code: 'not_found' }

export function workTabs(tabs: TabsPort, isView: (tab: TabId) => boolean): TabsPort {
  const gone = (id: TabId): boolean => isView(id)
  const no = (): Promise<TabFailure> => Promise.resolve(notFound)
  return {
    open: (input) => tabs.open(input),
    list: async () => (await tabs.list()).filter((t) => !isView(t.id)),
    show: (id, rect) => (gone(id) ? no() : tabs.show(id, rect)),
    hide: (id) => (gone(id) ? no() : tabs.hide(id)),
    close: (id) => (gone(id) ? no() : tabs.close(id)),
    act: (id, action) => (gone(id) ? no() : tabs.act(id, action)),
    snapshot: (id) => (gone(id) ? no() : tabs.snapshot(id)),
    capture: (id, o) => (gone(id) ? no() : tabs.capture(id, o)),
    input: (id, e) => (gone(id) ? no() : tabs.input(id, e)),
    onInput: (listener) => tabs.onInput((id) => void (isView(id) ? undefined : listener(id))),
    isViewPage: () => false, // this port has no view page
    events: (listener) =>
      tabs.events((e) => {
        if (!isView(e.type === 'changed' ? e.tab.id : e.id)) listener(e)
      }),
  }
}
