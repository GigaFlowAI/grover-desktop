import {
  BRIDGE_CHANNELS,
  BRIDGE_EVENTS,
  BRIDGE_VERSION,
  CAPABILITIES,
  SETUP_AREAS,
  type AppApi,
  type BridgeChannel,
  type BridgeError,
  type BrowserApi,
  type CanvasApi,
  type GroverDesktop,
  type PickApi,
  type Platform,
  type ProfileApi,
  type PtyApi,
  type ScreenApi,
  type SetupApi,
  type SetupArea,
  type UpdateApi,
} from '../contracts/bridge'
import { callChannel, isIpcError, parseEvent, type ChannelName } from '../contracts/ipc'

// `window.groverDesktop`, built from two
// functions the preload hands in (`ipcRenderer.invoke` and a subscriber), so it runs in a plain
// Node spec. Arguments are parsed before they leave, answers and pushed events before the page
// sees them; a failed call rejects with the `BridgeError` object itself.

export interface PreloadIo {
  invoke: (channel: ChannelName, raw: unknown) => Promise<unknown>
  /** Listens to a channel the main process pushes on; the callback gets the payload only. */
  subscribe: (channel: ChannelName, fn: (payload: unknown) => void) => () => void
}

export interface ShellFacts {
  readonly shell: string
  readonly platform: Platform
  /** the setup areas the main process's providers bring (`texts` only on macOS). */
  readonly setupAreas?: readonly SetupArea[]
}

export function buildApi(io: PreloadIo, facts: ShellFacts): GroverDesktop {
  const call = async <A, R>(def: BridgeChannel<A, R>, args: A): Promise<R> => {
    const out = await callChannel(io.invoke, def.channel, def.schema, args)
    // eslint-disable-next-line @typescript-eslint/only-throw-error
    if (isIpcError(out)) throw out satisfies BridgeError
    return out
  }
  return {
    bridge: { version: BRIDGE_VERSION, shell: facts.shell, platform: facts.platform },
    capabilities: CAPABILITIES,
    supports: (c) => CAPABILITIES.includes(c),
    tabs: {
      list: () => call(BRIDGE_CHANNELS.tabsList, undefined),
      show: async (id, rect) => void (await call(BRIDGE_CHANNELS.tabsShow, { id, rect })),
      hide: async (id) => void (await call(BRIDGE_CHANNELS.tabsHide, { id })),
      onChange: (fn) =>
        io.subscribe(BRIDGE_EVENTS.tabsChanged.channel, (raw) => {
          const tabs = parseEvent(BRIDGE_EVENTS.tabsChanged.payload, raw)
          if (tabs) fn(tabs)
        }),
      onInput: (fn) =>
        io.subscribe(BRIDGE_EVENTS.tabsInput.channel, (raw) => {
          const id = parseEvent(BRIDGE_EVENTS.tabsInput.payload, raw)
          if (id) fn(id)
        }),
    },
    device: { status: () => call(BRIDGE_CHANNELS.deviceStatus, undefined) },
    setup: setupApi(call, facts.setupAreas ?? []),
    profile: profileApi(call),
    canvas: canvasApi(call, io.subscribe),
    browser: browserApi(call, io.subscribe),
    pty: ptyApi(call, io.subscribe),
    app: appApi(call),
    screen: screenApi(call, io.subscribe),
    update: updateApi(call, io.subscribe),
    ...(facts.platform === 'darwin' ? { pick: pickApi(call) } : {}),
  }
}

/** `pick@1`. A refused call rejects with the `BridgeError` (`busy`, `not_found`). */
export function pickApi(call: Call): PickApi {
  const C = BRIDGE_CHANNELS
  return {
    choose: () => call(C.pickChoose, undefined),
    read: (o) => call(C.pickRead, o),
    done: async (id) => void (await call(C.pickDone, { id })),
  }
}

