import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import {
  CONTROL_COMMANDS,
  CONTROL_LINE_MAX,
  controlAnswerSchema,
  controlRequestSchema,
  encodeControlRequest,
  messagesStatusSchema,
  readControlAnswer,
} from './control'

// `messages-control@1`. The Swift launcher
// decodes the same fixtures (`ControlCommandTests`), so the two readers cannot drift.
const FIXTURES = join(__dirname, '..', 'fixtures', 'control')
const read = (f: string): unknown => JSON.parse(readFileSync(join(FIXTURES, f), 'utf8'))

describe('the control socket speaks messages-control@1', () => {
  it('the seven commands of the design, plus pair_begin and pair, and nothing else', () => {
    expect(CONTROL_COMMANDS).toEqual([
      'status',
      'pair_begin',
      'pair',
      'pause',
      'resume',
      'show_exclusions',
      'check_automation',
      'forget',
      'restart',
    ])
    for (const cmd of CONTROL_COMMANDS.filter((c) => c !== 'pair'))
      expect(controlRequestSchema.safeParse({ v: 1, id: 1, cmd }).success).toBe(true)
    expect(controlRequestSchema.safeParse({ v: 1, id: 1, cmd: 'read_chats' }).success).toBe(false)
  })

  it('every fixture parses, requests as requests and answers as answers', () => {
    const names = readdirSync(FIXTURES)
    expect(names.length).toBeGreaterThanOrEqual(6)
    for (const f of names) {
      const schema = f.startsWith('request-') ? controlRequestSchema : controlAnswerSchema
      expect([f, schema.safeParse(read(f)).success]).toEqual([f, true])
    }
  })

  it('an answer line is read strictly; anything else is null (the connection closes)', () => {
    expect(readControlAnswer(JSON.stringify(read('answer-status.json')))?.ok).toBe(true)
    expect(readControlAnswer('not json')).toBeNull()
    expect(readControlAnswer(JSON.stringify({ v: 1, id: 1, ok: true, extra: 1 }))).toBeNull()
    expect(readControlAnswer(' '.repeat(CONTROL_LINE_MAX + 1))).toBeNull()
  })
})

describe('no content crosses the control socket', () => {
  it('the status holds state, versions and the two permissions only', () => {
    expect(Object.keys(messagesStatusSchema.shape).sort()).toEqual(
      ['paused', 'permissions', 'protocol', 'state', 'version'].sort(),
    )
    const status = (read('answer-status.json') as { status: object }).status
    expect(messagesStatusSchema.safeParse({ ...status, chats: [] }).success).toBe(false)
    expect(messagesStatusSchema.safeParse({ ...status, name: 'Ana' }).success).toBe(false)
  })

  it('no answer carries a verifier, a token or a host', () => {
    const answers = controlAnswerSchema.options.flatMap((o) => Object.keys(o.shape))
    for (const banned of ['verifier', 'codeVerifier', 'token', 'accessToken', 'host', 'chats'])
      expect(answers).not.toContain(banned)
  })
})

describe('pairing goes through pair_begin and pair only', () => {
  it('pair_begin answers a challenge (S256), never a verifier', () => {
    const a = controlAnswerSchema.parse(read('answer-challenge.json'))
    expect(a.ok && a.challenge).toMatch(/^[A-Za-z0-9_-]{43}$/)
  })

  it('pair carries the one-use code and nothing else (no host, no link)', () => {
    expect(encodeControlRequest({ v: 1, id: 3, cmd: 'pair', code: 'K7M2P9QX' })).toBe(
      '{"v":1,"id":3,"cmd":"pair","code":"K7M2P9QX"}',
    )
    const pair = { v: 1, id: 3, cmd: 'pair', code: 'K7M2P9QX' }
    expect(controlRequestSchema.safeParse({ ...pair, host: 'evil.example' }).success).toBe(false)
    expect(controlRequestSchema.safeParse({ ...pair, verifier: 'x'.repeat(43) }).success).toBe(
      false,
    )
  })
})
