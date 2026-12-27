// This device, with its real vault and database, and another one that only holds records, on one storage in memory:
// what localkeep really asks of the adapter.
import { IDBFactory } from 'fake-indexeddb'
import type { Adapter, KeepOptions } from 'localkeep'
import { beforeEach, expect, test, vi } from 'vitest'
import { memoryStorage } from '../test/helpers'
import { newVaultKey, openVault, sealWithKey, type VaultKey } from './vaultCrypto'
import type { VaultEntry } from './vaultFormat'
import { clearVault, loadVaultFile, saveVaultFile } from './vaultStorage'

const files = new Map<string, { content: string; sha: string }>()
let version = 0
const storage = async (url: string, { method = 'GET', body }: RequestInit): Promise<Response> => {
  const path = decodeURIComponent(new URL(url).pathname)
  if (!path.includes('/contents/')) return Response.json({ private: true, permissions: { push: true } })
  const file = files.get(path)
  if (method === 'GET') {
    return file
      ? Response.json({ type: 'file', size: file.content.length, encoding: 'base64', ...file })
      : Response.json({}, { status: 404 })
  }
  const { sha, content } = JSON.parse(String(body)) as { sha?: string; content: string }
  if (sha !== file?.sha) return Response.json({}, { status: 409 })
  files.set(path, { content, sha: `v${(version += 1)}` })
  return Response.json({})
}
const wire = vi.hoisted(() => ({ fetch: undefined as unknown }))
wire.fetch = storage

// Straight to the storage, without the frame that a page needs, and only when asked.
vi.mock('localkeep', async (original) => {
  const real = await original<typeof import('localkeep')>()
  const last = new Map<string, Promise<unknown>>()
  const locksOf = (device: string) => ({
    request: (name: string, given: unknown, work = given as (lock: unknown) => unknown) => {
      const run = () => work({ name })
      const turn = (last.get(device + name) ?? Promise.resolve()).then(run, run)
      last.set(device + name, turn)
      return turn
    },
  })
  const createKeep = real.createKeep as unknown as (options: KeepOptions, given: object) => unknown
  return {
    ...real,
    createKeep: (options: KeepOptions, database?: IDBFactory) =>
      createKeep(
        { adapter: options.adapter, atRest: options.atRest, onApplied: options.onApplied },
        {
          indexedDB: database ?? globalThis.indexedDB,
          locks: locksOf(database ? 'phone' : 'here'),
          channel: undefined,
          fetch: (url: string, init: RequestInit) => (wire.fetch as typeof storage)(url, init),
          rest: async () => {},
          later: () => () => {},
        },
      ),
  }
})

const { countLeftOut, getKeep, closeKeep, withEntry } = await import('./sync')
const { holdKey } = await import('./sync-switch')
const { createKeep } = (await import('localkeep')) as unknown as {
  createKeep: (options: { adapter: Adapter }, database: IDBFactory) => Awaited<ReturnType<typeof getKeep>>
}

const TARGET = { kind: 'github', repo: 'me/data', token: 'T' } as const
const entry = (id: string, changes: Partial<VaultEntry> = {}): VaultEntry => ({
  id,
  label: `Entry ${id}`,
  password: 'p',
  createdAt: 10,
  updatedAt: 10,
  ...changes,
})

let key: VaultKey
const save = async (...entries: unknown[]) =>
  saveVaultFile(await sealWithKey(key, { entries: entries as VaultEntry[] }))
const stored = async () => (await openVault((await loadVaultFile())!, 'pw')).payload.entries
const done = async (result: Promise<{ status: string }>) => expect(await result).toMatchObject({ status: 'done' })

/** The other device. */
const phone = new Map<string, unknown>()
let phoneKeep: Awaited<ReturnType<typeof getKeep>>

beforeEach(async () => {
  await closeKeep()
  vi.stubGlobal('localStorage', memoryStorage())
  globalThis.indexedDB = new IDBFactory()
  files.clear()
  phone.clear()
  key = await newVaultKey('pw')
  holdKey(key)
  phoneKeep = createKeep(
    {
      adapter: {
        app: 'genpass',
        schema: 1,
        date: (_key, value) => (value as VaultEntry).updatedAt,
        read: () => new Map(phone),
        apply: ({ put, remove }) => {
          for (const [k, value] of put) phone.set(k, value)
          for (const k of remove) phone.delete(k)
        },
      },
    },
    new IDBFactory(),
  )
})

