import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { newVaultKey, openVault, openWithKey, sealWithKey, type VaultKey } from '../lib/vaultCrypto'
import {
  VaultFormatError,
  VaultVersionError,
  assertVaultPayload,
  parseVaultFile,
  serializeVault,
  type EncryptedVaultFile,
  type VaultEntry,
} from '../lib/vaultFormat'
import { clearVault, loadVaultFile, saveVaultFile } from '../lib/vaultStorage'
import { removeEntry, upsertEntry, vaultReducer, type VaultState } from './vaultReducer'

/** A vault is already stored: creating one here would replace it. */
export class VaultExistsError extends Error {
  constructor() {
    super('A vault was already created in another tab. Unlock it instead.')
    this.name = 'VaultExistsError'
  }
}

/** The stored vault no longer opens with this tab's key: saving would replace it. */
export class VaultChangedError extends Error {
  constructor() {
    super('The vault was replaced in another tab. Lock it here, then unlock it again.')
    this.name = 'VaultChangedError'
  }
}

/** One tab at a time between reading the stored vault and writing it back. */
function exclusive<T>(run: () => Promise<T>): Promise<T> {
  const locks = globalThis.navigator?.locks
  return locks ? (locks.request('genpass-vault', run) as Promise<T>) : run()
}

/** The entries to change: this tab's, or the stored ones when another tab has
 *  saved since, so that a save never drops what the other tab added. */
async function latestEntries(key: VaultKey, known: EncryptedVaultFile, entries: VaultEntry[]): Promise<VaultEntry[]> {
  const stored = await loadVaultFile()
  if (!stored || stored.ciphertext === known.ciphertext) return entries
  if (stored.salt !== key.salt) throw new VaultChangedError()
  try {
    return (await openWithKey(key, stored)).entries
  } catch {
    throw new VaultChangedError()
  }
}

export interface NewEntry {
  label: string
  site?: string
  username?: string
  password: string
  notes?: string
}

export interface VaultApi {
  state: VaultState
  /** True when stored vault data exists but is damaged (not JSON, malformed
   *  fields at the supported version). */
  corrupt: boolean
  /** Format version of a stored vault written by another genpass (older or
   *  newer), which this build does not read; null otherwise. That vault is
   *  intact and kept untouched: never presented as damaged. */
  unsupportedVersion: number | null
  createVault: (masterPassword: string) => Promise<void>
  unlock: (masterPassword: string) => Promise<void>
  lock: () => void
  addEntry: (entry: NewEntry) => Promise<void>
  updateEntry: (entry: VaultEntry) => Promise<void>
  deleteEntry: (id: string) => Promise<void>
  changeMasterPassword: (current: string, next: string) => Promise<void>
  exportBlob: () => string | null
  importReplace: (json: string, password: string) => Promise<void>
  /** Destructive reset: deletes the stored vault and every entry in it.
   *  The only way out of a forgotten master password or a damaged blob. */
  eraseVault: () => Promise<void>
}

const VaultContext = createContext<VaultApi | null>(null)

interface VaultProviderProps {
  children: ReactNode
}

