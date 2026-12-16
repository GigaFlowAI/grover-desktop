import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { JsonValue } from '../json'
import {
  FRAME_NOTICE_METHOD,
  TAB_FRAME_LIMITS,
  TAB_PROOF_LIMITS,
  base64Length,
  frameNoticeSchema,
  frameNotificationSchema,
  framesNotificationSchema,
  readFrameNotice,
  readTabAnswer,
  readTabNotice,
  tabAnswerSchema,
} from './tabs'

// a tab's frame
// notification, the server's ask for frames, and a tab tool's answer, one shape for the desktop
// (strict send) and the server (tolerant read).
const FIXTURES = join(__dirname, '..', '..', 'fixtures')
const read = (p: string): { message: JsonValue } =>
  JSON.parse(readFileSync(join(FIXTURES, p), 'utf8')) as { message: JsonValue }
const msg = (method: string, params: JsonValue): JsonValue => ({ jsonrpc: '2.0', method, params })
const side = (url: string) => ({ url, title: 'Listing', jpeg: '/9j/AA==' })

describe('Tab frames (protocol 1.2)', () => {
  it('the 1.2 fixtures are the frame notice and the frames ask, strictly', () => {
    expect(
      frameNotificationSchema.safeParse(read('1.2/up/grover-desktop/rpc-frame.json').message).error,
    ).toBeUndefined()
    expect(
      framesNotificationSchema.safeParse(read('1.2/down/rpc-frames.json').message).error,
    ).toBeUndefined()
  })

  it('a sent frame is at most 200 KB and its seq is never negative', () => {
    expect(TAB_FRAME_LIMITS).toMatchObject({ jpegMaxBytes: 200 * 1024, perSecondMax: 2 })
    const over = 'A'.repeat(base64Length(TAB_FRAME_LIMITS.jpegMaxBytes) + 4)
    expect(frameNoticeSchema.safeParse({ tab: 't1', seq: 1, jpeg: over }).success).toBe(false)
    expect(frameNoticeSchema.safeParse({ tab: 't1', seq: -1, jpeg: 'AAAA' }).success).toBe(false)
    expect(
      framesNotificationSchema.safeParse(msg('grover/frames', { tab: 't1', fps: 3 })).success,
    ).toBe(false)
  })

  it('the server reads a frame over the cap (to refuse and log it), and drops anything else', () => {
    expect(readFrameNotice(read('1.2/up/grover-desktop/rpc-frame.json').message)).toEqual({
      tab: 't1',
      seq: 3,
      jpeg: '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAEBAQ==',
    })
    const big = 'A'.repeat(base64Length(TAB_FRAME_LIMITS.jpegMaxBytes) + 400)
    expect(
      readFrameNotice(msg(FRAME_NOTICE_METHOD, { tab: 't1', seq: 1, jpeg: big })),
    ).toMatchObject({ tab: 't1' })
    // Tolerant: a newer desktop's extra field is stripped.
    expect(
      readFrameNotice(msg(FRAME_NOTICE_METHOD, { tab: 't1', seq: 1, jpeg: 'AAAA', w: 1280 })),
    ).toEqual({ tab: 't1', seq: 1, jpeg: 'AAAA' })
    expect(readFrameNotice(msg(FRAME_NOTICE_METHOD, { tab: 't1', seq: -1, jpeg: 'A' }))).toBeNull()
    expect(readFrameNotice(msg('notifications/grover/tab', { tab: 't1' }))).toBeNull()
    expect(readFrameNotice({ jsonrpc: '2.0', id: 1, result: {} })).toBeNull()
    // A frame is never a tab or step notice.
    expect(readTabNotice(read('1.2/up/grover-desktop/rpc-frame.json').message)).toBeNull()
  })
})

describe('Tab tool answers', () => {
  const proof = {
    before: side('https://a.test/1'),
    after: side('https://a.test/2'),
    diff: ['+ Saved'],
  }

  it('an act answer carries its links and proof; a read answer its data', () => {
    expect(tabAnswerSchema.safeParse({ links: [], proof }).success).toBe(true)
    expect(tabAnswerSchema.safeParse({ data: 'page text', links: [] }).success).toBe(true)
    const over = Array.from({ length: TAB_PROOF_LIMITS.diffMaxLines + 1 }, () => '+')
    expect(tabAnswerSchema.safeParse({ links: [], proof: { ...proof, diff: over } }).success).toBe(
      false,
    )
  })

  it('the server reads links and proof, never the page text, and drops a bad link', () => {
    const links = [{ label: 'Listing', href: 'https://a.test/2' }]
    expect(readTabAnswer({ data: 'secret page text', links, proof, extra: 1 })).toEqual({
      links,
      proof,
    })
    expect(readTabAnswer({ data: 'page', links })).toEqual({ links })
    // A bad link is dropped, never the act.
    expect(
      readTabAnswer({ links: [{ label: 'x', href: 'javascript:1' }, ...links], proof }),
    ).toEqual({ links, proof })
    expect(readTabAnswer({ links: 'nope', proof })).toBeNull()
    expect(readTabAnswer('nope')).toBeNull()
  })
})
