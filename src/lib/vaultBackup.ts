import { downloadBlob } from './download'
import { readStoredVaultCopies, type StoredVaultCopies, type VaultBackends } from './vaultStorage'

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

/** One file per distinct stored copy: the IndexedDB record, and the
 *  localStorage copy only when it holds something else. */
export function rawVaultBackups(copies: StoredVaultCopies, date: Date = new Date()): VaultBackupFile[] {
  const files: VaultBackupFile[] = []
  if (copies.indexedDb !== null) files.push({ filename: vaultBackupFilename(date), data: copies.indexedDb })
  if (copies.localStorage !== null && copies.localStorage !== copies.indexedDb) {
    files.push({
      filename: vaultBackupFilename(date, copies.indexedDb === null ? '' : 'localstorage'),
      data: copies.localStorage,
    })
  }
  return files
}

/** Downloads every stored copy of the vault exactly as stored, whatever its
 *  version or state. Returns how many files were handed to the browser. */
export async function downloadStoredVault(backends?: VaultBackends): Promise<number> {
  const files = rawVaultBackups(await readStoredVaultCopies(backends))
  for (const { filename, data } of files) {
    downloadBlob(new Blob([data], { type: 'application/json' }), filename)
  }
  return files.length
}