/** `update@1`; no call carries more than a yes or no. `onChange` hears a whole state. */
export function updateApi(call: Call, subscribe: PreloadIo['subscribe']): UpdateApi {
  const C = BRIDGE_CHANNELS
  return {
    show: (on) => call(C.updateShow, { on }),
    start: () => call(C.updateStart, undefined),
    restart: ({ stopSessions, closeTabs }) => call(C.updateRestart, { stopSessions, closeTabs }),
    onChange: (fn) =>
      subscribe(BRIDGE_EVENTS.updateChanged.channel, (raw) => {
        const state = parseEvent(BRIDGE_EVENTS.updateChanged.payload, raw)
        if (state) fn(state)
      }),
  }
}

/**
 * `screen@1`. A refused call rejects with the `BridgeError` (`unsupported` where the
 * desktop has no screen capture); `onEnded` hears only a well-formed reason.
 */
export function screenApi(call: Call, subscribe: PreloadIo['subscribe']): ScreenApi {
  const C = BRIDGE_CHANNELS
  const E = BRIDGE_EVENTS
  return {
    status: () => call(C.screenStatus, undefined),
    displays: () => call(C.screenDisplays, undefined),
    arm: (id) => call(C.screenArm, { id }),
    ownWindows: (id) => call(C.screenOwnWindows, { id }),
    release: async () => void (await call(C.screenRelease, undefined)),
    onEnded: (fn) =>
      subscribe(E.screenEnded.channel, (raw) => {
        const why = parseEvent(E.screenEnded.payload, raw)
        if (why) fn(why)
      }),
  }
}

/**
 * `pty@1`. A spawn's refusal resolves `{ ok: false, refused }`; a refused call rejects with the
 * `BridgeError` (`not_found` for another account's or an unknown PTY). The events hear only
 * well-formed payloads (bytes stay bytes).
 */
export function ptyApi(call: Call, subscribe: PreloadIo['subscribe']): PtyApi {
  const C = BRIDGE_CHANNELS
  const E = BRIDGE_EVENTS
  return {
    probe: (binary) => call(C.ptyProbe, { binary }),
    spawn: (grant, size) => call(C.ptySpawn, { grant, size }),
    attach: (ptyId) => call(C.ptyAttach, { ptyId }),
    write: async (ptyId, bytes) => void (await call(C.ptyWrite, { ptyId, bytes })),
    resize: async (ptyId, size) => void (await call(C.ptyResize, { ptyId, size })),
    chat: async (ptyId, text) => void (await call(C.ptyChat, { ptyId, text })),
    kill: async (ptyId) => void (await call(C.ptyKill, { ptyId })),
    list: () => call(C.ptyList, undefined),
    ack: async (ptyId, bytes) => void (await call(C.ptyAck, { ptyId, bytes })),
    onData: (fn) =>
      subscribe(E.ptyData.channel, (raw) => {
        const d = parseEvent(E.ptyData.payload, raw)
        if (d) fn(d)
      }),
    onExit: (fn) =>
      subscribe(E.ptyExit.channel, (raw) => {
        const e = parseEvent(E.ptyExit.payload, raw)
        if (e) fn(e)
      }),
    onSignal: (fn) =>
      subscribe(E.ptySignal.channel, (raw) => {
        const s = parseEvent(E.ptySignal.payload, raw)
        if (s) fn(s)
      }),
  }
}

/** `app@1`'s account: the reason goes as given (main reads only `unauthorized`). */
export function appApi(call: Call): AppApi {
  return {
    account: async (account, reason) =>
      void (await call(
        BRIDGE_CHANNELS.appAccount,
        reason === undefined ? { account } : { account, reason },
      )),
  }
}

/**
 * `browser@1`. A refused call rejects with the `BridgeError` (`invalid` for an address that
 * is not http(s), `busy` at the cap); `onChange` hears only a well-formed `{ threadId, tabs }`.
 */
