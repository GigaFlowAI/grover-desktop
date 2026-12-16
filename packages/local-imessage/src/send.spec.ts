import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { IMESSAGE_SEND_METHOD, type ImessageSendInput } from '@grover/device-protocol'
import type { FixtureDb } from './__fixtures__/chat-db-fixtures'
import { ANA, BEN, DENTIST, scene } from './__fixtures__/scene'
import { ChatReader } from './reader'
import {
  handleSend,
  OsascriptError,
  sameHandle,
  SEND_SCRIPT,
  Sender,
  SendLedger,
  type Osascript,
} from './send'
import { handleAnyLine } from './stdio'
import { readyHolder } from './__fixtures__/manifests'

// the Messages part's send on a fixture chat.db. AppleScript
// is a fake that appends the sent row (Messages' success), throws, or appends nothing (a read-back
// miss). No real Messages, Contacts or Apple ID is touched.

type Run = (script: string, args: readonly string[]) => Promise<void>

describe('send_message', () => {
  let f: FixtureDb
  let dir = ''
  let excluded: string[] = []
  let clock = 0
  let seq = 0
  beforeEach(() => {
    f = scene()
    dir = mkdtempSync(join(tmpdir(), 'ptx-ledger-'))
    excluded = []
    clock = Date.parse('2026-11-30T12:00:00Z')
  })
  afterEach(() => {
    f.close()
    rmSync(f.dir, { recursive: true, force: true })
    rmSync(dir, { recursive: true, force: true })
  })

  const reader = () =>
    new ChatReader({ dbPath: f.path, exclusions: { ids: () => new Set(excluded) } })
  const ledger = (path = join(dir, 'ledger.db')) => new SendLedger(path, () => clock)
  const calls: { script: string; args: readonly string[] }[] = []
  /** Messages' success: the sent row lands in the conversation. */
  const appends =
    (chat: string, more: { error?: number; service?: string } = {}): Run =>
    (script, args) => {
      calls.push({ script, args })
      f.message(chat, {
        guid: `sent-${++seq}`,
        at: '2026-11-30T12:00:01Z',
        text: args[0] ?? '',
        fromMe: true,
        ...more,
      })
      return Promise.resolve()
    }
  const runs = (run: Run): Osascript => ({ run })
  const sender = (run: Run, l = ledger()) =>
    new Sender({
      reader: reader(),
      ledger: l,
      osascript: runs(run),
      readBackMs: 2000,
      pollMs: 500,
      now: () => clock,
      sleep: (ms) => {
        clock += ms
        return Promise.resolve()
      },
    })
  const to = (o: Partial<ImessageSendInput> & { handle?: string }): ImessageSendInput => {
    const { handle, ...rest } = o
    return handle
      ? { text: 'On my way', idempotencyKey: 'cfm_key_0001', handle, ...rest }
      : { text: 'On my way', idempotencyKey: 'cfm_key_0001', conversationId: ANA, ...rest }
  }
  beforeEach(() => {
    calls.length = 0
    seq = 0
  })

  it('sends to the conversation and reads the sent row back by its guid', async () => {
    const out = await sender(appends(ANA)).send(to({}))
    expect(out).toEqual({
      kind: 'sent',
      guid: 'sent-1',
      at: '2026-11-30T12:00:01.000Z',
      service: 'iMessage',
    })
    // The text and the target are arguments; the script is fixed (nothing spliced into it).
    expect(calls).toEqual([{ script: SEND_SCRIPT, args: ['On my way', ANA, 'chat'] }])
  })

  it('the words never become script: quotes and AppleScript in a text are only an argument', async () => {
    const words = 'He said "hi" & then end tell\ndo shell script "rm"'
    await sender(appends(ANA)).send(to({ text: words }))
    expect(calls[0]?.script).toBe(SEND_SCRIPT)
    expect(calls[0]?.args[0]).toBe(words)
  })

  it('one key sends once; a repeat answers the first outcome', async () => {
    const s = sender(appends(ANA))
    const first = await s.send(to({}))
    const again = await s.send(to({}))
    expect(again).toEqual(first)
    expect(calls).toHaveLength(1)
    // A new core (a restart) with the same ledger file still never sends it again.
    const after = await sender(appends(ANA), ledger()).send(to({}))
    expect(after).toEqual(first)
    expect(calls).toHaveLength(1)
  })

  it('a repeat while the first is still going is `unknown`, never a second send', async () => {
    let release: () => void = () => undefined
    const slow: Run = (script, args) =>
      new Promise((r) => {
        release = () => {
          void appends(ANA)(script, args).then(r)
        }
      })
    const s = sender(slow)
    const first = s.send(to({}))
    await Promise.resolve()
    expect(await s.send(to({}))).toEqual({ kind: 'unknown' })
    release()
    expect((await first).kind).toBe('sent')
    expect(calls).toHaveLength(1)
  })

  it('a crash after the claim leaves the key `unknown` for good', async () => {
    const l = ledger()
    expect(l.claim('cfm_key_0001')).toBe('claimed') // the core died before it finished
    l.close()
    expect(await sender(appends(ANA)).send(to({}))).toEqual({ kind: 'unknown' })
    expect(calls).toHaveLength(0)
  })

  it('the ledger forgets a key after 24 h (its rows are purged)', () => {
    const l = ledger()
    expect(l.claim('cfm_old_key1')).toBe('claimed')
    l.finish('cfm_old_key1', { kind: 'unknown' })
    clock += 24 * 3600_000 + 1
    expect(l.claim('cfm_old_key1')).toBe('claimed')
    l.close()
  })

  it('no ledger, no send (it could not promise at most once)', async () => {
    const blocked = join(dir, 'file')
    writeFileSync(blocked, 'x')
    const out = await sender(appends(ANA), ledger(join(blocked, 'ledger.db'))).send(to({}))
    expect(out).toEqual({ kind: 'failed', reason: 'messages_error' })
    expect(calls).toHaveLength(0)
  })

  it('Messages took it but no row appears in 30 s: `unknown`', async () => {
    const out = await sender((s, a) => {
      calls.push({ script: s, args: a })
      return Promise.resolve()
    }).send(to({}))
    expect(out).toEqual({ kind: 'unknown' })
  })

  it('an older message with the same words is never taken for the new one', async () => {
    // The fixture already has "Sure, noon" from me in Ana's chat.
    const out = await sender(() => Promise.resolve()).send(to({ text: 'Sure, noon' }))
    expect(out).toEqual({ kind: 'unknown' })
  })

  it('AppleScript failed in a way that may be after sending: the read-back decides', async () => {
    const throwsAfter: Run = async (s, a) => {
      await appends(ANA)(s, a)
      throw new OsascriptError(-1712, false) // an Apple event timed out after Messages took it
    }
    expect((await sender(throwsAfter).send(to({}))).kind).toBe('sent')
    const timedOut: Run = () => Promise.reject(new OsascriptError(null, true))
    expect(await sender(timedOut).send(to({ idempotencyKey: 'cfm_key_0002' }))).toEqual({
      kind: 'unknown',
    })
  })

  it('Automation for Messages denied is a failure naming the permission', async () => {
    const denied: Run = () => Promise.reject(new OsascriptError(-1743))
    expect(await sender(denied).send(to({}))).toEqual({
      kind: 'failed',
      reason: 'needs_permission',
      permission: 'automation_messages',
    })
  })

  it('a handle Messages cannot reach, or a row it could not deliver, is not delivered', async () => {
    const nobody: Run = () => Promise.reject(new OsascriptError(-1728))
    expect(await sender(nobody).send(to({ handle: '+15550199' }))).toEqual({
      kind: 'failed',
      reason: 'not_on_imessage',
    })
    expect(
      await sender(appends(ANA, { error: 22 })).send(to({ idempotencyKey: 'cfm_key_0003' })),
    ).toEqual({ kind: 'undelivered', guid: 'sent-1' })
  })

  it('a new conversation to a handle: Messages makes the chat; the row is read back', async () => {
    const newChat: Run = (s, a) => {
      f.chat({ guid: 'iMessage;-;+15550199', handles: ['+15550199'] })
      return appends('iMessage;-;+15550199')(s, a)
    }
    const out = await sender(newChat).send(to({ handle: '+15550199' }))
    expect(out).toMatchObject({ kind: 'sent', guid: 'sent-1' })
    expect(calls[0]?.args).toEqual(['On my way', '+15550199', 'handle'])
  })

  it('the service is the one the sent row reports (SMS for an SMS chat)', async () => {
    const out = await sender(appends(BEN, { service: 'SMS' })).send(to({ conversationId: BEN }))
    expect(out).toMatchObject({ kind: 'sent', service: 'SMS' })
  })

  it('an excluded chat is never sent to: it answers as one that does not exist', async () => {
    excluded = [ANA, DENTIST]
    expect(await sender(appends(ANA)).send(to({}))).toEqual({
      kind: 'failed',
      reason: 'no_such_conversation',
    })
    expect(
      await sender(appends(DENTIST)).send(
        to({ handle: 'dentist@example.com', idempotencyKey: 'k2_abcdefg' }),
      ),
    ).toEqual({ kind: 'failed', reason: 'excluded' })
    expect(calls).toHaveLength(0)
  })

  it('a bad request (both a conversation and a handle, no key) sends nothing', async () => {
    const s = sender(appends(ANA))
    expect(await s.send({ ...to({}), handle: '+15550100' })).toMatchObject({ kind: 'failed' })
    expect(await s.send({ conversationId: ANA, text: 'x' })).toMatchObject({ kind: 'failed' })
    expect(calls).toHaveLength(0)
  })

  it('a missing chat.db (Full Disk Access) refuses before sending: no send that cannot be read back', async () => {
    const s = new Sender({
      reader: new ChatReader({
        dbPath: join(dir, 'none.db'),
        exclusions: { ids: () => new Set() },
      }),
      ledger: ledger(),
      osascript: runs(appends(ANA)),
    })
    expect((await s.send(to({}))).kind).toBe('failed')
    expect(calls).toHaveLength(0)
  })

  it('only the send envelope can send (the held send runs in the part unchanged); an rpc line naming the send method is "Method not found"', async () => {
    const s = sender(appends(ANA))
    const message = { jsonrpc: '2.0', id: 4, method: IMESSAGE_SEND_METHOD, params: to({}) }
    const viaRpc = await handleAnyLine(
      reader(),
      s,
      JSON.stringify({ seq: 1, kind: 'rpc', message }),
      readyHolder(),
    )
    expect(viaRpc).toMatchObject({ seq: 1, answer: { error: { code: -32601 } } })
    expect(calls).toHaveLength(0)
    // A send envelope naming a read (or anything else) sends nothing either.
    const wrong = { ...message, method: 'tools/call' }
    expect(await handleSend(s, wrong)).toMatchObject({ error: { code: -32601 } })
    expect(calls).toHaveLength(0)
    const viaSend = await handleAnyLine(
      reader(),
      s,
      JSON.stringify({ seq: 2, kind: 'send', message }),
      readyHolder(),
    )
    expect(viaSend).toMatchObject({ seq: 2, answer: { id: 4, result: { kind: 'sent' } } })
    expect(calls).toHaveLength(1)
    // The read-back never wrote anything: chat.db holds exactly what the fake Messages added.
    const db = new DatabaseSync(f.path, { readOnly: true })
    expect(db.prepare("SELECT COUNT(*) AS n FROM message WHERE guid LIKE 'sent-%'").get()).toEqual({
      n: 1,
    })
    db.close()
  })

  it('two sends of the same words run one after the other; each reads back its own row', async () => {
    let n = 0
    const run: Run = async (sc, a) => {
      const mine = ++n
      await new Promise((r) => setTimeout(r, mine === 1 ? 20 : 0))
      return appends(ANA)(sc, a)
    }
    const s = sender(run)
    const [a, b] = await Promise.all([
      s.send(to({ idempotencyKey: 'cfm_key_00a1' })),
      s.send(to({ idempotencyKey: 'cfm_key_00b2' })),
    ])
    expect([a, b].map((o) => (o.kind === 'sent' ? o.guid : o.kind))).toEqual(['sent-1', 'sent-2'])
  })

  it('a handle written another way than Messages stores it still finds the excluded chat', async () => {
    excluded = [ANA, DENTIST]
    const s = sender(appends(ANA))
    for (const [i, handle] of ['5550100', '555-0100', 'Dentist@Example.com'].entries())
      expect(await s.send(to({ handle, idempotencyKey: `cfm_key_h${i}00` }))).toEqual({
        kind: 'failed',
        reason: 'excluded',
      })
    expect(calls).toHaveLength(0)
    expect(sameHandle('+1 (555) 555-0100', '5555550100')).toBe(true)
    expect(sameHandle('a@b.co', 'A@B.CO')).toBe(true)
    expect(sameHandle('+15550100', '+15550111')).toBe(false)
  })

  it('a handle starting with "-" is refused (it would read as an osascript option)', async () => {
    expect(await sender(appends(ANA)).send(to({ handle: '-exxxxx' }))).toEqual({
      kind: 'failed',
      reason: 'messages_error',
    })
    expect(calls).toHaveLength(0)
  })

  it('the ledger never forgets a key that is still in flight (or left by a crash)', () => {
    const l = ledger()
    expect(l.claim('cfm_inflight1')).toBe('claimed')
    clock += 48 * 3600_000
    expect(l.claim('cfm_inflight1')).toEqual({ state: 'started' })
    l.close()
  })
})
