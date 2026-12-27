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
import { closeSync, holdKey, onSynced, sync } from '../lib/sync-switch'
import { moveSyncKey, newVaultKey, openVault, openWithKey, sealWithKey, type VaultKey } from '../lib/vaultCrypto'
import {
  VaultFormatError,
  VaultVersionError,
  assertVaultPayload,
  parseVaultFile,
  serializeVault,
  type EncryptedVaultFile,
  type VaultEntry,
} from '../lib/vaultFormat'
import {
  StorageError,
  VaultConflictError,
  clearVault,
  exclusive,
  loadVaultFile,
  loadVaultRaw,
  readStoredVaultCopies,
  readSyncKey,
  saveVaultFile,
  settleVaultCopies,
  switchVaultCopy,
} from '../lib/vaultStorage'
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
  constructor(message = 'The vault was replaced in another tab. Lock it here, then unlock it again.') {
    super(message)
    this.name = 'VaultChangedError'
  }
}

/** There is no stored vault any more: saving would bring back what was erased. */
export class VaultErasedError extends VaultChangedError {
  constructor() {
    super('The vault was erased in another tab: nothing was saved. Export it from here if you still need it.')
    this.name = 'VaultErasedError'
  }
}

/** The vault an import or an erasure is about to replace is not the one that
 *  was shown, or sent: what was announced as deleted is not what would be. */
export class VaultOutdatedError extends Error {
  constructor() {
    super('This vault changed meanwhile: nothing was replaced.')
    this.name = 'VaultOutdatedError'
  }
}

interface OpenedVault {
  file: EncryptedVaultFile
  entries: VaultEntry[]
}

/** The vault to change: as this tab knows it, or as stored when another tab has
 *  saved since, so that a save never drops what the other tab added. */
