import { parseVaultFile, serializeVault, type EncryptedVaultFile } from './vaultFormat'

// localStorage has one small quota per origin (every maxgfr.github.io app shared
// it at the old address): a full one must not stop the vault from saving, and
// /move.html copies the vault here under the same names. The vault lives
// in its own IndexedDB database; localStorage is only where earlier versions
// kept it (moved on first load, then removed) and the fallback when IndexedDB
// is unavailable. Both can hold a vault when IndexedDB was refused for a while:
// two different copies are never chosen between nor overwritten here, the
// person picks one and the other is set aside, still stored.
export const VAULT_STORAGE_KEY = 'genpass.vault'
export const VAULT_DB_NAME = 'genpass-vault'
const STORE = 'kv'
const RECORD = 'vault'
/** Copies of the vault that were not the one picked: string[], as stored. */
const SET_ASIDE = 'vault-set-aside'

export class StorageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StorageError'
  }
}

/** IndexedDB and localStorage hold two different vaults: only the person can tell which one to use. */
export class VaultConflictError extends Error {
  constructor() {
    super('Two different copies of the vault are stored.')
    this.name = 'VaultConflictError'
  }
}

/** Injectable for tests; defaults to the browser's IndexedDB and localStorage. */
export interface VaultBackends {
  idb?: IDBFactory | null
  storage?: Storage
}

/** null when the browser refuses the property itself (site data blocked). */
function ownLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage
  } catch {
    return null
  }
}

function resolve(b: VaultBackends = {}): { idb: IDBFactory | null; storage: Storage | null } {
  return {
    idb: b.idb === undefined ? (globalThis.indexedDB ?? null) : b.idb,
    storage: b.storage ?? ownLocalStorage(),
  }
}