export function browserApi(call: Call, subscribe: PreloadIo['subscribe']): BrowserApi {
  const C = BRIDGE_CHANNELS
  return {
    list: (threadId) => call(C.browserList, { threadId }),
    open: (o) => call(C.browserOpen, o),
    navigate: async (id, url) => void (await call(C.browserNavigate, { id, url })),
    back: async (id) => void (await call(C.browserBack, { id })),
    forward: async (id) => void (await call(C.browserForward, { id })),
    reload: async (id) => void (await call(C.browserReload, { id })),
    stop: async (id) => void (await call(C.browserStop, { id })),
    show: async (id, rect) => void (await call(C.browserShow, { id, rect })),
    hide: async (id) => void (await call(C.browserHide, { id })),
    close: async (id) => void (await call(C.browserClose, { id })),
    onChange: (fn) =>
      subscribe(BRIDGE_EVENTS.browserChanged.channel, (raw) => {
        const e = parseEvent(BRIDGE_EVENTS.browserChanged.payload, raw)
        if (e) fn(e)
      }),
  }
}

/** `canvas@1`; `onSend` hears only a well-formed `{ threadId, words }`. */
export function canvasApi(call: Call, subscribe: PreloadIo['subscribe']): CanvasApi {
  const C = BRIDGE_CHANNELS
  return {
    open: async (o) => void (await call(C.canvasOpen, o)),
    show: async (rect) => void (await call(C.canvasShow, { rect })),
    hide: async () => void (await call(C.canvasHide, undefined)),
    close: async () => void (await call(C.canvasClose, undefined)),
    onSend: (fn) =>
      subscribe(BRIDGE_EVENTS.canvasSent.channel, (raw) => {
        const sent = parseEvent(BRIDGE_EVENTS.canvasSent.payload, raw)
        if (sent) fn(sent)
      }),
  }
}

/** `profile@1`; host names in, host names out. */
export function profileApi(call: Call): ProfileApi {
  return {
    list: () => call(BRIDGE_CHANNELS.profileList, undefined),
    clear: async (site) =>
      void (await call(BRIDGE_CHANNELS.profileClear, site === undefined ? {} : { site })),
  }
}

export type Call = <A, R>(def: BridgeChannel<A, R>, args: A) => Promise<R>

/**
 * `setup`. `openSettings`, `startDrag` and `texts` are there only when a provider
 * brought texts, so a page on Windows or Linux finds them absent and never sees a platform name.
 * `claude` (bridge 2.1.0) is on every 2.1 shell; a 2.0 shell has none, so a page tests for it.
 */
export function setupApi(call: Call, areas: readonly SetupArea[]): SetupApi {
  const C = BRIDGE_CHANNELS
  const base: SetupApi = {
    status: () => call(C.setupStatus, undefined),
    pair: (link) => call(C.setupPair, { link }),
    signIn: async () => void (await call(C.setupSignIn, undefined)),
    claude: {
      status: () => call(C.setupClaudeStatus, undefined),
      check: () => call(C.setupClaudeCheck, undefined),
      use: (path) => call(C.setupClaudeUse, { path }),
      choose: () => call(C.setupClaudeChoose, undefined),
    },
  }
  if (!areas.includes('texts')) return base
  return {
    ...base,
    openSettings: async (pane) => void (await call(C.setupOpenSettings, { pane })),
    startDrag: (item) => call(C.setupStartDrag, { item }),
    texts: {
      enable: () => call(C.setupTextsEnable, undefined),
      disable: async () => void (await call(C.setupTextsDisable, undefined)),
      pause: async (on) => void (await call(C.setupTextsPause, { on })),
      showExclusions: async () => void (await call(C.setupTextsShowExclusions, undefined)),
      checkAutomation: async () => void (await call(C.setupTextsCheckAutomation, undefined)),
    },
  }
}

/** the `--grover-setup=` argument the main process passes: the areas it knows, nothing else. */
export function parseSetupAreas(arg: string | null): SetupArea[] {
  if (!arg) return []
  return SETUP_AREAS.filter((a) => arg.split(',').includes(a))
}

/** the bridge exists only on the app's origin, in its top frame. */
export const exposesBridge = (o: {
  locationOrigin: string
  groverOrigin: string | null
  isMainFrame: boolean
}): boolean => o.isMainFrame && o.groverOrigin !== null && o.locationOrigin === o.groverOrigin
