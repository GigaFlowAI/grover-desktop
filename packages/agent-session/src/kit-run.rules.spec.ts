import { KIT_LIVE_ENV, KIT_LIVE_REFUSE_ENV, kitRun, KitRunRefused, kitTargets } from './testing'

// kits run on recorded fixtures by default (the merge gate); a live run names one
// implementation by env and is refused on the platforms an env var lists (a Mac by default).

const entries = [{ descriptor: { id: 'one' } }, { descriptor: { id: 'two' } }]

describe('how a kit runs', () => {
  it('with no live flag every registered implementation runs recorded', () => {
    expect(kitRun({}, 'linux')).toEqual({ mode: 'recorded' })
    expect(kitRun({ [KIT_LIVE_ENV]: ' ' }, 'darwin')).toEqual({ mode: 'recorded' })
    expect(kitTargets({ mode: 'recorded' }, entries)).toEqual(entries)
  })

  it('a live run names one implementation and runs only that one', () => {
    const run = kitRun({ [KIT_LIVE_ENV]: 'two' }, 'linux')
    expect(run).toEqual({ mode: 'live', id: 'two' })
    expect(kitTargets(run, entries)).toEqual([entries[1]])
    expect(() => kitTargets({ mode: 'live', id: 'three' }, entries)).toThrow(KitRunRefused)
  })

  it('a live run is refused on a Mac, and for a name that is not an id', () => {
    expect(() => kitRun({ [KIT_LIVE_ENV]: 'two' }, 'darwin')).toThrow(/refused on darwin/)
    expect(() => kitRun({ [KIT_LIVE_ENV]: 'Two Words' }, 'linux')).toThrow(KitRunRefused)
  })

  it('the refused platforms come from an env var (unset: darwin; empty: none)', () => {
    const live = { [KIT_LIVE_ENV]: 'two' }
    expect(kitRun({ ...live, [KIT_LIVE_REFUSE_ENV]: '' }, 'darwin')).toEqual({
      mode: 'live',
      id: 'two',
    })
    expect(() => kitRun({ ...live, [KIT_LIVE_REFUSE_ENV]: 'linux, win32' }, 'linux')).toThrow(
      KitRunRefused,
    )
    expect(kitRun({ ...live, [KIT_LIVE_REFUSE_ENV]: 'linux' }, 'darwin')).toEqual({
      mode: 'live',
      id: 'two',
    })
  })
})
