/**
 * The entries of the vault on a storage that belongs to the user (GitHub, GitLab, Codeberg, S3, WebDAV, a folder), with
 * localkeep, which encrypts them end to end under a key of its own (the setup code). Every device keeps its own vault
 * and master password: neither goes there, nor the settings. What localkeep stores on this device is sealed under a key
 * that is stored beside the vault, itself sealed under the vault's: it is of use only while the vault is open.
 */
import { createKeep, KeepError, type Adapter, type Keep } from 'localkeep'
import { heldKey, tellSynced } from './sync-switch'
import { newSyncKey, openSyncKey, openWithKey, sealSyncKey, sealWithKey, type VaultKey } from './vaultCrypto'
import { fromBase64, isVaultEntry, parseVaultFile, serializeVault, type VaultEntry } from './vaultFormat'
import { exclusive, readVaultRecords, replaceVaultRecords, type VaultRecords } from './vaultStorage'

export { mountPanel } from 'localkeep/panel'

const ENTRIES = 'entries/'

/** What the storage already has is left as it is: this device can say nothing of these entries. */
let damaged: ReadonlySet<string> = new Set()
/** What came and this version cannot show, until the vault is opened again: each sync would keep a safety copy for it. */
const refused = new Set<string>()

/** How many entries of this device the storage does not get. */
let leftOut = 0
export const countLeftOut = () => leftOut

/** By value, whatever the order of the fields. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  const [mine, theirs] = [new Map(Object.entries(a)), new Map(Object.entries(b))]
  return (
    Array.isArray(a) === Array.isArray(b) &&
    mine.size === theirs.size &&
    [...mine].every(([key, value]) => theirs.has(key) && same(value, theirs.get(key)))
  )
}

/** Entries by key. An incomplete one, or two under one id (an import by an earlier version), are named apart. */
export function recordsOf(entries: readonly unknown[]) {
  const records = new Map<string, VaultEntry>()
  const unreadable = new Set<string>()
  let count = 0
  for (const entry of entries) {
    const id = (entry as Partial<VaultEntry> | null)?.id
    const key = ENTRIES + String(id)
    if (isVaultEntry(entry) && !records.has(key) && !unreadable.has(key)) {
      records.set(key, entry)
      continue
    }
    count += records.delete(key) ? 2 : 1
    unreadable.add(key)
  }
  return { records, unreadable, count }
}

/** In the place of the one with its id, else among the others by date: as a single device would list them. */
export function withEntry(entries: readonly VaultEntry[], entry: VaultEntry): VaultEntry[] {
  const next = [...entries]
  const at = next.findIndex((e) => e?.id === entry.id)
  if (at !== -1) next[at] = entry
  else next.splice(next.findLastIndex((e) => e?.createdAt <= entry.createdAt) + 1, 0, entry)
  return next
}

/** Runs with a copy of the vault's key: a lock wipes the other one, and nothing may be sealed under zeros. */
async function withKey<T>(run: (key: VaultKey) => Promise<T>): Promise<T> {
  const held = heldKey()
  if (!held) throw new KeepError('stopped', 'the vault is locked')
  const own: VaultKey = { key: held.key.slice(), salt: held.salt }
  try {
    return await run(own)
  } finally {
    own.key.fill(0)
  }
}

/** The stored records, when the vault still is the one opened in this tab. */
async function currentRecords(key: VaultKey): Promise<VaultRecords> {
  const stored = await readVaultRecords()
  if (!stored) throw new Error('The vault was erased.')
  if (parseVaultFile(stored.vault).salt !== key.salt) throw new Error('The vault was replaced in another tab.')
  return stored
}

/** The key this tab's keep was made with, as it is sealed beside the vault. */
let syncKey: string | undefined

/** The stored entries. Rejects rather than give those of another vault: what they lack would pass for deleted. */
async function openStored(key: VaultKey) {
  const stored = await currentRecords(key)
  // Another copy of the vault was picked, or it was erased and made again
  if (!syncKey || (await openSyncKey(key, stored.syncKey)) !== syncKey) {
    throw new Error('Another copy of the vault is in use. Lock it, then unlock it again.')
  }
  const { entries } = await openWithKey(key, parseVaultFile(stored.vault))
  if (!Array.isArray(entries)) throw new Error('The vault holds no list of entries.')
  return { stored, entries }
}

