import { z } from 'zod'

// WorkspaceStore@1: lays a canvas version out as files for the agent, and takes them away. It never
// reads a workspace back: Postgres versions stay the only truth, and the agent's way back is the
// canvas write tool. Seeds are always a file list (v1 seeds one file, `canvas.html`), so a
// multi-file canvas changes the seed's length, not the call. Stores keep no state: the host passes
// the sink to every call, so a host that restarts can still dispose.

export interface SeedFile {
  /** Relative to the workspace root (`isInsideRoot`). */
  readonly path: string
  readonly bytes: Uint8Array
}

export interface WorkspaceSeed {
  readonly chatId: string
  /** The canvas version laid out; 0 when the chat has none. */
  readonly version: number
  readonly files: readonly SeedFile[]
}

/**
 * Where a store writes: the host's (the local filesystem under a session folder, or a sandbox
 * provider's `writeFiles`), so the store never knows which. Write-only by design.
 */
export interface FileSink {
  /** Absolute: what the agent sees as its workspace. */
  readonly root: string
  write(path: string, bytes: Uint8Array, mode?: number): Promise<void>
  /** Removes one file (relative to the root); removing a missing one is not an error. */
  remove(path: string): Promise<void>
  /** Removes everything under the root, the root included. */
  clear(): Promise<void>
}

export interface Workspace {
  readonly root: string
  /** The files laid out, relative to the root. */
  readonly paths: readonly string[]
  readonly version: number
}

export const STORE_FILES = ['tree', 'single'] as const
export const STORE_HISTORY = ['mirror', 'none'] as const

export interface StoreCapabilities {
  /** `single` refuses a seed of more than one file. */
  readonly files: (typeof STORE_FILES)[number]
  /** `mirror` keeps a history beside the versions (a git mirror) and has `onVersion`. */
  readonly history: (typeof STORE_HISTORY)[number]
}

export const workspaceStoreDescriptorSchema = z
  .object({
    id: z.string(),
    implements: z
      .object({
        contract: z.literal('workspace-store'),
        major: z.literal(1),
        minor: z.number().int().min(0),
      })
      .strict(),
    capabilities: z
      .object({
        files: z.enum(STORE_FILES).optional(),
        history: z.enum(STORE_HISTORY).optional(),
      })
      .strict()
      .optional(),
  })
  .strict()

export type WorkspaceStoreDescriptor = z.infer<typeof workspaceStoreDescriptorSchema>

export function storeCapabilities(d: WorkspaceStoreDescriptor): StoreCapabilities {
  return { files: d.capabilities?.files ?? 'single', history: d.capabilities?.history ?? 'none' }
}

/** The members a store may have: nothing returns workspace content. */
export const STORE_MEMBERS = ['descriptor', 'prepare', 'dispose', 'onVersion'] as const

export interface WorkspaceStore {
  readonly descriptor: WorkspaceStoreDescriptor
  /** Lays the seed out through the sink: exactly its files. */
  prepare(sink: FileSink, seed: WorkspaceSeed): Promise<Workspace>
  /**
   * Mirror stores only: lays a saved version out over the last one (files it no longer has are
   * removed) and records it; never reads back. A later git mirror commits through the sink alone:
   * it needs an `exec` on the host, or builds the commit in memory and writes `.git` as files.
   */
  onVersion?(sink: FileSink, workspace: Workspace, seed: WorkspaceSeed): Promise<Workspace>
  /** Leaves nothing behind. */
  dispose(sink: FileSink, workspace: Workspace): Promise<void>
}
