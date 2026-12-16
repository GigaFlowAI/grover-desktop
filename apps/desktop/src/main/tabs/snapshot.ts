// the accessibility tree as the lines a tool reads,
// `- role "name" [ref=e12]`, and the refs that point back at a node. A pure function of the CDP
// `Accessibility.getFullAXTree` answer, so the rules run on plain data.

export interface AxValue {
  value?: string | number | boolean
}
export interface AxNode {
  nodeId: string
  ignored?: boolean
  role?: AxValue
  name?: AxValue
  value?: AxValue
  childIds?: string[]
  backendDOMNodeId?: number
  properties?: { name: string; value: AxValue }[]
}

const INTERACTIVE = new Set([
  'button',
  'link',
  'textbox',
  'searchbox',
  'checkbox',
  'radio',
  'combobox',
  'listbox',
  'menuitem',
  'option',
  'switch',
  'slider',
  'spinbutton',
  'tab',
])
const LANDMARKS = new Set([
  'main',
  'navigation',
  'banner',
  'contentinfo',
  'complementary',
  'search',
  'form',
  'region',
  'dialog',
])
const STRUCTURE = new Set(['heading', 'list', 'table', 'article', 'img', ...LANDMARKS])
const MAX_LINES = 5000

export interface SnapshotLine {
  readonly text: string
  readonly ref?: string
  readonly backendNodeId?: number
  /** Index of the nearest landmark line above (or this one), or -1. */
  readonly landmark: number
  /** One past the last line of this line's subtree. */
  end: number
}

export interface Snapshot {
  readonly lines: SnapshotLine[]
  /** ref → backend node id. */
  readonly refs: ReadonlyMap<string, number>
}

const clean = (s: string, max = 200): string => s.replace(/\s+/g, ' ').trim().slice(0, max)
const isSecretName = (name: string): boolean =>
  /password|card|cvc|cvv|cc-|security code/i.test(name)

export function buildSnapshot(nodes: readonly AxNode[]): Snapshot {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]))
  const lines: SnapshotLine[] = []
  const refs = new Map<string, number>()
  let counter = 0

  const walk = (n: AxNode, depth: number, landmark: number, parentName: string): void => {
    if (lines.length >= MAX_LINES) return
    const role = String(n.role?.value ?? '')
    const name = clean(String(n.name?.value ?? ''))
    let here = landmark
    let emitted = -1
    const props = new Map((n.properties ?? []).map((p) => [p.name, p.value.value]))
    const hidden = n.ignored === true || props.get('hidden') === true

    if (!hidden && (INTERACTIVE.has(role) || STRUCTURE.has(role))) {
      const interactive = INTERACTIVE.has(role) && n.backendDOMNodeId !== undefined
      const ref = interactive ? `e${++counter}` : undefined
      let text = `${'  '.repeat(depth)}- ${role}${name ? ` "${name.replace(/"/g, "'")}"` : ''}`
      if (role === 'textbox' || role === 'searchbox' || role === 'combobox') {
        const v = clean(String(n.value?.value ?? ''))
        if (v)
          text += ` value="${props.get('protected') === true || isSecretName(name) ? '•••' : v.replace(/"/g, "'")}"`
      }
      // a protected textbox (a password field) says so, even when empty.
      if (props.get('protected') === true) text += ' protected'
      if (props.get('checked') !== undefined) text += ` checked=${String(props.get('checked'))}`
      if (props.get('disabled') === true) text += ' disabled'
      if (ref) text += ` [ref=${ref}]`
      emitted = lines.length
      if (LANDMARKS.has(role)) here = emitted
      lines.push({
        text,
        landmark: here,
        end: emitted + 1,
        ...(ref ? { ref, backendNodeId: n.backendDOMNodeId } : {}),
      })
      if (ref && n.backendDOMNodeId !== undefined) refs.set(ref, n.backendDOMNodeId)
    } else if (!hidden && role === 'StaticText' && name && name !== parentName) {
      lines.push({
        text: `${'  '.repeat(depth)}- text "${name.replace(/"/g, "'")}"`,
        landmark,
        end: lines.length + 1,
      })
    }
    const next = emitted >= 0 ? depth + 1 : depth
    for (const id of n.childIds ?? []) {
      const c = byId.get(id)
      if (c) walk(c, next, here, emitted >= 0 ? name : parentName)
    }
    if (emitted >= 0) (lines[emitted] as SnapshotLine).end = lines.length
  }

  const root = nodes[0]
  if (root) walk(root, 0, -1, '')
  return { lines, refs }
}

/** The lines of the nearest landmark around `ref` (the whole snapshot when none), capped. */
export function landmarkLines(snap: Snapshot, ref: string): string[] | null {
  const i = snap.lines.findIndex((l) => l.ref === ref)
  if (i < 0) return null
  const l = snap.lines[i] as SnapshotLine
  const from = l.landmark >= 0 ? l.landmark : 0
  const to = l.landmark >= 0 ? (snap.lines[l.landmark] as SnapshotLine).end : snap.lines.length
  return snap.lines
    .slice(from, to)
    .slice(0, 500)
    .map((x) => x.text.slice(0, 500))
}

/** Width and height from a JPEG's start-of-frame marker; null when it is not a JPEG. */
export function jpegSize(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null
  let i = 2
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) return null
    const marker = bytes[i + 1] as number
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return {
        height: ((bytes[i + 5] as number) << 8) | (bytes[i + 6] as number),
        width: ((bytes[i + 7] as number) << 8) | (bytes[i + 8] as number),
      }
    }
    i += 2 + (((bytes[i + 2] as number) << 8) | (bytes[i + 3] as number))
  }
  return null
}
