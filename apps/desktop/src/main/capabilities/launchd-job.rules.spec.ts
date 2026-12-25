import type { execFile } from 'node:child_process'
import { removeLaunchdJob } from './launchd-job'

describe('removing the stale launchd job of the texts part', () => {
  it('boots out this person’s job by its label, and a refusal is nothing to do', async () => {
    const ran: [string, string[]][] = []
    const run = ((file: string, args: string[], _o: unknown, done: (e: Error) => void) => {
      ran.push([file, args])
      done(new Error('No such process'))
    }) as unknown as typeof execFile
    await removeLaunchdJob('ai.trygrover.desktop.messages', run)
    expect(ran).toEqual([
      ['/bin/launchctl', ['bootout', `gui/${process.getuid?.()}/ai.trygrover.desktop.messages`]],
    ])
  })
})
