// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react'
import { IDBFactory, IDBObjectStore } from 'fake-indexeddb'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { VaultFormatError, parseVaultFile, serializeVault } from '../lib/vaultFormat'
import { VaultDecryptError, openSyncKey, openVault, sealSyncKey, sealVault } from '../lib/vaultCrypto'
import { readSyncKey, readVaultRecords, replaceVaultRecords } from '../lib/vaultStorage'
import { sync } from '../lib/sync-switch'
import { storedVault } from '../test/helpers'
import { VaultOutdatedError, VaultProvider, useVault } from './VaultProvider'

let api: ReturnType<typeof useVault>

function Probe() {
  api = useVault()
  return <span data-testid="status">{api.state.status}</span>
}

function renderVault() {
  return render(
    <VaultProvider>
      <Probe />
    </VaultProvider>,
  )
}

async function status(expected: string) {
  await waitFor(() => expect(screen.getByTestId('status').textContent).toBe(expected))
}

beforeEach(() => localStorage.clear())

describe('VaultProvider', () => {
  it('initializes to uninitialized on first run', async () => {
    renderVault()
    await status('uninitialized')
  })

  it('create → add → the stored blob is valid and contains no plaintext', async () => {
    renderVault()
    await status('uninitialized')
    await act(() => api.createVault('master-pw'))
    await status('unlocked')
    await act(() => api.addEntry({ label: 'Email', password: 'Sup3rS3cret!' }))
    const raw = (await storedVault())!
    expect(raw).not.toContain('Sup3rS3cret!')
    expect(raw).not.toContain('master-pw')
    expect(raw).not.toContain('Email')
    expect(parseVaultFile(raw).version).toBe(2)
  })

  it('lock drops entries; unlock with the right password restores them', async () => {
    renderVault()
    await status('uninitialized')
    await act(() => api.createVault('master-pw'))
    await act(() => api.addEntry({ label: 'Email', password: 'pw1' }))
    act(() => api.lock())
    await status('locked')
    await act(() => api.unlock('master-pw'))
    await status('unlocked')
    expect(api.state.status === 'unlocked' && api.state.entries[0]!.label).toBe('Email')
  })

  it('unlock with a wrong password rejects and stays locked', async () => {
    renderVault()
    await status('uninitialized')
    await act(() => api.createVault('master-pw'))
    act(() => api.lock())
    await expect(act(() => api.unlock('nope'))).rejects.toBeInstanceOf(VaultDecryptError)
    await status('locked')
  })

  it('a reload (remount) finds the persisted vault locked', async () => {
    const { unmount } = renderVault()
    await status('uninitialized')
    await act(() => api.createVault('master-pw'))
    unmount()
    renderVault()
    await status('locked')
  })

  it('update and delete persist', async () => {
    renderVault()
    await status('uninitialized')
    await act(() => api.createVault('pw'))
    await act(() => api.addEntry({ label: 'A', password: '1' }))
    const id = api.state.status === 'unlocked' ? api.state.entries[0]!.id : ''
    await act(() =>
      api.updateEntry({
        ...(api.state.status === 'unlocked' ? api.state.entries[0]! : (null as never)),
        label: 'B',
      }),
    )
    expect(api.state.status === 'unlocked' && api.state.entries[0]!.label).toBe('B')
    await act(() => api.deleteEntry(id))
    expect(api.state.status === 'unlocked' && api.state.entries).toEqual([])
  })

  it('changeMasterPassword requires the current password and re-encrypts', async () => {
    renderVault()
    await status('uninitialized')
    await act(() => api.createVault('old-pw'))
    await act(() => api.addEntry({ label: 'A', password: '1' }))
    await expect(act(() => api.changeMasterPassword('wrong', 'new-pw'))).rejects.toBeInstanceOf(
      VaultDecryptError,
    )
    await act(() => api.changeMasterPassword('old-pw', 'new-pw'))
    act(() => api.lock())
    await expect(act(() => api.unlock('old-pw'))).rejects.toBeInstanceOf(VaultDecryptError)
    await act(() => api.unlock('new-pw'))
    await status('unlocked')
    expect(api.state.status === 'unlocked' && api.state.entries[0]!.label).toBe('A')
  })

  it('export → import round-trips into a fresh vault (replace)', async () => {
    const first = renderVault()
    await status('uninitialized')
    await act(() => api.createVault('pw-a'))
    await act(() => api.addEntry({ label: 'Roundtrip', password: 's3cret' }))
    const blob = (await api.exportBlob())!.json
    first.unmount()
    localStorage.clear()
    globalThis.indexedDB = new IDBFactory()

    renderVault()
    await status('uninitialized')
    await act(() => api.importReplace(blob, 'pw-a'))
    await status('unlocked')
    expect(api.state.status === 'unlocked' && api.state.entries[0]!.label).toBe('Roundtrip')
    // Imported blob is now the persisted vault.
    expect(parseVaultFile((await storedVault())!)).toEqual(parseVaultFile(blob))
  })

  it('a lock during an import stays: the imported vault is stored, not opened', async () => {
    renderVault()
    await status('uninitialized')
    await act(() => api.createVault('pw-a'))
    const imported = serializeVault(
      await sealVault({ entries: [{ id: '1', label: 'Imported', password: 'p', createdAt: 1, updatedAt: 1 }] }, 'pw-b'),
    )
    await act(async () => {
      const importing = api.importReplace(imported, 'pw-b')
      api.lock()
      await importing
    })
    await status('locked')
    await act(() => api.unlock('pw-b'))
    expect(api.state.status === 'unlocked' && api.state.entries.map((e) => e.label)).toEqual(['Imported'])
  })

  it('import with a wrong password leaves the existing vault untouched', async () => {
    renderVault()
    await status('uninitialized')
    await act(() => api.createVault('pw-a'))
    const blob = (await api.exportBlob())!.json
    await expect(act(() => api.importReplace(blob, 'wrong'))).rejects.toBeInstanceOf(VaultDecryptError)
    await status('unlocked')
  })

  it.each([
    ['no entries', { hello: true }],
    ['nothing at all', null],
    ['an entry without a password', { entries: [{ id: '1', label: 'A', createdAt: 1, updatedAt: 1 }] }],
    ['a label that is not text', { entries: [{ id: '1', label: {}, password: 'p', createdAt: 1, updatedAt: 1 }] }],
  ])('import refuses a file that opens but holds %s, before replacing anything', async (_name, content) => {
    renderVault()
    await status('uninitialized')
    await act(() => api.createVault('pw-a'))
    await act(() => api.addEntry({ label: 'Kept', password: 's3cret' }))
    const stored = await storedVault()
    const bad = serializeVault(await sealVault(content as never, 'pw-b'))
    await act(async () => {
      await expect(api.importReplace(bad, 'pw-b')).rejects.toBeInstanceOf(VaultFormatError)
    })
    expect(await storedVault()).toBe(stored)
    expect(api.state.status === 'unlocked' && api.state.entries.map((e) => e.label)).toEqual(['Kept'])
  })

  describe('with a storage set up', () => {
    /** The key of the sync, as sync.ts leaves it beside the vault. */
    async function setUp(password: string) {
      const stored = (await readVaultRecords())!
      const { key } = await openVault(parseVaultFile(stored.vault), password)
      await replaceVaultRecords(stored, { ...stored, syncKey: await sealSyncKey(key, 'the key') })
    }
    const kept = async (password: string) =>
      openSyncKey((await openVault(parseVaultFile((await storedVault())!), password)).key, await readSyncKey())

    it('a lock during an import keeps it connected', async () => {
      renderVault()
      await status('uninitialized')
      await act(() => api.createVault('pw-a'))
      await setUp('pw-a')
      const imported = serializeVault(await sealVault({ entries: [] }, 'pw-b'))
      await act(async () => {
        const importing = api.importReplace(imported, 'pw-b')
        api.lock()
        await importing
      })
      expect(await kept('pw-b')).toBe('the key')
    })

    it('dates what an import brings back or changes: else a deletion on another device would win over it', async () => {
      renderVault()
      await status('uninitialized')
      await act(() => api.createVault('pw-a'))
      const bank = { id: 'bank', label: 'Bank', password: '1', createdAt: 1, updatedAt: 1 }
      const mail = { ...bank, id: 'mail', label: 'Mail' }
      const imported = serializeVault(await sealVault({ entries: [bank, mail] }, 'pw-a'))

      // Without a storage, the vault is the file as it is
      await act(() => api.importReplace(imported, 'pw-a'))
      expect(await storedVault()).toBe(imported)

      await act(() => api.deleteEntry('bank'))
      await setUp('pw-a')
      const isSetUp = vi.spyOn(sync, 'isSetUp').mockReturnValue(true)
      const load = vi.spyOn(sync, 'load').mockRejectedValue(new Error('not here'))
      try {
        const before = Date.now()
        await act(() => api.importReplace(imported, 'pw-a'))
        const { payload } = await openVault(parseVaultFile((await storedVault())!), 'pw-a')
        expect(payload.entries).toEqual([{ ...bank, updatedAt: expect.any(Number) }, mail])
        expect(payload.entries[0]!.updatedAt).toBeGreaterThanOrEqual(before)
        expect(api.state).toMatchObject({ status: 'unlocked', entries: payload.entries })
        expect(await kept('pw-a')).toBe('the key')
      } finally {
        isSetUp.mockRestore()
        load.mockRestore()
      }
    })

    it('a key that cannot be read for now is not dropped: the password stays as it was', async () => {
      renderVault()
      await status('uninitialized')
      await act(() => api.createVault('pw-a'))
      await setUp('pw-a')
      const get = IDBObjectStore.prototype.get
      const refused = vi.spyOn(IDBObjectStore.prototype, 'get').mockImplementation(function (this: InstanceType<typeof IDBObjectStore>, key) {
        if (key === 'sync-key') throw new DOMException('for now', 'UnknownError')
        return get.call(this, key as IDBValidKey)
      })
      try {
        await act(async () => {
          await expect(api.changeMasterPassword('pw-a', 'pw-b')).rejects.toThrow()
        })
      } finally {
        refused.mockRestore()
      }
      expect(await kept('pw-a')).toBe('the key')
    })
  })

  describe('with a second tab', () => {
    let other: ReturnType<typeof useVault>

    function OtherTab() {
      other = useVault()
      return null
    }

    function openOtherTab() {
      render(
        <VaultProvider>
          <OtherTab />
        </VaultProvider>,
      )
      return waitFor(() => expect(other.state.status).not.toBe('loading'))
    }

    const labels = (vault: ReturnType<typeof useVault>) =>
      vault.state.status === 'unlocked' ? vault.state.entries.map((e) => e.label) : null

    it('keeps the entries both tabs add', async () => {
      renderVault()
      await status('uninitialized')
      await act(() => api.createVault('pw'))
      await openOtherTab()
      await act(() => other.unlock('pw'))
      await act(() => api.addEntry({ label: 'From A', password: '1' }))
      await act(() => other.addEntry({ label: 'From B', password: '2' }))
      expect(labels(other)).toEqual(['From A', 'From B'])
      act(() => api.lock())
      await act(() => api.unlock('pw'))
      expect(labels(api)).toEqual(['From A', 'From B'])
    })

    it('exports what is stored, not what this tab last saw', async () => {
      renderVault()
      await status('uninitialized')
      await act(() => api.createVault('pw'))
      await openOtherTab()
      await act(() => other.unlock('pw'))
      await act(() => api.addEntry({ label: 'From A', password: '1' }))

      const { json, current } = (await other.exportBlob())!
      expect(current).toBe(true)
      const { payload } = await openVault(parseVaultFile(json), 'pw')
      expect(payload.entries.map((e) => e.label)).toEqual(['From A'])

      // Erased since: the copy in this tab is the last one, and says so.
      await act(() => api.eraseVault())
      expect(await other.exportBlob()).toMatchObject({ current: false })
    })

    it('does not bring back a vault the other tab erased', async () => {
      renderVault()
      await status('uninitialized')
      await act(() => api.createVault('pw'))
      await act(() => api.addEntry({ label: 'Erased', password: '1' }))
      await openOtherTab()
      await act(() => other.unlock('pw'))
      await act(() => api.eraseVault())

      await act(async () => {
        await expect(other.addEntry({ label: 'Late', password: '2' })).rejects.toThrow(/erased in another tab/)
      })
      await act(async () => {
        await expect(other.changeMasterPassword('pw', 'new-pw')).rejects.toThrow(/erased in another tab/)
      })
      expect(await storedVault()).toBeNull()

      act(() => other.lock())
      await act(async () => {
        await expect(other.unlock('pw')).rejects.toThrow(/erased in another tab/)
      })
      expect(other.state.status).toBe('uninitialized')
      expect(await storedVault()).toBeNull()
    })

    it('replaces nothing by an import but the vault that was shown', async () => {
      renderVault()
      await status('uninitialized')
      await act(() => api.createVault('pw'))
      const file = (await api.exportBlob())!.json
      await openOtherTab()
      await act(() => other.unlock('pw'))

      // A sync brings something in, and this tab already shows it when the import is confirmed
      const shown = await act(() => api.review())
      expect(shown.entries).toBe(0)
      await act(() => other.addEntry({ label: 'Meanwhile', password: '1' }))
      await act(() => api.refresh())
      await act(async () => {
        await expect(api.importReplace(file, 'pw', shown.revision)).rejects.toBeInstanceOf(VaultOutdatedError)
      })
      expect(labels(api)).toEqual(['Meanwhile'])

      // Its password changed: this tab can no longer tell what is in it
      const again = await act(() => api.review())
      await act(() => other.changeMasterPassword('pw', 'new-pw'))
      const stored = await storedVault()
      await act(async () => {
        await expect(api.importReplace(file, 'pw', again.revision)).rejects.toBeInstanceOf(VaultOutdatedError)
      })
      expect(await storedVault()).toBe(stored)
      expect((await act(() => api.review())).entries).toBeNull()
    })

    it('erases nothing but the vault that was sent', async () => {
      renderVault()
      await status('uninitialized')
      await act(() => api.createVault('pw'))
      const sent = (await storedVault())!
      await openOtherTab()
      await act(() => other.unlock('pw'))
      await act(() => other.addEntry({ label: 'Not sent', password: '1' }))
      const stored = await storedVault()
      await act(async () => {
        await expect(api.eraseVault(sent)).rejects.toBeInstanceOf(VaultOutdatedError)
      })
      expect(await storedVault()).toBe(stored)
      await act(() => api.eraseVault(stored!))
      expect(await storedVault()).toBeNull()
    })

    it('does not create a vault over the one the other tab created', async () => {
      renderVault()
      await status('uninitialized')
      await openOtherTab()
      await act(() => api.createVault('pw'))
      await act(() => api.addEntry({ label: 'Kept', password: '1' }))
      await act(async () => {
        await expect(other.createVault('second')).rejects.toThrow(/already created/)
      })
      expect(other.state.status).toBe('locked')
      await act(() => other.unlock('pw'))
      expect(labels(other)).toEqual(['Kept'])
    })

    it('does not save over a vault whose password the other tab changed', async () => {
      renderVault()
      await status('uninitialized')
      await act(() => api.createVault('pw'))
      await openOtherTab()
      await act(() => other.unlock('pw'))
      await act(() => other.changeMasterPassword('pw', 'new-pw'))
      const stored = await storedVault()
      await act(async () => {
        await expect(api.addEntry({ label: 'Late', password: '1' })).rejects.toThrow(/another tab/)
      })
      expect(await storedVault()).toBe(stored)
      act(() => api.lock())
      await act(() => api.unlock('new-pw'))
      await act(() => api.addEntry({ label: 'Late', password: '1' }))
      expect(labels(api)).toEqual(['Late'])
    })
  })

  it('keeps both of two changes made before the first is stored', async () => {
    renderVault()
    await status('uninitialized')
    await act(() => api.createVault('pw'))
    await act(async () => {
      const { addEntry } = api
      await Promise.all([addEntry({ label: 'One', password: '1' }), addEntry({ label: 'Two', password: '2' })])
    })
    expect(api.state.status === 'unlocked' && api.state.entries.map((e) => e.label)).toEqual(['One', 'Two'])
  })

  it('a lock during a save neither crashes nor loses the entry', async () => {
    renderVault()
    await status('uninitialized')
    await act(() => api.createVault('pw'))
    await act(async () => {
      const saving = api.addEntry({ label: 'Just in time', password: '1' })
      api.lock()
      await saving
    })
    await status('locked')
    await act(() => api.unlock('pw'))
    expect(api.state.status === 'unlocked' && api.state.entries[0]!.label).toBe('Just in time')
  })
})