export function VaultProvider({ children }: VaultProviderProps) {
  const [state, dispatch] = useReducer(vaultReducer, { status: 'loading' })
  const [corrupt, setCorrupt] = useState(false)
  const [unsupportedVersion, setUnsupportedVersion] = useState<number | null>(null)
  // The key lives ONLY here — never in reducer state, wiped on lock.
  const keyRef = useRef<VaultKey | null>(null)
  const setKey = useCallback((next: VaultKey | null) => {
    if (keyRef.current && keyRef.current !== next) keyRef.current.key.fill(0)
    keyRef.current = next
  }, [])
  // Serialize saves so two rapid mutations cannot interleave writes.
  const saveChain = useRef<Promise<unknown>>(Promise.resolve())

  useEffect(() => {
    let live = true
    loadVaultFile().then(
      (file) => {
        if (live) dispatch({ type: 'INITIALIZED', file })
      },
      (err: unknown) => {
        if (!live) return
        // Either way the state stays 'loading', never 'uninitialized': a
        // save would overwrite data that is intact or possibly recoverable.
        // A vault from another genpass is not damaged: say so, leave it be.
        if (err instanceof VaultVersionError) setUnsupportedVersion(err.version)
        else setCorrupt(true)
      },
    )
    return () => {
      live = false
    }
  }, [])

  const createVault = useCallback(
    async (masterPassword: string) => {
      const key = await newVaultKey(masterPassword)
      const file = await sealWithKey(key, { entries: [] })
      const existing = await exclusive(async () => {
        const stored = await loadVaultFile()
        if (!stored) await saveVaultFile(file)
        return stored
      })
      if (existing) {
        dispatch({ type: 'INITIALIZED', file: existing })
        throw new VaultExistsError()
      }
      setKey(key)
      dispatch({ type: 'CREATED', file })
    },
    [setKey],
  )

  const unlock = useCallback(
    async (masterPassword: string) => {
      if (state.status !== 'locked') throw new Error('Vault is not locked')
      const file = (await loadVaultFile()) ?? state.file
      const { key, payload } = await openVault(file, masterPassword)
      // An import by an earlier version may have stored a file without entries.
      if (!Array.isArray(payload?.entries)) throw new VaultFormatError('The vault holds no list of entries.')
      setKey(key)
      dispatch({ type: 'UNLOCKED', entries: payload.entries, file })
    },
    [state, setKey],
  )

  const lock = useCallback(() => {
    setKey(null)
    dispatch({ type: 'LOCK' })
  }, [setKey])

  const mutateEntries = useCallback(
    async (mutate: (entries: readonly VaultEntry[]) => VaultEntry[]) => {
      const held = keyRef.current
      if (state.status !== 'unlocked' || !held) throw new Error('Vault is locked')
      // A copy of the key: a lock while this save waits in the chain wipes
      // the live key, and must not leave the save sealing under zeros.
      const own: VaultKey = { key: held.key.slice(), salt: held.salt }
      const task = saveChain.current
        .then(() =>
          exclusive(async () => {
            const entries = mutate(await latestEntries(own, state.file, state.entries))
            const file = await sealWithKey(own, { entries })
            await saveVaultFile(file)
            return { file, entries }
          }),
        )
        .finally(() => own.key.fill(0))
      saveChain.current = task.catch(() => {})
      const { file, entries } = await task
      // Locked meanwhile: the save is stored, and the next unlock reads it.
      if (keyRef.current === held) dispatch({ type: 'SAVED', file, entries })
    },
    [state],
  )

  const addEntry = useCallback(
    (entry: NewEntry) =>
      mutateEntries((entries) => {
        const now = Date.now()
        return upsertEntry(entries, { ...entry, id: crypto.randomUUID(), createdAt: now, updatedAt: now })
      }),
    [mutateEntries],
  )

  const updateEntry = useCallback(
    (entry: VaultEntry) =>
      mutateEntries((entries) => upsertEntry(entries, { ...entry, updatedAt: Date.now() })),
    [mutateEntries],
  )

  const deleteEntry = useCallback(
    (id: string) => mutateEntries((entries) => removeEntry(entries, id)),
    [mutateEntries],
  )

  const changeMasterPassword = useCallback(
    async (current: string, next: string) => {
      if (state.status !== 'unlocked') throw new Error('Vault is locked')
      // Verify the current password against the stored file before rekeying.
      const { key, file, entries } = await exclusive(async () => {
        const check = await openVault((await loadVaultFile()) ?? state.file, current)
        check.key.key.fill(0)
        const { entries } = check.payload
        const key = await newVaultKey(next)
        const file = await sealWithKey(key, { entries })
        await saveVaultFile(file)
        return { key, file, entries }
      })
      if (keyRef.current === null) {
        key.key.fill(0) // locked meanwhile: the new password opens it
        return
      }
      setKey(key)
      dispatch({ type: 'SAVED', file, entries })
    },
    [state, setKey],
  )

  const exportBlob = useCallback(() => {
    if (state.status === 'locked' || state.status === 'unlocked') return serializeVault(state.file)
    return null
  }, [state])

  const importReplace = useCallback(async (json: string, password: string) => {
    const file = parseVaultFile(json)
    const { key, payload } = await openVault(file, password)
    assertVaultPayload(payload) // before anything is replaced
    await saveVaultFile(file)
    setKey(key)
    dispatch({ type: 'REPLACED', file, entries: payload.entries })
  }, [setKey])

  const eraseVault = useCallback(async () => {
    await clearVault()
    setKey(null)
    setCorrupt(false)
    setUnsupportedVersion(null)
    dispatch({ type: 'ERASED' })
  }, [setKey])

  const api = useMemo<VaultApi>(
    () => ({
      state,
      corrupt,
      unsupportedVersion,
      createVault,
      unlock,
      lock,
      addEntry,
      updateEntry,
      deleteEntry,
      changeMasterPassword,
      exportBlob,
      importReplace,
      eraseVault,
    }),
    [state, corrupt, unsupportedVersion, createVault, unlock, lock, addEntry, updateEntry, deleteEntry, changeMasterPassword, exportBlob, importReplace, eraseVault],
  )

  return <VaultContext.Provider value={api}>{children}</VaultContext.Provider>
}

export function useVault(): VaultApi {
  const api = useContext(VaultContext)
  if (!api) throw new Error('useVault must be used inside <VaultProvider>')
  return api
}