function reason(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

function openDb(idb: IDBFactory): Promise<IDBDatabase> {
  return new Promise((ok, fail) => {
    const req = idb.open(VAULT_DB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => ok(req.result)
    req.onerror = () => fail(req.error)
    req.onblocked = () => fail(new Error('IndexedDB blocked'))
  })
}

async function withStore<T>(
  idb: IDBFactory,
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest,
): Promise<T> {
  const db = await openDb(idb)
  try {
    return await new Promise<T>((ok, fail) => {
      const tx = db.transaction(STORE, mode)
      const req = run(tx.objectStore(STORE))
      tx.oncomplete = () => ok(req.result as T)
      tx.onabort = () => fail(tx.error) // any failed request ends here, with its reason
    })
  } finally {
    db.close()
  }
}

const readRecord = async (idb: IDBFactory) =>
  (await withStore<string | undefined>(idb, 'readonly', (s) => s.get(RECORD))) ?? null

/** The localStorage copy; null when there is none, or none that can be read. */
function readLocal(storage: Storage | null): string | null {
  try {
    return storage?.getItem(VAULT_STORAGE_KEY) ?? null
  } catch {
    return null
  }
}

/** The stored vault as written (null when none), migrating a localStorage copy into IndexedDB.
 *  Throws StorageError when the browser refuses to say: a vault may be there. */
export async function loadVaultRaw(backends?: VaultBackends): Promise<string | null> {
  const { idb, storage } = resolve(backends)
  const old = readLocal(storage)
  if (!idb) {
    if (!storage) throw new StorageError('Could not read the vault: storage is blocked.')
    return old
  }
  let raw: string | null
  try {
    raw = await readRecord(idb)
  } catch (cause) {
    // No access to IndexedDB: the vault is the localStorage copy, if there is
    // one. Otherwise "no vault" would be a guess, and the next one would hide it.
    if (old === null) throw new StorageError(`Could not read the vault: ${reason(cause)}`)
    return old
  }
  if (raw === null && old !== null) {
    try {
      await withStore(idb, 'readwrite', (s) => s.put(old, RECORD))
    } catch {
      return old // could not move it: keep using the localStorage copy
    }
    raw = old
  }
  // Moved (now or by an interrupted earlier run): the key is genpass's own,
  // drop it. A copy that differs from the IndexedDB record is kept: it may be
  // the only one left of some data (see settleVaultCopies).
  if (old !== null && old === raw) storage?.removeItem(VAULT_STORAGE_KEY)
  return raw
}

/** Every stored copy of the vault, byte for byte, read without moving or
 *  removing anything: what Erase would delete, for a raw backup. */
export interface StoredVaultCopies {
  /** The IndexedDB record (`genpass-vault` / `kv` / `vault`), null when absent or unreadable. */
  indexedDb: string | null
  /** The `genpass.vault` localStorage copy, null when absent. */
  localStorage: string | null
  /** Copies set aside when another one was picked; absent when there are none. */
  setAside?: string[]
  /** The browser refused access to IndexedDB: there may be more than this. */
  refused?: true
}

export async function readStoredVaultCopies(backends?: VaultBackends): Promise<StoredVaultCopies> {
  const { idb, storage } = resolve(backends)
  const copies: StoredVaultCopies = { indexedDb: null, localStorage: readLocal(storage) }
  if (idb) {
    try {
      const record: unknown = await readRecord(idb)
      if (typeof record === 'string') copies.indexedDb = record
      const aside = await withStore<string[] | undefined>(idb, 'readonly', (s) => s.get(SET_ASIDE))
      if (aside?.length) copies.setAside = aside
    } catch {
      copies.refused = true
    }
  }
  return copies
}

/** Makes one of two differing copies the vault. The other is set aside in the
 *  same transaction, so both stay stored whatever happens. */
export async function settleVaultCopies(
  use: 'indexedDb' | 'localStorage',
  backends?: VaultBackends,
): Promise<void> {
  const { idb, storage } = resolve(backends)
  const local = readLocal(storage)
  if (!idb || local === null) return
  await withStore(idb, 'readwrite', (s) => {
    const current: IDBRequest<string | undefined> = s.get(RECORD)
    current.onsuccess = () => {
      const main = current.result
      if (main === undefined || main === local) return void s.put(local, RECORD)
      const aside: IDBRequest<string[] | undefined> = s.get(SET_ASIDE)
      aside.onsuccess = () => {
        s.put([...(aside.result ?? []), use === 'indexedDb' ? local : main], SET_ASIDE)
        s.put(use === 'indexedDb' ? main : local, RECORD)
      }
    }
    return current
  })
  storage?.removeItem(VAULT_STORAGE_KEY)
}

/** Swaps the vault with the oldest copy set aside. */
export async function switchVaultCopy(backends?: VaultBackends): Promise<void> {
  const { idb } = resolve(backends)
  if (!idb) return
  await withStore(idb, 'readwrite', (s) => {
    const aside: IDBRequest<string[] | undefined> = s.get(SET_ASIDE)
    aside.onsuccess = () => {
      const [next, ...others] = aside.result ?? []
      if (next === undefined) return
      const current: IDBRequest<string | undefined> = s.get(RECORD)
      current.onsuccess = () => {
        s.put(current.result === undefined ? others : [...others, current.result], SET_ASIDE)
        s.put(next, RECORD)
      }
    }
    return aside
  })
}

/**
 * Returns null only when no vault exists. Corrupted data throws
 * VaultFormatError — it must never read as "uninitialized", or the next save
 * would silently overwrite what might still be recoverable. Two different
 * copies throw VaultConflictError, for the same reason.
 */
export async function loadVaultFile(backends?: VaultBackends): Promise<EncryptedVaultFile | null> {
  const raw = await loadVaultRaw(backends)
  if (raw === null) return null
  const local = readLocal(resolve(backends).storage)
  if (local !== null && local !== raw) throw new VaultConflictError()
  return parseVaultFile(raw)
}

function notSaved(cause: unknown): StorageError {
  return new StorageError(`Could not persist the vault: ${reason(cause)}`)
}

/** Resolves only when the next load will find this file. */
export async function saveVaultFile(file: EncryptedVaultFile, backends?: VaultBackends): Promise<void> {
  const { idb, storage } = resolve(backends)
  const raw = serializeVault(file)
  let refusal: unknown = new Error('storage is blocked')
  if (idb) {
    try {
      await withStore(idb, 'readwrite', (s) => s.put(raw, RECORD))
      return
    } catch (cause) {
      refusal = cause
      // Loading reads IndexedDB first: a vault still in there would hide a
      // newer one written to localStorage. When it cannot be read either, only
      // a localStorage copy already in use tells that there is no other.
      const hidden = await readRecord(idb).then(
        (record) => record !== null,
        () => readLocal(storage) === null,
      )
      if (hidden) throw notSaved(cause)
    }
  }
  if (!storage) throw notSaved(refusal)
  try {
    storage.setItem(VAULT_STORAGE_KEY, raw)
  } catch (cause) {
    throw notSaved(idb ? refusal : cause)
  }
}

/** Deletes the stored vault (every IndexedDB record and any localStorage copy). Throws if any may remain. */
export async function clearVault(backends?: VaultBackends): Promise<void> {
  const { idb, storage } = resolve(backends)
  try {
    if (!storage) throw new Error('storage is blocked')
    storage.removeItem(VAULT_STORAGE_KEY)
    // One that cannot be opened now may open tomorrow, with the vault in it.
    if (idb) await withStore(idb, 'readwrite', (s) => s.clear()) // the vault and what was set aside
  } catch (cause) {
    throw new StorageError(`Could not erase the vault: ${reason(cause)}`)
  }
}
