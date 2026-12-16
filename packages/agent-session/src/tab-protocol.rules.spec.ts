import { ADAPTER_FALLBACKS } from './contracts/agent-adapter'
import {
  encodeHostFrame,
  hostNoticeSchema,
  encodeTabFrame,
  MAX_TAB_TEXT_FRAME,
  readHostFrame,
  readTabFrame,
  type HostTextFrame,
} from './contracts/tab-protocol'

// the tab protocol is a terminal-streaming prototype's (binary bytes; text `mode`,
// `size {cols, rows, owner}`, `exit`) plus `host {kind, label, remoteInput, notices[]}`. Senders refuse a frame they would get
// wrong; receivers read what they know and skip the rest, never throwing.

const HOST: HostTextFrame = {
  type: 'host',
  kind: 'sandbox',
  label: 'Grover sandbox',
  remoteInput: true,
  notices: [{ key: 'tools-not-limited', text: 'tools: not limited' }],
}

describe('the tab protocol', () => {
  it('each host frame round-trips: host, mode, size, exit', () => {
    const frames: HostTextFrame[] = [
      HOST,
      { type: 'mode', input: false, reason: 'read-only' },
      { type: 'mode', input: true },
      { type: 'size', cols: 120, rows: 40, owner: false },
      { type: 'exit', code: 0 },
      { type: 'exit', code: null },
    ]
    for (const f of frames) expect(readHostFrame(encodeHostFrame(f))).toEqual(f)
  })

  it('the host frame carries its kind, label, remoteInput and notices; nothing else', () => {
    expect(() => encodeHostFrame({ ...HOST, kind: 'docker' } as unknown as HostTextFrame)).toThrow()
    const noInput: Record<string, unknown> = { ...HOST }
    delete noInput.remoteInput
    expect(() => encodeHostFrame(noInput as unknown as HostTextFrame)).toThrow()
    expect(() => encodeHostFrame({ ...HOST, behavior: 'x' } as unknown as HostTextFrame)).toThrow()
    expect(() => encodeHostFrame({ ...HOST, notices: [{ key: 'Bad Key', text: 'x' }] })).toThrow()
  })

  it('sizes stay within the protocol’s bounds (10–500 columns, 5–200 rows)', () => {
    expect(
      readHostFrame(JSON.stringify({ type: 'size', cols: 9, rows: 30, owner: true })),
    ).toBeNull()
    expect(
      readHostFrame(JSON.stringify({ type: 'size', cols: 501, rows: 30, owner: true })),
    ).toBeNull()
    expect(readTabFrame(JSON.stringify({ type: 'resize', cols: 80, rows: 4 }))).toBeNull()
    expect(readTabFrame(encodeTabFrame({ type: 'resize', cols: 80, rows: 24 }))).toEqual({
      type: 'resize',
      cols: 80,
      rows: 24,
    })
  })

  it('a receiver skips a frame it doesn’t know or can’t read, without throwing', () => {
    expect(readHostFrame(JSON.stringify({ type: 'keyframe', bytes: 'x' }))).toBeNull()
    expect(readHostFrame('not json')).toBeNull()
    expect(readHostFrame('null')).toBeNull()
    expect(readTabFrame(JSON.stringify({ type: 'take-size' }))).toBeNull()
    expect(
      readTabFrame(
        JSON.stringify({ type: 'resize', cols: 80, rows: 24, pad: 'x'.repeat(MAX_TAB_TEXT_FRAME) }),
      ),
    ).toBeNull()
  })

  it('a frame from a newer minor, with a field this side doesn’t know, is read without it', () => {
    const newer = { ...HOST, theme: 'dark', notices: [{ ...HOST.notices[0], tone: 'warn' }] }
    expect(readHostFrame(JSON.stringify(newer))).toEqual(HOST)
    expect(
      readHostFrame(JSON.stringify({ type: 'size', cols: 80, rows: 24, owner: true, dpr: 2 })),
    ).toEqual({ type: 'size', cols: 80, rows: 24, owner: true })
    expect(readHostFrame(JSON.stringify({ type: 'exit', code: 3, signal: 'HUP' }))).toEqual({
      type: 'exit',
      code: 3,
    })
    expect(readTabFrame(JSON.stringify({ type: 'resize', cols: 80, rows: 24, dpr: 2 }))).toEqual({
      type: 'resize',
      cols: 80,
      rows: 24,
    })
    // A sender still refuses the field it doesn't know.
    expect(() => encodeHostFrame(newer as unknown as HostTextFrame)).toThrow()
  })

  it('a tab sends only resize as text; its keys are binary frames', () => {
    expect(() =>
      encodeTabFrame({ type: 'input', data: 'ls' } as unknown as Parameters<
        typeof encodeTabFrame
      >[0]),
    ).toThrow()
  })
})

describe('every degrade chip fits the host frame’s notice bounds', () => {
  it('each tab fallback’s chip is a notice the host frame schema takes', () => {
    const chips = Object.values(ADAPTER_FALLBACKS).flatMap((f) =>
      f.surface === 'tab' && f.chip ? [{ key: f.fallback, text: f.chip }] : [],
    )
    expect(chips.length).toBeGreaterThan(0)
    for (const chip of chips) expect(hostNoticeSchema.safeParse(chip).success).toBe(true)
  })
})