async function connect() {
  const keep = await getKeep()
  await done(keep.configure(TARGET))
  await done(phoneKeep.useSetupCode(await keep.setupCode()))
  return keep
}

test('one entry changed on both devices: the last one shows, and the other can be put back', async () => {
  await save(entry('a', { extra: 'of a later version' } as object), entry('b'))
  const keep = await connect()
  expect(phone.get('entries/a')).toMatchObject({ extra: 'of a later version' })

  await save(entry('a', { password: 'here', updatedAt: 20 }), entry('b'))
  phone.set('entries/a', entry('a', { password: 'there', updatedAt: 30 }))
  await done(phoneKeep.sync())
  await done(keep.sync())
  expect(await stored()).toEqual([entry('a', { password: 'there', updatedAt: 30 }), entry('b')])
  expect(keep.state.aside).toHaveLength(1)
  await keep.restoreAside(keep.state.aside[0]!.id)
  expect((await stored())[0]).toMatchObject({ password: 'here' })
  await done(keep.sync())
  await done(phoneKeep.sync())
  expect(phone.get('entries/a')).toMatchObject({ password: 'here' })
})

test('entries that are not whole stay as they are, are neither sent nor deleted elsewhere, and are counted', async () => {
  await save(entry('a'), entry('b'), entry('c'))
  const keep = await connect()
  const broken = [entry('a'), { id: 'b', label: 'no password' }, entry('c'), entry('c', { password: 'twin' }), null]
  await save(...broken)
  phone.set('entries/d', entry('d', { createdAt: 20 }))
  await done(phoneKeep.sync())
  await done(keep.sync())
  await done(phoneKeep.sync())
  expect(countLeftOut()).toBe(4)
  expect(await stored()).toEqual([...broken.slice(0, -1), entry('d', { createdAt: 20 }), null])
  expect([...phone.values()]).toEqual([entry('a'), entry('b'), entry('c'), entry('d', { createdAt: 20 })])
})

test('an entry this version cannot show is not written, nor deleted from the storage', async () => {
  await save(entry('a'))
  const keep = await connect()
  phone.set('entries/z', { id: 'z', kind: 'card' })
  await done(phoneKeep.sync())
  for (let i = 0; i < 3; i++) {
    await done(keep.sync())
    await done(phoneKeep.sync())
  }
  expect(await stored()).toEqual([entry('a')])
  expect([...phone.keys()].sort()).toEqual(['entries/a', 'entries/z'])
  // Readable at last
  phone.set('entries/z', entry('z'))
  await done(phoneKeep.sync())
  await done(keep.sync())
  expect(await stored()).toEqual([entry('a'), entry('z')])
})

test('locked, erased, or replaced under the same key: the sync stops instead of finding nothing', async () => {
  await save(entry('a'))
  const keep = await connect()
  const failed = async () => expect(await keep.sync()).toMatchObject({ status: 'error' })
  // Another copy of this very vault, picked in another tab: the key of the sync went with it
  const db = await new Promise<IDBDatabase>((ok) => {
    const request = indexedDB.open('genpass-vault', 1)
    request.onsuccess = () => ok(request.result)
  })
  db.transaction('kv', 'readwrite').objectStore('kv').delete('sync-key')
  db.close()
  await save()
  await failed()
  await clearVault()
  await failed()
  holdKey(null)
  await closeKeep()
  await expect(getKeep()).rejects.toThrow()
  await done(phoneKeep.sync())
  expect([...phone.keys()]).toEqual(['entries/a'])
})

test('an entry goes in the place of the one it replaces, else among the others by date', () => {
  const [a, b, c] = [entry('a', { createdAt: 1 }), entry('b', { createdAt: 2 }), entry('c', { createdAt: 3 })]
  expect(withEntry([a, c], b)).toEqual([a, b, c])
  expect(withEntry([b, c], a)).toEqual([a, b, c])
  expect(withEntry([], a)).toEqual([a])
  expect(withEntry([a, b, c], { ...b, label: 'B' })).toEqual([a, { ...b, label: 'B' }, c])
})
