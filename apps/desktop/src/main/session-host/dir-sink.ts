import { randomBytes } from 'node:crypto'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isInsideRoot, type FileSink } from '@grover/agent-session'

// LocalHost's session folders. The workspace store and the plan's
// files write through a sink over one folder; files are the owner's only (0600, folders 0700).

/** A FileSink over a folder on this Mac; a path that would leave it is refused. */
export class DirSink implements FileSink {
  constructor(readonly root: string) {}

  async write(path: string, bytes: Uint8Array, mode = 0o600): Promise<void> {
    if (!isInsideRoot(path)) throw new Error('a path outside the folder')
    const file = join(this.root, path)
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(file, bytes, { mode })
    await chmod(file, mode)
  }

  async remove(path: string): Promise<void> {
    if (!isInsideRoot(path)) throw new Error('a path outside the folder')
    await rm(join(this.root, path), { force: true })
  }

  async clear(): Promise<void> {
    await rm(this.root, { recursive: true, force: true })
  }
}

/** A session token that opens nothing, until Grover issues the real one. */
export const randomToken = (): Promise<string> =>
  Promise.resolve(randomBytes(32).toString('base64url'))
