import { homedir } from 'node:os'
import { join } from 'node:path'

// the Messages part's own folder, shared
// with its launcher (the control socket and the files below live here):
// `~/Library/Application Support/<folder>/messages`. The folder is the build's: `Grover`, or
// `Grover (Dev)` for the desktop's dev build, so a dev core never reads or writes the release
// build's excluded chats or send ledger. It is fixed when the core is bundled (`scripts/bundle.mjs
// --dev` defines it), never read from the environment (the core runs with an empty one).

declare const __GROVER_MESSAGES_FOLDER__: string | undefined

/** The only folders a core may use. */
export const SUPPORT_FOLDERS = ['Grover', 'Grover (Dev)'] as const

/** The folder for a bundle-time value: none is the release's; anything unknown is refused. */
export function supportFolder(defined: string | undefined): (typeof SUPPORT_FOLDERS)[number] {
  if (defined === undefined) return 'Grover'
  const f = SUPPORT_FOLDERS.find((s) => s === defined)
  if (!f) throw new Error(`unknown support folder: ${defined}`)
  return f
}

export const SUPPORT_DIR = join(
  homedir(),
  'Library',
  'Application Support',
  supportFolder(
    typeof __GROVER_MESSAGES_FOLDER__ === 'string' ? __GROVER_MESSAGES_FOLDER__ : undefined,
  ),
  'messages',
)
