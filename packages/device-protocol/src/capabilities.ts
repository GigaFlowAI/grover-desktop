import type { Permission, Platform } from './os'
import { CANVAS_INPUTS_METHODS } from './tools/canvas-inputs'
import { FOLDER_METHODS } from './tools/folder'
import { FRAMES_REQUEST_METHOD, TAB_TOOL_NAMES } from './tools/tabs'
import { IMESSAGE_SEND_METHOD } from './tools/texts'
import { VIEW_METHODS } from './tools/view'

// the capability catalog. One entry per stable id
// `area.verb`: the platforms it can run on, the OS permissions it needs, the model-callable tools
// it covers (those an allow-list may name), the held-path methods it covers (never on an
// allow-list: the held send), the frames it may send, and the vendor whose device runs it.
// An id is never renamed or reused; a compatible change raises its `version`; an incompatible one
// is a new id. Every tool, method and frame belongs to exactly one capability.

/** The Grover desktop app's own device. */
export const DESKTOP_VENDOR = 'grover-desktop'
/** The texts device: the desktop app's Messages part, a child device of the desktop. */
export const TEXTS_VENDOR = 'imessage'

/** Every capability id, in catalog order. */
export const CAPABILITY_IDS = [
  'browser.tabs',
  'texts.read',
  'texts.send',
  'texts.watch',
  'browser.view',
  'folder.read',
  'canvas.inputs',
] as const
export type CapabilityId = (typeof CAPABILITY_IDS)[number]

export interface CapabilityEntry {
  /** Raised by a compatible change; never lowered. */
  readonly version: number
  /** Where it can run. A manifest from any other platform never lists it. */
  readonly platforms: readonly Platform[]
  /** The OS permissions it needs; each must be `granted` for it to be ready. */
  readonly permissions: readonly Permission[]
  /** Model-callable tools: the only names an entry's allow-list may take from it. */
  readonly tools: readonly string[]
  /**
   * Held-path methods: reached only through their own path, never allow-listed. A JSON-RPC method
   * (the send), or a name Grover's own path calls with `tools/call` that the device never lists.
   */
  readonly methods: readonly string[]
  /** Frame types the device may send for it. */
  readonly frames: readonly string[]
  /** The vendor key of the device that runs it. */
  readonly vendor: string
  /** One line for the public protocol document. */
  readonly summary: string
}

export const CAPABILITIES: Readonly<Record<CapabilityId, CapabilityEntry>> = {
  'browser.tabs': {
    version: 1,
    platforms: ['macos', 'windows', 'linux'],
    permissions: [],
    tools: TAB_TOOL_NAMES,
    // the server's ask for a watched tab's frames (a notification, no answer).
    methods: [FRAMES_REQUEST_METHOD],
    frames: [],
    vendor: DESKTOP_VENDOR,
    summary: 'Opens and reads web pages in tabs of the Grover desktop app.',
  },
  'texts.read': {
    version: 1,
    platforms: ['macos'],
    permissions: ['full_disk_access'],
    tools: ['list_conversations', 'read_conversation', 'search_messages'],
    // The list of chats Grover never reads, edited by Grover's own path (a `tools/call` the
    // device never lists and no allow-list names): held, like the send, never model-callable.
    methods: ['set_exclusions'],
    frames: [],
    vendor: TEXTS_VENDOR,
    summary: 'Reads the texts on this Mac when asked.',
  },
  'texts.send': {
    version: 1,
    platforms: ['macos'],
    permissions: ['automation_messages'],
    tools: [],
    methods: [IMESSAGE_SEND_METHOD],
    frames: [],
    vendor: TEXTS_VENDOR,
    summary: 'Sends one text the person tapped Send on, at most once.',
  },
  'texts.watch': {
    version: 1,
    platforms: ['macos'],
    permissions: ['full_disk_access'],
    tools: ['changes_since'],
    methods: [],
    frames: ['changed'],
    vendor: TEXTS_VENDOR,
    summary: 'Says, without content, that new texts arrived.',
  },
  // the desktop hosts Grover's view. Its methods are held:
  // Grover's own view host calls them; no allow-list may name one, so no model can.
  'browser.view': {
    version: 1,
    platforms: ['macos', 'windows', 'linux'],
    permissions: [],
    tools: [],
    methods: VIEW_METHODS,
    frames: [],
    vendor: DESKTOP_VENDOR,
    summary: "Hosts Grover's view: pages the person watches, acted on only by a plan they confirm.",
  },
  // the server reads the working folder of
  // an agent session on this computer that its host shared. Held methods, never allow-listed;
  // read-only, confined to that folder.
  'folder.read': {
    version: 1,
    platforms: ['macos', 'windows', 'linux'],
    permissions: [],
    tools: [],
    methods: FOLDER_METHODS,
    frames: [],
    vendor: DESKTOP_VENDOR,
    summary: 'Reads the working folder of an agent session on this computer that its host shared.',
  },
  // the server places an ask's chat files
  // in a shared agent session's folder on this computer, at `inputs/<ask>/<name>`, each downloaded
  // by the desktop through a presigned link (files bucket only). A held method, never
  // allow-listed; it writes only under that session's `inputs/`.
  'canvas.inputs': {
    version: 1,
    platforms: ['macos', 'windows', 'linux'],
    permissions: [],
    tools: [],
    methods: CANVAS_INPUTS_METHODS,
    frames: [],
    vendor: DESKTOP_VENDOR,
    summary: "Places an ask's chat files in a shared agent session's folder on this computer.",
  },
}

export function isCapabilityId(id: string): id is CapabilityId {
  return (CAPABILITY_IDS as readonly string[]).includes(id)
}

const owner = (has: (e: CapabilityEntry) => readonly string[], name: string): CapabilityId | null =>
  CAPABILITY_IDS.find((id) => has(CAPABILITIES[id]).includes(name)) ?? null

/** The capability a model-callable tool belongs to, or null for a name the catalog doesn't know. */
export const capabilityOfTool = (tool: string): CapabilityId | null => owner((e) => e.tools, tool)
/** The capability a held-path method belongs to, or null. */
export const capabilityOfMethod = (method: string): CapabilityId | null =>
  owner((e) => e.methods, method)
/** The capability a device frame type belongs to, or null (protocol frames belong to none). */
export const capabilityOfFrame = (type: string): CapabilityId | null => owner((e) => e.frames, type)

/** The capabilities a vendor's device runs, in catalog order. */
export function capabilitiesRunBy(vendor: string): CapabilityId[] {
  return CAPABILITY_IDS.filter((id) => CAPABILITIES[id].vendor === vendor)
}

/** Every capability at the version this build serves: what a `welcome` lists. */
export function catalogVersions(): Record<CapabilityId, number> {
  return Object.fromEntries(CAPABILITY_IDS.map((id) => [id, CAPABILITIES[id].version])) as Record<
    CapabilityId,
    number
  >
}

/**
 * the capabilities both sides know, each at the lower of the two versions. Ids this build's
 * catalog doesn't know are left out, whichever side named them.
 */
export function commonCapabilities(
  mine: Readonly<Partial<Record<string, number>>>,
  theirs: Readonly<Partial<Record<string, number>>>,
): Partial<Record<CapabilityId, number>> {
  const out: Partial<Record<CapabilityId, number>> = {}
  for (const id of CAPABILITY_IDS) {
    const a = mine[id]
    const b = theirs[id]
    if (a !== undefined && b !== undefined) out[id] = Math.min(a, b)
  }
  return out
}
