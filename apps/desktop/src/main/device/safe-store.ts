import type { SecretStore } from './tokens'

// `SecretStore` over Electron's `safeStorage`. The file in
// the user-data folder holds only ciphertext. When the OS cannot encrypt (a Linux box with no key
// ring), `set` throws: the token is never written in the clear, so the device does not pair.

/** The slice of Electron's `safeStorage` this uses. */
export interface SafeStorageLike {
  isEncryptionAvailable(): boolean
  /** Linux only: `basic_text` (a fixed key) and `unknown` are not encryption. */
  getSelectedStorageBackend?(): string
  encryptString(plain: string): Buffer
  decryptString(encrypted: Buffer): string
}
/** The slice of `node:fs/promises` this uses. */
export interface FilesLike {
  readFile(path: string): Promise<Buffer>
  writeFile(path: string, data: Buffer, options: { mode: number }): Promise<void>
  rm(path: string, options: { force: true }): Promise<void>
}

export function safeStorageSecret(
  safe: SafeStorageLike,
  files: FilesLike,
  path: string,
  opts: { readonly allowPlainText?: boolean } = {},
): SecretStore {
  // On Linux without a key ring Electron says "available" while using a fixed password.
  const usable = (): boolean => {
    if (!safe.isEncryptionAvailable()) return false
    if (opts.allowPlainText) return true
    const backend = safe.getSelectedStorageBackend?.()
    return backend !== 'basic_text' && backend !== 'unknown'
  }
  return {
    async get() {
      let cipher: Buffer
      try {
        cipher = await files.readFile(path)
      } catch {
        return null
      }
      if (!usable()) return null
      try {
        return safe.decryptString(cipher)
      } catch {
        return null // another user's or a changed key: pair again
      }
    },
    async set(value) {
      if (!usable()) throw new Error('the OS key store is not available')
      await files.writeFile(path, safe.encryptString(value), { mode: 0o600 })
    },
    clear: () => files.rm(path, { force: true }),
  }
}
