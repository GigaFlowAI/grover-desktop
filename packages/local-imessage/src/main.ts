import { createInterface } from 'node:readline'
import { manifestHolder } from './capability-guard'
import { DEFAULT_DB_PATH } from './chat-db'
import { fileExclusions } from './exclusions'
import { contactNames } from './names'
import { ChatReader } from './reader'
import { Sender, SendLedger } from './send'
import { encodeReply, handleAnyLine } from './stdio'
import { encodeNudge, watchChats } from './watch'

// The core's entry point, run by the Grover desktop app's Messages part on its pinned Node runtime:
// `node --disable-sigusr1 core.js`, with an empty environment. So in a real run none of
// these is set; they exist for tests on fixtures only (renamed from the retired helper's):
// `GROVER_MESSAGES_DB_PATH` points at a fixture database instead of ~/Library/Messages;
// `GROVER_MESSAGES_EXCLUDED_PATH` likewise for the excluded-chats file; `GROVER_MESSAGES_NO_CONTACTS=1`
// shows handles instead of names; `GROVER_MESSAGES_LEDGER_PATH` moves the send ledger out of
// Application Support.

const env = (name: `GROVER_MESSAGES_${string}`): string | undefined =>
  process.env[name] || undefined

const dbPath = env('GROVER_MESSAGES_DB_PATH')
const reader = new ChatReader({
  ...(dbPath ? { dbPath } : {}),
  exclusions: fileExclusions(env('GROVER_MESSAGES_EXCLUDED_PATH')),
  ...(env('GROVER_MESSAGES_NO_CONTACTS') === '1' ? {} : { names: contactNames() }),
})

const sender = new Sender({ reader, ledger: new SendLedger(env('GROVER_MESSAGES_LEDGER_PATH')) })

// the launcher's latest manifest; nothing runs before the first one arrives.
const manifest = manifestHolder()

// the content-free nudge, a line with a count of touches to the database files and nothing
// else, at most once a minute. The launcher forwards it as the `changed` frame.
const watcher = watchChats(dbPath ?? DEFAULT_DB_PATH, (count) => {
  process.stdout.write(`${encodeNudge(count)}\n`)
})

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })
const inFlight = new Set<Promise<void>>()
rl.on('line', (line) => {
  // A send waits on Messages; reads keep answering meanwhile (each reply names its seq).
  const p = handleAnyLine(reader, sender, line, manifest).then((reply) => {
    if (reply) process.stdout.write(`${encodeReply(reply)}\n`)
  })
  inFlight.add(p)
  void p.finally(() => inFlight.delete(p))
})
// A send already handed to Messages finishes (and is written to the ledger) before the core exits.
rl.on('close', () => {
  watcher.stop()
  void Promise.allSettled([...inFlight]).then(() => process.exit(0))
})
