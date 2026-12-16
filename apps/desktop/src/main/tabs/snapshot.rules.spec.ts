import { buildSnapshot, jpegSize, landmarkLines, type AxNode } from './snapshot'

const n = (nodeId: string, role: string, name: string, extra: Partial<AxNode> = {}): AxNode => ({
  nodeId,
  role: { value: role },
  name: { value: name },
  ...extra,
})

describe('snapshot lines and refs', () => {
  const nodes: AxNode[] = [
    n('1', 'RootWebArea', 'Cart', { childIds: ['2', '3'] }),
    n('2', 'heading', 'Cart', { childIds: ['2a'] }),
    n('2a', 'StaticText', 'Cart'),
    n('3', 'main', '', { childIds: ['4', '5', '6', '7'] }),
    n('4', 'button', 'Add Apple', { backendDOMNodeId: 11 }),
    n('5', 'textbox', 'Password', {
      backendDOMNodeId: 12,
      value: { value: 'hunter2' },
      properties: [{ name: 'protected', value: { value: true } }],
    }),
    n('6', 'link', 'Hidden', { backendDOMNodeId: 13, ignored: true }),
    n('7', 'textbox', 'Name', { backendDOMNodeId: 14, value: { value: 'Ann' } }),
  ]
  const snap = buildSnapshot(nodes)

  it('renders role "name" [ref] with depth, one ref per interactive element; a protected field says so', () => {
    expect(snap.lines.map((l) => l.text)).toEqual([
      '- heading "Cart"',
      '- main',
      '  - button "Add Apple" [ref=e1]',
      '  - textbox "Password" value="•••" protected [ref=e2]',
      '  - textbox "Name" value="Ann" [ref=e3]',
    ])
    expect([...snap.refs]).toEqual([
      ['e1', 11],
      ['e2', 12],
      ['e3', 14],
    ])
  })

  it('a secret field never shows its value', () => {
    expect(snap.lines.map((l) => l.text).join('\n')).not.toContain('hunter2')
  })

  it('gives the lines of the nearest landmark', () => {
    expect(landmarkLines(snap, 'e1')?.[0]).toBe('- main')
    expect(landmarkLines(snap, 'e9')).toBeNull()
  })

  it('caps the lines', () => {
    const many = [
      n('r', 'RootWebArea', '', { childIds: Array.from({ length: 6000 }, (_, i) => `b${i}`) }),
    ]
    for (let i = 0; i < 6000; i++)
      many.push(n(`b${i}`, 'button', `b${i}`, { backendDOMNodeId: i + 1 }))
    expect(buildSnapshot(many).lines).toHaveLength(5000)
  })
})

describe('jpegSize', () => {
  it('reads the frame header, and null for other bytes', () => {
    const jpeg = Uint8Array.from([
      0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, 0, 20, 0, 30, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
    ])
    expect(jpegSize(jpeg)).toEqual({ width: 30, height: 20 })
    expect(jpegSize(Uint8Array.from([1, 2, 3]))).toBeNull()
  })
})
