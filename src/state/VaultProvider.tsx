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
import { newVaultKey, openVault, sealWithKey, type VaultKey } from '../lib/vaultCrypto'
import { VaultVersionError, parseVaultFile, serializeVault, type VaultEntry } from '../lib/vaultFormat'
import { clearVault, loadVaultFile, saveVaultFile } from '../lib/vaultStorage'
import { removeEntry, upsertEntry, vaultReducer, type VaultState } from './vaultReducer'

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

  const persist = useCallback(
    (key: VaultKey, entries: VaultEntry[]) => {
      // A copy of the key: a lock while this save waits in the chain wipes
      // the live key, and must not leave the save sealing under zeros.
      const own: VaultKey = { key: key.key.slice(), salt: key.salt }
      const task = saveChain.current.then(async () => {
        const file = await sealWithKey(own, { entries }).finally(() => own.key.fill(0))
        await saveVaultFile(file)
        return file
      })
      saveChain.current = task.catch(() => {})
      return task
    },
    [],
  )

  const createVault = useCallback(
    async (masterPassword: string) => {
      const key = await newVaultKey(masterPassword)
      const file = await sealWithKey(key, { entries: [] })
      await saveVaultFile(file)
      setKey(key)
      dispatch({ type: 'CREATED', file })
    },
    [setKey],
  )

  const unlock = useCallback(
    async (masterPassword: string) => {
      if (state.status !== 'locked') throw new Error('Vault is not locked')
      const { key, payload } = await openVault(state.file, masterPassword)
      setKey(key)
      dispatch({ type: 'UNLOCKED', entries: payload.entries })
    },
    [state, setKey],
  )

  const lock = useCallback(() => {
    setKey(null)
    dispatch({ type: 'LOCK' })
  }, [setKey])

  const mutateEntries = useCallback(
    async (mutate: (entries: readonly VaultEntry[]) => VaultEntry[]) => {
      if (state.status !== 'unlocked' || !keyRef.current) throw new Error('Vault is locked')
      const entries = mutate(state.entries)
      const file = await persist(keyRef.current, entries)
      dispatch({ type: 'SAVED', file, entries })
    },
    [state, persist],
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
      const check = await openVault(state.file, current)
      check.key.key.fill(0)
      const key = await newVaultKey(next)
      const file = await sealWithKey(key, { entries: state.entries })
      await saveVaultFile(file)
      setKey(key)
      dispatch({ type: 'SAVED', file, entries: state.entries })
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
