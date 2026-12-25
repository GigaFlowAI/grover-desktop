import { execFile } from 'node:child_process'

// after the app's bundle is replaced, launchd can keep the Messages part's old job, which
// fails to spawn and survives registering again. Removing the job (never starting anything) is what
// lets the next registration start the part. Outside `macos/`: nothing there starts a process

/** `launchctl bootout` of this person's job. No such job, or no launchctl, is nothing to do. */
export function removeLaunchdJob(label: string, run: typeof execFile = execFile): Promise<void> {
  const uid = process.getuid?.()
  if (uid === undefined) return Promise.resolve()
  return new Promise((resolve) => {
    run('/bin/launchctl', ['bootout', `gui/${uid}/${label}`], { timeout: 10_000 }, () => resolve())
  })
}
