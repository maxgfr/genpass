import { describe, expect, it } from 'vitest'
import { rawVaultBackups, vaultBackupFilename } from './vaultBackup'

const day = new Date(2026, 11, 4)

describe('vaultBackupFilename', () => {
  it('names a download after the local date, with an optional suffix', () => {
    expect(vaultBackupFilename(day)).toBe('genpass-vault-2026-12-04.json')
    expect(vaultBackupFilename(day, 'localstorage')).toBe('genpass-vault-2026-12-04-localstorage.json')
  })
})

describe('rawVaultBackups', () => {
  it('has nothing to offer when nothing is stored', () => {
    expect(rawVaultBackups({ indexedDb: null, localStorage: null }, day)).toEqual([])
  })

  it('offers one file when both stores hold the same bytes', () => {
    expect(rawVaultBackups({ indexedDb: '{"version":1}', localStorage: '{"version":1}' }, day)).toEqual([
      { filename: 'genpass-vault-2026-12-04.json', data: '{"version":1}' },
    ])
  })

  it('offers each copy, byte for byte, when the stores differ', () => {
    expect(rawVaultBackups({ indexedDb: '{"version":3}', localStorage: '{ "version": 1 }' }, day)).toEqual([
      { filename: 'genpass-vault-2026-12-04.json', data: '{"version":3}' },
      { filename: 'genpass-vault-2026-12-04-localstorage.json', data: '{ "version": 1 }' },
    ])
  })

  it('offers the copies set aside too', () => {
    const copies = { indexedDb: 'a', localStorage: null, setAside: ['b', 'c'] }
    expect(rawVaultBackups(copies, day)).toEqual([
      { filename: 'genpass-vault-2026-12-04.json', data: 'a' },
      { filename: 'genpass-vault-2026-12-04-other.json', data: 'b' },
      { filename: 'genpass-vault-2026-12-04-other-2.json', data: 'c' },
    ])
  })

  it('offers a localStorage-only copy under the plain name', () => {
    expect(rawVaultBackups({ indexedDb: null, localStorage: '{corrupt' }, day)).toEqual([
      { filename: 'genpass-vault-2026-12-04.json', data: '{corrupt' },
    ])
  })
})
