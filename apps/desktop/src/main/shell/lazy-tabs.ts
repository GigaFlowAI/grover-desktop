import type { Ports } from '../compose'
import type { TabsPort } from '../../contracts/tabs'

// the shell uses the tabs port the tabs module registers, looked up at
// the moment of each call, so the shell starts (and the web app loads) before that module exists;
// a bridge call then answers `invalid` (the handler throws) instead of the app failing to open.

export function lazyTabs(ports: Ports): TabsPort {
  const p = (): TabsPort => ports.need('tabs')
  return {
    open: (i) => p().open(i),
    list: () => p().list(),
    show: (id, r) => p().show(id, r),
    hide: (id) => p().hide(id),
    close: (id) => p().close(id),
    act: (id, a) => p().act(id, a),
    snapshot: (id) => p().snapshot(id),
    capture: (id, o) => p().capture(id, o),
    input: (id, e) => p().input(id, e),
    onInput(l) {
      try {
        return p().onInput(l)
      } catch {
        return () => undefined
      }
    },
    isViewPage: (id) => {
      try {
        return p().isViewPage(id)
      } catch {
        return false
      }
    },
    events(l) {
      try {
        return p().events(l)
      } catch {
        return () => undefined
      }
    },
  }
}
