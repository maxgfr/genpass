import { downloadBlob } from './download'
import { StorageError, readStoredVaultCopies, type StoredVaultCopies, type VaultBackends } from './vaultStorage'

/** `genpass-vault-YYYY-MM-DD[-suffix].json`, the name of every vault download. */
export function vaultBackupFilename(date: Date = new Date(), suffix = ''): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return `genpass-vault-${day}${suffix ? `-${suffix}` : ''}.json`
}

export interface VaultBackupFile {
  filename: string
  /** The stored bytes, unchanged — never parsed or re-serialized. */
  data: string
}

/** One file per distinct stored copy: the IndexedDB record, the localStorage
 *  copy only when it holds something else, and those set aside. */
export function rawVaultBackups(copies: StoredVaultCopies, date: Date = new Date()): VaultBackupFile[] {
  const files: VaultBackupFile[] = []
  if (copies.indexedDb !== null) files.push({ filename: vaultBackupFilename(date), data: copies.indexedDb })
  if (copies.localStorage !== null && copies.localStorage !== copies.indexedDb) {
    files.push({
      filename: vaultBackupFilename(date, copies.indexedDb === null ? '' : 'localstorage'),
      data: copies.localStorage,
    })
  }
  for (const [i, data] of (copies.setAside ?? []).entries()) {
    files.push({ filename: vaultBackupFilename(date, i === 0 ? 'other' : `other-${i + 1}`), data })
  }
  return files
}

/** Downloads every stored copy of the vault exactly as stored, whatever its
 *  version or state. Returns how many files were handed to the browser; throws
 *  when there are none because the browser refused to read. */
export async function downloadStoredVault(backends?: VaultBackends): Promise<number> {
  const copies = await readStoredVaultCopies(backends)
  const files = rawVaultBackups(copies)
  if (files.length === 0 && copies.refused) throw new StorageError('Could not read the stored vault.')
  for (const { filename, data } of files) {
    downloadBlob(new Blob([data], { type: 'application/json' }), filename)
  }
  return files.length
}
