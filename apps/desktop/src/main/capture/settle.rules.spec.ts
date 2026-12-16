import { fakeTabs, FAKE_JPEG_BASE64 } from '../../fakes'
import type { CaptureResult, TabsPort } from '../../contracts/tabs'
import { createMasker } from './mask'
import { settle } from './settle'

const URL = 'https://shop.example/cart'
const LINES = ['- heading "Cart"', '- textbox "Password" [ref=e1]', '- button "Buy" [ref=e2]']
const setup = (over: Partial<TabsPort> = {}) => {
  const tabs = fakeTabs({ [URL]: { title: 'Cart', lines: LINES } })
  const log = jest.fn()
  const port: TabsPort = Object.assign(Object.create(tabs) as TabsPort, over)
  return { tabs, log, d: { tabs: port, masker: createMasker(), log } }
}
const open = async (tabs: TabsPort) => {
  const r = await tabs.open({ title: 'Cart', url: URL })
  if (!r.ok) throw new Error('open')
  await tabs.snapshot(r.id)
  return r.id
}

describe('every act settles with one proof', () => {
  it('a click answers with before and after (URL, title, JPEG) and a diff', async () => {
    const { tabs, d } = setup()
    const id = await open(tabs)
    const r = await settle(d, id, { type: 'click', ref: 'e2' })
    expect(r.ok && r.proof).toMatchObject({
      before: { url: URL, title: 'Cart', jpeg: FAKE_JPEG_BASE64 },
      after: { url: URL, title: 'Cart', jpeg: FAKE_JPEG_BASE64 },
    })
    expect(tabs.inputs).toHaveLength(1)
  })

  it('a proof that could not be made is logged proof_missing; the act still answers', async () => {
    let n = 0
    const { tabs, d, log } = setup({
      capture: async (id, o): Promise<CaptureResult> =>
        ++n === 1 ? tabs.capture(id, o) : { ok: false, code: 'debugger_detached' },
    })
    const id = await open(tabs)
    const r = await settle(d, id, { type: 'click', ref: 'e2' })
    expect(r.ok).toBe(true)
    expect(r.ok && r.proof).toBeUndefined()
    expect(log).toHaveBeenCalledWith('proof_missing', expect.objectContaining({ tab: id }))
  })

  it('a JPEG over 300 KB is not a proof (proof_missing)', async () => {
    const { tabs, d, log } = setup({
      capture: async (id, o) => {
        const r = await tabs.capture(id, o)
        return r.ok ? { ...r, bytes: 301 * 1024 } : r
      },
    })
    const id = await open(tabs)
    const r = await settle(d, id, { type: 'click', ref: 'e2' })
    expect(r.ok && r.proof).toBeUndefined()
    expect(log).toHaveBeenCalledWith('proof_missing', expect.anything())
  })
})

describe('reads carry no proof', () => {
  it('read, scroll and wait_for settle without one and do not capture', async () => {
    const capture = jest.fn()
    const { tabs, d } = setup({ capture })
    const id = await open(tabs)
    const r = await settle(d, id, { type: 'read' })
    expect(r.ok && r.proof).toBeUndefined()
    expect(r.ok && r.links).toEqual([])
    expect(capture).not.toHaveBeenCalled()
  })
})

describe('a stale ref is refused', () => {
  it('no input is sent and the answer is stale_ref', async () => {
    const { tabs, d } = setup()
    const id = await open(tabs)
    const r = await settle(d, id, { type: 'click', ref: 'e99' })
    expect(r).toEqual({ ok: false, code: 'stale_ref' })
    expect(tabs.inputs).toHaveLength(0)
  })
})

describe('masking is before anything leaves', () => {
  it('what is typed into a password field is not in the answer or the diff', async () => {
    const { tabs, d } = setup()
    const id = await open(tabs)
    d.masker.lines(LINES) // the snapshot the agent took
    const r = await settle(d, id, { type: 'type', ref: 'e1', text: 'hunter2' })
    expect(JSON.stringify(r)).not.toContain('hunter2')
  })
})