export const adapter: Adapter = {
  app: 'genpass',
  schema: 1,
  // `replaceVaultRecords` compares in the transaction that writes
  atomic: true,
  // One that was refused is not there, and was not deleted
  owns: (key) => (refused.has(key) ? undefined : key.startsWith(ENTRIES)),
  skip: (key) => damaged.has(key) || refused.has(key),
  label: (_key, value) => (value as VaultEntry).label,
  date: (_key, value) => (value as VaultEntry).updatedAt,

  read: () =>
    withKey(async (key) => {
      const { records, unreadable, count } = recordsOf((await openStored(key)).entries)
      damaged = unreadable
      leftOut = count
      return records
    }),

  // One at a time with the saves of the app: each reads the vault, then writes the whole of it
  apply: ({ put, remove, expected, signal }) =>
    exclusive(() =>
      withKey(async (key) => {
        const { stored, entries } = await openStored(key)
        const { records: here, unreadable } = recordsOf(entries)
        const asRead = (k: string) => !unreadable.has(k) && same(here.get(k), expected.get(k))
        if (![...put.keys(), ...remove].every(asRead)) return false
        const unknown = [...put].filter(([k, value]) => !(isVaultEntry(value) && ENTRIES + value.id === k))
        for (const [k] of unknown) refused.add(k)
        // Asked again without them
        if (unknown.length > 0) return false
        const removed = new Set(remove)
        let next = entries.filter((entry) => !removed.has(ENTRIES + entry?.id))
        for (const value of put.values()) next = withEntry(next, value as VaultEntry)
        const vault = serializeVault(await sealWithKey(key, { entries: next }))
        // Disconnected, or about to be erased, while this waited for its turn
        if (signal?.aborted) throw new KeepError('stopped')
        return replaceVaultRecords(stored, { ...stored, vault })
      }),
    ),
}

/** Erases what localkeep keeps here, without its key: it need not be read. */
async function forgetAll(): Promise<void> {
  const made = createKeep({ adapter })
  await made.forget()
  await made.close()
}

/** The key of what localkeep stores here. When it is lost, so is what it sealed: forgotten, then set up again. */
const getSyncKey = () =>
  withKey(async (key) => {
    for (;;) {
      const stored = await currentRecords(key)
      const known = await openSyncKey(key, stored.syncKey)
      if (known !== undefined) return known
      await forgetAll()
      const made = await newSyncKey()
      if (await replaceVaultRecords(stored, { ...stored, syncKey: await sealSyncKey(key, made) })) return made
    }
  })

async function makeKeep(): Promise<Keep> {
  const made = await getSyncKey()
  const raw = fromBase64(made)
  // The one key that is not pqbox's to hold: localkeep takes it as the browser's own, which gives it to nobody
  const atRest = await crypto.subtle.importKey('raw', raw as BufferSource, 'AES-GCM', false, ['encrypt', 'decrypt'])
  raw.fill(0)
  if (!heldKey()) throw new KeepError('stopped', 'the vault is locked')
  syncKey = made
  return createKeep({
    adapter,
    atRest,
    courier: `${import.meta.env.BASE_URL}localkeep.html`,
    onApplied: tellSynced,
  })
}

let current: Promise<Keep> | undefined

/** One per page, while the vault is open; rejects while it is locked. */
export function getKeep(): Promise<Keep> {
  if (current) return current
  const making = makeKeep().catch((error: unknown) => {
    if (current === making) current = undefined
    throw error
  })
  current = making
  return making
}

export async function closeKeep(): Promise<void> {
  const closing = current
  current = undefined
  syncKey = undefined
  refused.clear()
  // Made while the vault was being locked, it is closed all the same
  await (await closing?.catch(() => undefined))?.close()
}

/** Syncs until the storage has the whole vault as it is stored here, and gives that vault; undefined when it has not, or
 *  when the user chose that nothing goes by itself. */
export async function sendLatest(): Promise<string | undefined> {
  const keep = await getKeep()
  await keep.readTarget() // once the settings are read
  if (!keep.state.auto) return undefined
  for (let i = 0; i < 3; i++) {
    const before = await readVaultRecords()
    const { status } = await keep.sync()
    if (status !== 'done' || leftOut > 0 || keep.state.skipped.length > 0) return undefined
    const after = await readVaultRecords()
    // Else something came, or another tab saved: perhaps after the vault was read to be sent
    if (after && after.vault === before?.vault) return after.vault
  }
  return undefined
}

/** What `sync-switch.ts` needs of it, whether the vault is open or not. */
export const keep = {
  // Made when it was not: another tab may have set sync up since
  changed: () =>
    void getKeep()
      .then((made) => made.changed())
      .catch(() => {}),
  async forget() {
    // First: it stops what runs, here and in every tab, where closing waits for a setup to end
    await forgetAll()
    await closeKeep()
  },
}
