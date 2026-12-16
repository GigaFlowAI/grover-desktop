import {
  POPUP_GESTURE_MS,
  POPUP_MAX_PER_WINDOW,
  createPopupGuard,
  rateLimited,
} from './popup-guard'

// a page opens a pop-up only just after
// real input, one per input, and only a few per window. Fake clock, made-up pages.

function setup() {
  let t = 100_000
  const guard = createPopupGuard(() => t)
  return { guard, tick: (ms: number) => void (t += ms) }
}

describe('pop-ups need real input', () => {
  it('no input, no pop-up', () => {
    expect(setup().guard.allow()).toBe(false)
  })

  it('a pop-up within a second of input is allowed; later is not', () => {
    const { guard, tick } = setup()
    guard.noteInput()
    tick(POPUP_GESTURE_MS - 1)
    expect(guard.allow()).toBe(true)
    guard.noteInput()
    tick(POPUP_GESTURE_MS + 1)
    expect(guard.allow()).toBe(false)
  })

  it('one input opens one pop-up', () => {
    const { guard } = setup()
    guard.noteInput()
    expect(guard.allow()).toBe(true)
    expect(guard.allow()).toBe(false)
  })

  it('an opener is limited per window even with input each time', () => {
    const { guard, tick } = setup()
    for (let i = 0; i < POPUP_MAX_PER_WINDOW; i++) {
      guard.noteInput()
      expect(guard.allow()).toBe(true)
    }
    guard.noteInput()
    expect(guard.allow()).toBe(false)
    tick(11_000)
    guard.noteInput()
    expect(guard.allow()).toBe(true)
  })

  it('a refusal is logged at most once per window', () => {
    let t = 0
    const lines: string[] = []
    const log = rateLimited(
      (c) => void lines.push(c),
      10_000,
      () => t,
    )
    for (let i = 0; i < 50; i++) log('browser_popup_refused')
    t = 10_000
    log('browser_popup_refused')
    expect(lines).toHaveLength(2)
  })
})
