import { lineDiff } from './diff'

describe('the proof diff is a line diff of two accessibility snapshots', () => {
  it('lists what left with - and what is new with +, in page order', () => {
    expect(lineDiff(['a', 'b', 'c', 'd'], ['a', 'x', 'c', 'd', 'e'])).toEqual(['- b', '+ x', '+ e'])
  })

  it('identical snapshots have an empty diff', () => {
    expect(lineDiff(['a', 'b'], ['a', 'b'])).toEqual([])
  })

  it('at most 200 lines, the last says how many more', () => {
    const after = Array.from({ length: 500 }, (_, i) => `line ${i}`)
    const out = lineDiff([], after)
    expect(out).toHaveLength(200)
    expect(out[199]).toBe('… 301 more lines changed')
  })

  it('a line is at most 500 characters', () => {
    const [l] = lineDiff([], ['x'.repeat(900)])
    expect(l?.length).toBeLessThanOrEqual(502)
  })

  it('two large unrelated pages still diff (set difference, no timeout)', () => {
    const a = Array.from({ length: 3000 }, (_, i) => `a${i}`)
    const b = Array.from({ length: 3000 }, (_, i) => `b${i}`)
    expect(lineDiff(a, b, 10_000)).toHaveLength(6000)
  })
})
