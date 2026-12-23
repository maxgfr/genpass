import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { describe, expect, it, vi } from 'vitest'
import { memoryStorage, refusedIndexedDb, storeRawVault } from '../test/helpers'
import {
  StorageError,
  VAULT_STORAGE_KEY,
  VaultConflictError,
  clearVault,
  loadVaultFile,
  loadVaultRaw,
  readStoredVaultCopies,
  saveVaultFile,
  settleVaultCopies,
  switchVaultCopy,
} from './vaultStorage'
import { VaultFormatError, VaultVersionError, toBase64, type EncryptedVaultFile } from './vaultFormat'

const file: EncryptedVaultFile = {
  version: 2,
  salt: toBase64(new Uint8Array(16)),
  ciphertext: toBase64(new Uint8Array([1, 2, 3])),
}

function backends() {
  return { idb: new IDBFactory(), storage: memoryStorage() }
}

function fullStorage(): Storage {
  const storage = memoryStorage()
  storage.setItem = () => {
    throw new DOMException('quota', 'QuotaExceededError')
  }
  return storage
}

describe('vaultStorage', () => {
  it('returns null when no vault is stored', async () => {
    expect(await loadVaultFile(backends())).toBeNull()
  })

  it('round-trips save → load, in IndexedDB rather than localStorage', async () => {
    const b = backends()
    await saveVaultFile(file, b)
    expect(await loadVaultFile(b)).toEqual(file)
    expect(b.storage.getItem(VAULT_STORAGE_KEY)).toBeNull()
  })

  it('saves even when the shared localStorage is full', async () => {
    const b = { idb: new IDBFactory(), storage: fullStorage() }
    await saveVaultFile(file, b)
    expect(await loadVaultFile(b)).toEqual(file)
  })

  it('moves a vault kept in localStorage by an earlier version into IndexedDB', async () => {
    const b = backends()
    b.storage.setItem(VAULT_STORAGE_KEY, JSON.stringify(file))
    expect(await loadVaultFile(b)).toEqual(file)
    expect(b.storage.getItem(VAULT_STORAGE_KEY)).toBeNull()
    // Still there on the next load, from IndexedDB alone.
    expect(await loadVaultFile(b)).toEqual(file)
  })

  it('migration keeps a corrupted blob as is, so it still reads as corrupt', async () => {
    const b = backends()
    b.storage.setItem(VAULT_STORAGE_KEY, '{corrupt')
    await expect(loadVaultFile(b)).rejects.toThrow(VaultFormatError)
    expect(await loadVaultRaw(b)).toBe('{corrupt')
  })

  it('falls back to localStorage without IndexedDB', async () => {
    const b = { idb: null, storage: memoryStorage() }
    await saveVaultFile(file, b)
    expect(b.storage.getItem(VAULT_STORAGE_KEY)).not.toBeNull()
    expect(await loadVaultFile(b)).toEqual(file)
  })

  it('clearVault removes the blob, wherever it is', async () => {
    const b = backends()
    await saveVaultFile(file, b)
    b.storage.setItem(VAULT_STORAGE_KEY, JSON.stringify(file))
    await clearVault(b)
    expect(await loadVaultFile(b)).toBeNull()
    expect(b.storage.getItem(VAULT_STORAGE_KEY)).toBeNull()
  })

  it('throws VaultFormatError on corrupted stored data instead of pretending no vault exists', async () => {
    // A corrupted blob must never read as "uninitialized" — the next save would
    // silently destroy the user's (possibly recoverable) data.
    const b = { idb: null, storage: memoryStorage() }
    b.storage.setItem(VAULT_STORAGE_KEY, '{corrupt')
    await expect(loadVaultFile(b)).rejects.toThrow(VaultFormatError)
  })

  it('surfaces quota failures as StorageError', async () => {
    await expect(saveVaultFile(file, { idb: null, storage: fullStorage() })).rejects.toThrow(StorageError)
  })

  it('keeps a vault from another version byte for byte, and reports it as such', async () => {
    const b = backends()
    const older = '{ "version": 1, "kdf": "PBKDF2-SHA256", "iterations": 1, "salt": "AA==", "iv": "AA==", "ciphertext": "AA==" }'
    b.storage.setItem(VAULT_STORAGE_KEY, older)
    await expect(loadVaultFile(b)).rejects.toThrow(VaultVersionError)
    // Moved into IndexedDB unchanged; the identical localStorage copy is dropped.
    expect(await readStoredVaultCopies(b)).toEqual({ indexedDb: older, localStorage: null })
    await expect(loadVaultFile(b)).rejects.toThrow(VaultVersionError)
  })

  it('keeps a localStorage copy that differs from the IndexedDB record', async () => {
    const b = backends()
    await storeRawVault('{"version":3}', b.idb)
    b.storage.setItem(VAULT_STORAGE_KEY, JSON.stringify(file))
    expect(await loadVaultRaw(b)).toBe('{"version":3}')
    expect(b.storage.getItem(VAULT_STORAGE_KEY)).toBe(JSON.stringify(file))
  })

  it('readStoredVaultCopies reads both stores without moving or removing anything', async () => {
    const b = backends()
    expect(await readStoredVaultCopies(b)).toEqual({ indexedDb: null, localStorage: null })
    b.storage.setItem(VAULT_STORAGE_KEY, '{corrupt')
    expect(await readStoredVaultCopies(b)).toEqual({ indexedDb: null, localStorage: '{corrupt' })
    expect(b.storage.getItem(VAULT_STORAGE_KEY)).toBe('{corrupt')
    await storeRawVault('{"version":3}', b.idb)
    expect(await readStoredVaultCopies(b)).toEqual({ indexedDb: '{"version":3}', localStorage: '{corrupt' })
    expect(await readStoredVaultCopies({ idb: null, storage: b.storage })).toEqual({
      indexedDb: null,
      localStorage: '{corrupt',
    })
  })

  it('does not claim a save that the previous IndexedDB record would hide', async () => {
    const b = backends()
    await saveVaultFile(file, b)
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('disk full', 'QuotaExceededError')
    })
    try {
      const newer = { ...file, ciphertext: toBase64(new Uint8Array([9, 9, 9])) }
      await expect(saveVaultFile(newer, b)).rejects.toThrow(StorageError)
    } finally {
      put.mockRestore()
    }
    expect(b.storage.getItem(VAULT_STORAGE_KEY)).toBeNull()
    expect(await loadVaultFile(b)).toEqual(file)
  })
})