async function latestVault(key: VaultKey, known: OpenedVault): Promise<OpenedVault> {
  const stored = await loadVaultFile().catch((err: unknown) => {
    if (!(err instanceof VaultConflictError)) throw err
    throw new VaultChangedError(
      'Nothing was saved: another copy of the vault was found on this device. Lock the vault here to choose between them.',
    )
  })
  if (!stored) throw new VaultErasedError()
  if (stored.ciphertext === known.file.ciphertext) return known
  if (stored.salt !== key.salt) throw new VaultChangedError()
  try {
    return { file: stored, entries: (await openWithKey(key, stored)).entries }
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

/** Why the stored vault cannot be shown. None of these is "no vault". */
type Problem = 'corrupt' | 'conflict' | 'unreadable' | { version: number }

function problemOf(err: unknown): Problem {
  if (err instanceof VaultVersionError) return { version: err.version }
  if (err instanceof VaultConflictError) return 'conflict'
  if (err instanceof StorageError) return 'unreadable'
  return 'corrupt'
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
  /** True when two different copies of the vault are stored: see settleCopies. */
  conflict: boolean
  /** True when the browser refused access to the storage where a vault may be. */
  unreadable: boolean
  /** True when another copy of the vault is kept on this device: see switchCopy. */
  hasOtherCopy: boolean
  /** Uses one of the two copies and sets the other aside, still stored. */
  settleCopies: (use: 'indexedDb' | 'localStorage') => Promise<void>
  /** Uses the copy set aside, and sets this one aside instead. */
  switchCopy: () => Promise<void>
  createVault: (masterPassword: string) => Promise<void>
  unlock: (masterPassword: string) => Promise<void>
  lock: () => void
  addEntry: (entry: NewEntry) => Promise<void>
  updateEntry: (entry: VaultEntry) => Promise<void>
  deleteEntry: (id: string) => Promise<void>
  changeMasterPassword: (current: string, next: string) => Promise<void>
  /** Shows what another tab has saved since. Throws when the stored vault is no
   *  longer the one opened here, or cannot be read. */
  refresh: () => Promise<unknown>
  /** The vault file as stored now, other tabs' changes included. `current` is
   *  false when that could not be read, and it is the vault as this tab has it. */
  exportBlob: () => Promise<{ json: string; current: boolean } | null>
  /** What an import would delete: how many entries (null when the stored vault
   *  is not the one open here), and which vault, for `importReplace`. */
  review: () => Promise<{ entries: number | null; revision: string | null }>
  /** Replaces the vault, as long as it is still the one of `revision`: by
   *  default, as this tab knows it. */
  importReplace: (json: string, password: string, revision?: string | null) => Promise<void>
  /** Destructive reset: deletes the stored vault and every entry in it, and
   *  forgets the storage it is synced with (the copy there stays). With `shown`,
   *  the vault as stored when the erasure was asked for, or as that storage
   *  has it, only as long as it is still that one.
   *  The only way out of a forgotten master password or a damaged blob. */
  eraseVault: (shown?: string | null) => Promise<void>
}

const VaultContext = createContext<VaultApi | null>(null)

interface VaultProviderProps {
  children: ReactNode
}

export function VaultProvider({ children }: VaultProviderProps) {
  const [state, dispatch] = useReducer(vaultReducer, { status: 'loading' })
  const [problem, setProblem] = useState<Problem | null>(null)
  const [hasOtherCopy, setHasOtherCopy] = useState(false)
  // The key lives ONLY here — never in reducer state, wiped on lock.
  const keyRef = useRef<VaultKey | null>(null)
  const setKey = useCallback((next: VaultKey | null) => {
    if (keyRef.current && keyRef.current !== next) keyRef.current.key.fill(0)
    keyRef.current = next
    holdKey(next)
  }, [])
  // Serialize saves so two rapid mutations cannot interleave writes.
  const saveChain = useRef<Promise<unknown>>(Promise.resolve())

  const load = useCallback(async (live: () => boolean = () => true) => {
    let file: EncryptedVaultFile | null = null
    let found: Problem | null = null
    try {
      file = await loadVaultFile()
    } catch (err) {
      // Whatever it is, the state never becomes 'uninitialized': a save would
      // overwrite data that is intact or possibly recoverable. A vault from
      // another genpass is not damaged: say so, leave it be.
      found = problemOf(err)
    }
    const { setAside } = await readStoredVaultCopies()
    if (!live()) return
    setProblem(found)
    setHasOtherCopy(setAside !== undefined)
    if (found === null) dispatch({ type: 'INITIALIZED', file })
  }, [])

  useEffect(() => {
    let live = true
    void load(() => live)
    return () => {
      live = false
    }
  }, [load])

  const settleCopies = useCallback(
    async (use: 'indexedDb' | 'localStorage') => {
      await exclusive(() => settleVaultCopies(use))
      await load()
    },
    [load],
  )

  const switchCopy = useCallback(async () => {
    await exclusive(() => switchVaultCopy())
    await load()
  }, [load])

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
      let file = state.file
      try {
        const stored = await loadVaultFile()
        if (!stored) {
          setHasOtherCopy(false)
          dispatch({ type: 'ERASED' })
          throw new VaultErasedError()
        }
        file = stored
      } catch (err) {
        if (err instanceof VaultConflictError) setProblem('conflict')
        // Refused for now: the vault as loaded still opens, to be read.
        if (!(err instanceof StorageError)) throw err
      }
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
            const entries = mutate((await latestVault(own, state)).entries)
            const file = await sealWithKey(own, { entries })
            await saveVaultFile(file)
            return { file, entries }
          }),
        )
        .finally(() => own.key.fill(0))
      saveChain.current = task.catch(() => {})
      const { file, entries } = await task
      sync.changed()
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
        const stored = await loadVaultFile()
        if (!stored) throw new VaultErasedError()
        const check = await openVault(stored, current)
        const { entries } = check.payload
        const key = await newVaultKey(next)
        const file = await sealWithKey(key, { entries })
        const syncKey = await moveSyncKey(check.key, key, await readSyncKey())
        check.key.key.fill(0)
        await saveVaultFile(file, undefined, syncKey)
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

  const refresh = useCallback(async () => {
    const held = keyRef.current
    if (state.status !== 'unlocked' || !held) return
    const own: VaultKey = { key: held.key.slice(), salt: held.salt }
    // In turn with the saves: what was read before one must not be shown after it.
    const task = saveChain.current.then(() => latestVault(own, state)).finally(() => own.key.fill(0))
    saveChain.current = task.catch(() => {})
    const latest = await task
    if (latest.file !== state.file && keyRef.current === held) dispatch({ type: 'SAVED', ...latest })
    return latest
  }, [state])

  const review = useCallback(async () => {
    const latest = await refresh().catch(() => undefined)
    if (latest) return { entries: latest.entries.length, revision: latest.file.ciphertext }
    const stored = await loadVaultFile().catch(() => null)
    return { entries: null, revision: stored?.ciphertext ?? null }
  }, [refresh])

  // A sync wrote in the stored vault: what is typed in a form stays there.
  const latestRefresh = useRef(refresh)
  useEffect(() => {
    latestRefresh.current = refresh
  }, [refresh])
  // Another vault, or none, is stored since: the next save says so.
  useEffect(() => onSynced(() => void latestRefresh.current().catch(() => {})), [])

  const exportBlob = useCallback(async () => {
    if (state.status !== 'locked' && state.status !== 'unlocked') return null
    const stored = await loadVaultFile().catch(() => null)
    return { json: serializeVault(stored ?? state.file), current: stored !== null }
  }, [state])

  const importReplace = useCallback(async (
    json: string,
    password: string,
    revision: string | null = 'file' in state ? (state.file?.ciphertext ?? null) : null,
  ) => {
    // Before any wait: a lock during one wipes the key, not the storage.
    const held = keyRef.current
    const own = held && { key: held.key.slice(), salt: held.salt }
    const replace = async () => {
      let file = parseVaultFile(json)
      const { key, payload } = await openVault(file, password)
      assertVaultPayload(payload) // before anything is replaced
      const synced = await exclusive(async () => {
        const stored = await loadVaultFile().catch((err: unknown) => {
          // The other copy is not the vault this replaces.
          if (err instanceof VaultConflictError) throw err
          return null
        })
        if ((stored?.ciphertext ?? null) !== revision) throw new VaultOutdatedError()
        // Of a vault that is not open here, it is of no use any more.
        const syncKey = own && (await moveSyncKey(own, key, await readSyncKey()))
        if (syncKey && stored && sync.isSetUp()) {
          // What it brings back or changes is dated now: as it was, a deletion on another device would win over it.
          const here = openWithKey(own, stored).then(({ entries }) => entries.map((entry) => JSON.stringify(entry)))
          const known = new Set(await here.catch(() => []))
          payload.entries = payload.entries.map((entry) =>
            known.has(JSON.stringify(entry)) ? entry : { ...entry, updatedAt: Date.now() },
          )
          file = await sealWithKey(key, payload)
        }
        await saveVaultFile(file, undefined, syncKey)
        return syncKey !== null
      })
      return { file, key, payload, synced }
    }
    const { file, key, payload, synced } = await replace().finally(() => own?.key.fill(0))
    if (!synced) closeSync().catch(() => {})
    if (state.status === 'unlocked' && keyRef.current === null) {
      key.key.fill(0) // locked meanwhile: the imported file's password opens it
      return
    }
    setKey(key)
    dispatch({ type: 'REPLACED', file, entries: payload.entries })
    sync.changed()
  }, [state, setKey])

  const eraseVault = useCallback(async (shown?: string | null) => {
    const check = async () => {
      if (shown !== undefined && (await loadVaultRaw()) !== shown) throw new VaultOutdatedError()
    }
    await check()
    // First: what it keeps here holds passwords too. When it cannot be erased, nothing is.
    if (globalThis.indexedDB) await sync.forget()
    // Not between another tab's reading and writing: it would write it all back.
    await exclusive(async () => {
      await check()
      await clearVault()
    })
    setKey(null)
    setProblem(null)
    setHasOtherCopy(false)
    dispatch({ type: 'ERASED' })
  }, [setKey])

  const api = useMemo<VaultApi>(
    () => ({
      state,
      corrupt: problem === 'corrupt',
      unsupportedVersion: typeof problem === 'object' ? (problem?.version ?? null) : null,
      conflict: problem === 'conflict',
      unreadable: problem === 'unreadable',
      hasOtherCopy,
      settleCopies,
      switchCopy,
      createVault,
      unlock,
      lock,
      addEntry,
      updateEntry,
      deleteEntry,
      changeMasterPassword,
      refresh,
      review,
      exportBlob,
      importReplace,
      eraseVault,
    }),
    [state, problem, hasOtherCopy, settleCopies, switchCopy, createVault, unlock, lock, addEntry, updateEntry, deleteEntry, changeMasterPassword, refresh, review, exportBlob, importReplace, eraseVault],
  )

  return <VaultContext.Provider value={api}>{children}</VaultContext.Provider>
}

export function useVault(): VaultApi {
  const api = useContext(VaultContext)
  if (!api) throw new Error('useVault must be used inside <VaultProvider>')
  return api
}
