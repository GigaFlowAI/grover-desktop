import type { PermissionState } from '@grover/device-protocol'
import type { MessagesControl, PartStatus } from '../main/messages/setup'

// the Messages part's control port, in memory. It
// records each command, turns on with a fake confirm, and lets a spec grant a permission the way
// System Settings would. Content never enters it: it holds states only, like the real part.

export interface FakeMessagesPart extends MessagesControl {
  /** Every command and call, in order (`enable`, `disable`, `pause`, `check_automation`…). */
  readonly calls: string[]
  state(): PartStatus
  grant(p: 'full_disk_access' | 'automation_messages', to?: PermissionState): void
  set(over: Partial<PartStatus>): void
}

export function fakeMessagesPart(
  o: { readonly answer?: Awaited<ReturnType<MessagesControl['enable']>> } = {},
): FakeMessagesPart {
  let s: PartStatus = {
    enabled: false,
    running: false,
    paused: false,
    fullDiskAccess: 'missing',
    automation: 'unknown',
    background: 'allowed',
    extraGrant: false,
    failed: false,
  }
  const calls: string[] = []
  return {
    calls,
    state: () => s,
    grant(p, to = 'granted') {
      s = p === 'full_disk_access' ? { ...s, fullDiskAccess: to } : { ...s, automation: to }
    },
    set(over) {
      s = { ...s, ...over }
    },
    status: () => Promise.resolve({ ...s }),
    enable() {
      calls.push('enable')
      const answer = o.answer ?? 'ok'
      if (answer === 'ok') s = { ...s, enabled: true, running: true }
      return Promise.resolve(answer)
    },
    disable() {
      calls.push('disable')
      s = { ...s, enabled: false, running: false, paused: false }
      return Promise.resolve()
    },
    send(command) {
      calls.push(command)
      if (command === 'pause' || command === 'resume') s = { ...s, paused: command === 'pause' }
      return Promise.resolve()
    },
  }
}
