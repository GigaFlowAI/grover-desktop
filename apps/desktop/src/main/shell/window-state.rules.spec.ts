import { fitToDisplays, initialState, parseWindowState } from './window-state.rules'

const areas = [{ x: 0, y: 0, width: 1920, height: 1080 }]

describe('window state', () => {
  it('a saved state parses; garbage is no state', () => {
    const s = '{"x":10,"y":20,"width":900,"height":700,"maximized":false}'
    expect(parseWindowState(s)).toEqual({ x: 10, y: 20, width: 900, height: 700, maximized: false })
    for (const bad of [
      '',
      'nope',
      '{}',
      '{"width":10,"height":10,"maximized":false}',
      '{"width":900,"height":700,"maximized":false,"token":"x"}',
    ])
      expect(parseWindowState(bad)).toBeNull()
  })

  it('a window saved on a monitor that is gone comes back without a position', () => {
    const away = { x: 5000, y: 100, width: 900, height: 700, maximized: true }
    expect(fitToDisplays(away, areas)).toEqual({ width: 900, height: 700, maximized: true })
    const here = { x: 100, y: 100, width: 900, height: 700, maximized: false }
    expect(fitToDisplays(here, areas)).toEqual(here)
  })

  it('no saved state opens at the default size', () => {
    expect(initialState(null, areas)).toEqual({ width: 1280, height: 860, maximized: false })
  })
})