describe('vaultStorage while the browser refuses IndexedDB', () => {
  const newer = { ...file, ciphertext: toBase64(new Uint8Array([9, 9, 9])) }

  it('does not claim a save that the next load could not find', async () => {
    const b = backends()
    await saveVaultFile(file, b)
    await expect(saveVaultFile(newer, { idb: refusedIndexedDb(), storage: b.storage })).rejects.toThrow(StorageError)
    expect(b.storage.getItem(VAULT_STORAGE_KEY)).toBeNull()
    expect(await loadVaultFile(b)).toEqual(file)
  })

  it('says it cannot read rather than that there is no vault', async () => {
    const b = backends()
    await saveVaultFile(file, b)
    await expect(loadVaultFile({ idb: refusedIndexedDb(), storage: b.storage })).rejects.toThrow(StorageError)
  })

  it('does not claim to have erased a vault that would come back', async () => {
    const b = backends()
    await saveVaultFile(file, b)
    await expect(clearVault({ idb: refusedIndexedDb(), storage: b.storage })).rejects.toThrow(StorageError)
    expect(await loadVaultFile(b)).toEqual(file)
  })

  it('keeps loading and saving a vault that lives in localStorage', async () => {
    const b = { idb: refusedIndexedDb(), storage: memoryStorage() }
    b.storage.setItem(VAULT_STORAGE_KEY, JSON.stringify(file))
    expect(await loadVaultFile(b)).toEqual(file)
    await saveVaultFile(newer, b)
    expect(await loadVaultFile(b)).toEqual(newer)
  })
})

describe('two different stored copies', () => {
  const older = JSON.stringify(file)
  const newer = { ...file, ciphertext: toBase64(new Uint8Array([9, 9, 9])) }

  /** What the previous version left: a save sent to localStorage beside the record. */
  async function twoCopies() {
    const b = backends()
    await storeRawVault(older, b.idb)
    b.storage.setItem(VAULT_STORAGE_KEY, JSON.stringify(newer))
    return b
  }

  it('are never chosen between silently', async () => {
    const b = await twoCopies()
    await expect(loadVaultFile(b)).rejects.toThrow(VaultConflictError)
    expect(await readStoredVaultCopies(b)).toEqual({ indexedDb: older, localStorage: JSON.stringify(newer) })
  })

  it('are both kept, whichever is picked, and can be swapped', async () => {
    for (const use of ['indexedDb', 'localStorage'] as const) {
      const b = await twoCopies()
      const [picked, other] = use === 'indexedDb' ? [file, newer] : [newer, file]
      await settleVaultCopies(use, b)
      expect(await loadVaultFile(b)).toEqual(picked)
      expect(await readStoredVaultCopies(b)).toEqual({
        indexedDb: JSON.stringify(picked),
        localStorage: null,
        setAside: [JSON.stringify(other)],
      })
      await switchVaultCopy(b)
      expect(await loadVaultFile(b)).toEqual(other)
      expect((await readStoredVaultCopies(b)).setAside).toEqual([JSON.stringify(picked)])
      // Saving goes on in the picked one alone.
      await saveVaultFile({ ...file, ciphertext: 'AAAA' }, b)
      expect((await readStoredVaultCopies(b)).setAside).toEqual([JSON.stringify(picked)])
    }
  })

  it('both stay where they are when the pick cannot be stored', async () => {
    const b = await twoCopies()
    // Every write is refused: "add" fails on a key that exists.
    const put = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: InstanceType<typeof IDBObjectStore>) {
      return this.add('taken', 'vault')
    })
    try {
      await expect(settleVaultCopies('localStorage', b)).rejects.toBeTruthy()
    } finally {
      put.mockRestore()
    }
    expect(await readStoredVaultCopies(b)).toEqual({ indexedDb: older, localStorage: JSON.stringify(newer) })
  })

  it('are all erased together', async () => {
    const b = await twoCopies()
    await settleVaultCopies('localStorage', b)
    await clearVault(b)
    expect(await readStoredVaultCopies(b)).toEqual({ indexedDb: null, localStorage: null })
  })
})
