import { canvasPartition, isCanvasPartition } from '../canvas/canvas-tab'
import {
  APP_PARTITION,
  BROWSER_PARTITION,
  HOST_PARTITION,
  assertBrowserPartition,
  assertNotBrowserPartition,
  assertTabPartition,
  browserPartitionFor,
  isBrowserPartition,
  isTabPartition,
  partitionFor,
  viewPartitionFor,
} from './partitions'

describe('tab partitions', () => {
  it('the default profile is the host profile, shared by every tab', () => {
    expect(partitionFor(undefined)).toBe('persist:grover-tabs-me')
    expect(partitionFor('default')).toBe(HOST_PARTITION)
    expect(partitionFor('default', 'a')).toBe(partitionFor('default', 'b'))
  })

  it('ephemeral is in memory (no persist:) and its own per tab', () => {
    const a = partitionFor('ephemeral', '1b4e28ba-2fa1-11d2-883f-0016d3cca427')
    expect(a).toBe('grover-tab-1b4e28ba-2fa1-11d2-883f-0016d3cca427')
    expect(a.startsWith('persist:')).toBe(false)
    expect(partitionFor('ephemeral')).not.toBe(partitionFor('ephemeral'))
  })

  it("a tab is never in the app's partition", () => {
    expect(isTabPartition(APP_PARTITION)).toBe(false)
    expect(() => assertTabPartition(APP_PARTITION)).toThrow()
    expect(isTabPartition('persist:grover-tab-12345678')).toBe(false)
    expect(isTabPartition('')).toBe(false)
    expect(isTabPartition(partitionFor('ephemeral'))).toBe(true)
    expect(isTabPartition(HOST_PARTITION)).toBe(true)
  })
})

describe('the browser profile is its own, both ways', () => {
  const U = '1b4e28ba-2fa1-11d2-883f-0016d3cca427'
  const grover = [
    HOST_PARTITION,
    APP_PARTITION,
    partitionFor('ephemeral', U),
    viewPartitionFor('me'),
    viewPartitionFor('ephemeral', U),
    canvasPartition(U),
    `grover-tab-${U}`,
    `grover-canvas-${U}`,
  ]

  it('the shared profile is persist:grover-browser-me; Private is in memory and its own per tab', () => {
    expect(BROWSER_PARTITION).toBe('persist:grover-browser-me')
    expect(browserPartitionFor(false)).toBe(BROWSER_PARTITION)
    expect(browserPartitionFor(false, 'a')).toBe(browserPartitionFor(false, 'b'))
    expect(browserPartitionFor(true, U)).toBe(`grover-browser-${U}`)
    expect(browserPartitionFor(true).startsWith('persist:')).toBe(false)
    expect(browserPartitionFor(true)).not.toBe(browserPartitionFor(true))
  })

  it('the browser partition is distinct from persist:grover-tabs-me, every grover-tab-*, grover-canvas-* and persist:grover-app', () => {
    expect(BROWSER_PARTITION).not.toBe(HOST_PARTITION)
    expect(BROWSER_PARTITION).not.toBe(APP_PARTITION)
    for (const p of [BROWSER_PARTITION, browserPartitionFor(true, U), browserPartitionFor(true)]) {
      expect(isBrowserPartition(p)).toBe(true)
      expect(p.startsWith('grover-tab-')).toBe(false)
      expect(p.startsWith('grover-canvas-')).toBe(false)
      expect(isTabPartition(p)).toBe(false) // a work tab can't open in it
      expect(isCanvasPartition(p)).toBe(false)
      expect(() => assertTabPartition(p)).toThrow()
      expect(() => assertNotBrowserPartition(p)).toThrow()
    }
  })

  it("browserPartitionFor never answers a Grover tab's, the canvas's or the app's partition", () => {
    for (const isPrivate of [false, true]) {
      for (let i = 0; i < 20; i++) {
        const p = browserPartitionFor(isPrivate)
        expect(grover).not.toContain(p)
        expect(isTabPartition(p)).toBe(false)
        expect(isCanvasPartition(p)).toBe(false)
      }
    }
  })

  it('isBrowserPartition refuses every Grover shape, and near misses', () => {
    for (const p of grover) {
      expect(isBrowserPartition(p)).toBe(false)
      expect(() => assertBrowserPartition(p)).toThrow()
      expect(() => assertNotBrowserPartition(p)).not.toThrow()
    }
    for (const p of [
      '',
      'persist:grover-browser-',
      'persist:grover-browser-other',
      'grover-browser-me',
      'grover-browser-',
      'grover-browser-xyz',
      'persist:grover-browser-me ',
      'default',
    ])
      expect(isBrowserPartition(p)).toBe(false)
  })

  it('isTabPartition accepts what it did and refuses both browser shapes', () => {
    expect(isTabPartition(HOST_PARTITION)).toBe(true)
    expect(isTabPartition(`grover-tab-${U}`)).toBe(true)
    expect(isTabPartition(BROWSER_PARTITION)).toBe(false)
    expect(isTabPartition(`grover-browser-${U}`)).toBe(false)
  })
})
