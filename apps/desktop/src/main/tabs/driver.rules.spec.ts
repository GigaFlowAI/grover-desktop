import { FakePane } from './fake-pane'
import { TabDriver } from './driver'

const setup = async () => {
  const pane = new FakePane({ tabId: 't', partition: 'persist:grover-tabs-me', downloadsDir: '/d' })
  const d = pane.dbg
  d.answers.set('Accessibility.getFullAXTree', () => ({
    nodes: [
      { nodeId: '1', role: { value: 'RootWebArea' }, childIds: ['2'] },
      { nodeId: '2', role: { value: 'button' }, name: { value: 'Buy' }, backendDOMNodeId: 5 },
    ],
  }))
  d.answers.set('DOM.getBoxModel', () => ({ model: { content: [10, 10, 30, 10, 30, 30, 10, 30] } }))
  const driver = new TabDriver(pane, pane.cdp)
  driver.attach()
  await driver.enable()
  await driver.snapshot()
  d.sent.length = 0
  return { driver, d }
}

describe('press', () => {
  it('an inherited property name is not a key', async () => {
    const { driver } = await setup()
    await expect(driver.act({ type: 'press', key: 'constructor' })).rejects.toMatchObject({
      code: 'invalid',
    })
  })
})

describe('highlights are CDP Overlay calls inside the view', () => {
  it('a click highlights the node, then sends the mouse, then hides the highlight', async () => {
    const { driver, d } = await setup()
    await driver.act({ type: 'click', ref: 'e1' })
    const methods = d.sent.map((s) => s.method)
    expect(methods.indexOf('Overlay.highlightNode')).toBeGreaterThanOrEqual(0)
    expect(methods.indexOf('Overlay.highlightNode')).toBeLessThan(
      methods.indexOf('Input.dispatchMouseEvent'),
    )
    expect(methods.at(-1)).toBe('Overlay.hideHighlight')
    const mouse = d.sent.filter((s) => s.method === 'Input.dispatchMouseEvent')
    expect(mouse.map((m) => (m.params as { type: string }).type)).toEqual([
      'mouseMoved',
      'mousePressed',
      'mouseReleased',
    ])
    expect(mouse[0]?.params).toMatchObject({ x: 20, y: 20 })
  })

  it('a node that left the page is stale_ref and no input is sent', async () => {
    const { driver, d } = await setup()
    d.answers.set('DOM.getBoxModel', () => {
      throw new Error('Could not find node with given id')
    })
    await expect(driver.act({ type: 'click', ref: 'e1' })).rejects.toMatchObject({
      code: 'stale_ref',
    })
    expect(d.sent.filter((s) => s.method.startsWith('Input.'))).toEqual([])
  })

  it('the driver sends only allowlisted methods', async () => {
    const { driver, d } = await setup()
    d.answers.set('Page.getLayoutMetrics', () => ({
      cssVisualViewport: { clientWidth: 100, clientHeight: 80 },
    }))
    d.answers.set('Page.captureScreenshot', () => ({
      data: Buffer.from([0xff, 0xd8, 1, 2]).toString('base64'),
    }))
    d.answers.set('Page.getFrameTree', () => ({ frameTree: { frame: { id: 'f' } } }))
    d.answers.set('Page.createIsolatedWorld', () => ({ executionContextId: 1 }))
    await driver.act({ type: 'click', ref: 'e1' })
    await driver.capture({ quality: 50, maxWidth: 100, maxBytes: 5000 })
    const { CDP_ALLOWED } = await import('./cdp')
    const outside = d.sent
      .map((s) => s.method)
      .filter((m) => !CDP_ALLOWED.has(m) && !m.startsWith('Runtime.'))
    expect(outside).toEqual([])
  })
})
