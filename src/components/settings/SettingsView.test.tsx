// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SETTINGS_STORAGE_KEY } from '../../lib/settings'
import { sync } from '../../lib/sync-switch'
import { sealVault } from '../../lib/vaultCrypto'
import { serializeVault } from '../../lib/vaultFormat'
import { VAULT_STORAGE_KEY, saveVaultFile, settleVaultCopies } from '../../lib/vaultStorage'
import { SettingsProvider } from '../../state/SettingsProvider'
import { ToastProvider } from '../../state/useToasts'
import { VaultProvider, useVault } from '../../state/VaultProvider'
import { recordDownloads, storeRawVault, storedVault } from '../../test/helpers'
import { GeneratorView } from '../generator/GeneratorView'
import { SettingsView } from './SettingsView'

beforeEach(() => localStorage.clear())

function renderSettings() {
  return render(
    <SettingsProvider>
      <VaultProvider>
        <ToastProvider>
          <SettingsView />
        </ToastProvider>
      </VaultProvider>
    </SettingsProvider>,
  )
}

describe('SettingsView', () => {
  it('says so when a change could not be stored (shared quota full)', async () => {
    const user = userEvent.setup()
    renderSettings()
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError')
    })
    try {
      await user.click(screen.getByRole('radio', { name: /dark/i }))
      expect(await screen.findByText(/will be lost on reload/i)).toBeTruthy()
    } finally {
      setItem.mockRestore()
    }
    await user.click(screen.getByRole('radio', { name: /light/i }))
    expect(screen.queryByText(/will be lost on reload/i)).toBeNull()
  })

  it('persists the theme choice', async () => {
    const user = userEvent.setup()
    renderSettings()
    await user.click(screen.getByRole('radio', { name: /dark/i }))
    expect(JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY)!)).toMatchObject({ theme: 'dark' })
  })

  it('persists security settings', async () => {
    const user = userEvent.setup()
    renderSettings()
    await user.selectOptions(screen.getByLabelText(/auto-lock/i), '15')
    await user.selectOptions(screen.getByLabelText(/clear clipboard/i), '0')
    expect(JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY)!)).toMatchObject({
      autoLockMinutes: 15,
      clipboardClearSeconds: 0,
    })
  })

  it('persists default mode and batch size', async () => {
    const user = userEvent.setup()
    renderSettings()
    await user.click(screen.getByRole('radio', { name: /passphrase/i }))
    await user.click(screen.getByRole('radio', { name: /×10/i }))
    expect(JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY)!)).toMatchObject({
      generator: { mode: 'passphrase', batchSize: 10 },
    })
  })

  it('generator defaults persist and seed the next GeneratorView mount', async () => {
    const user = userEvent.setup()
    const { unmount } = renderSettings()
    fireEvent.change(screen.getByRole('slider', { name: /length/i }), { target: { value: '33' } })
    await user.click(screen.getByRole('switch', { name: /symbols/i })) // off
    await user.type(screen.getByLabelText(/exclude characters/i), 'zz9')
    unmount()

    render(
      <SettingsProvider>
        <ToastProvider>
          <GeneratorView />
        </ToastProvider>
      </SettingsProvider>,
    )
    const pw = screen.getByTestId('password').textContent!
    expect(pw).toHaveLength(33)
    expect(pw).not.toMatch(/[z9]/)
  })

  it('pin defaults persist and seed the next GeneratorView mount', async () => {
    const user = userEvent.setup()
    const { unmount } = renderSettings()
    await user.click(screen.getByRole('radio', { name: 'PIN' }))
    fireEvent.change(screen.getByRole('slider', { name: /digits/i }), { target: { value: '6' } })
    expect(JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY)!)).toMatchObject({
      generator: { mode: 'pin' },
      pin: { length: 6 },
    })
    unmount()

    render(
      <SettingsProvider>
        <ToastProvider>
          <GeneratorView />
        </ToastProvider>
      </SettingsProvider>,
    )
    expect(screen.getByTestId('password').textContent).toMatch(/^\d{6}$/)
  })

  it('erase vault is disabled when no vault exists', async () => {
    renderSettings()
    const trigger = (await screen.findByRole('button', { name: 'Erase vault…' })) as HTMLButtonElement
    await waitFor(() => expect(trigger.disabled).toBe(true))
  })

  it('erases the stored vault only after the confirmation word is typed, offering a backup first', async () => {
    const user = userEvent.setup()
    const file = await sealVault({ entries: [] }, 'a-master-pw')
    await saveVaultFile(file)
    const stored = await storedVault()
    renderSettings()

    const trigger = (await screen.findByRole('button', { name: 'Erase vault…' })) as HTMLButtonElement
    await waitFor(() => expect(trigger.disabled).toBe(false))
    await user.click(trigger)

    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.queryByRole('checkbox')).toBeNull()

    const downloads = recordDownloads()
    try {
      await user.click(dialog.getByRole('button', { name: /download a backup first/i }))
      await screen.findByText(/stored vault downloaded/i)
      expect((await downloads.files()).map((f) => f.text)).toEqual([stored])
    } finally {
      downloads.restore()
    }

    const confirm = dialog.getByRole('button', { name: /erase vault forever/i }) as HTMLButtonElement
    expect(confirm.disabled).toBe(true)
    const input = dialog.getByLabelText(/type "erase" to confirm/i)
    await user.type(input, 'eras')
    expect(confirm.disabled).toBe(true)
    // Enter in the field must not erase before the word is complete.
    await user.type(input, '{Enter}')
    expect(await storedVault()).toBe(stored)
    await user.type(input, 'e')
    expect(confirm.disabled).toBe(false)
    await user.click(confirm)

    expect(await screen.findByText(/vault erased/i)).toBeTruthy()
    expect(await storedVault()).toBeNull()
  })

  it('says that the other stored copy is erased too', async () => {
    const user = userEvent.setup()
    await saveVaultFile(await sealVault({ entries: [] }, 'pw-a'))
    localStorage.setItem(VAULT_STORAGE_KEY, serializeVault(await sealVault({ entries: [] }, 'pw-b')))
    await settleVaultCopies('indexedDb')
    renderSettings()

    const trigger = (await screen.findByRole('button', { name: 'Erase vault…' })) as HTMLButtonElement
    await waitFor(() => expect(trigger.disabled).toBe(false))
    await user.click(trigger)
    expect(within(screen.getByRole('dialog')).getByText(/other copy of the vault kept on this device/i)).toBeTruthy()
  })

  it('keeps a vault from another version, says it is not damaged, and still needs the typed word', async () => {
    const user = userEvent.setup()
    const older = '{ "version": 1, "kdf": "PBKDF2-SHA256", "iterations": 1, "salt": "AA==", "iv": "AA==", "ciphertext": "AA==" }'
    await storeRawVault(older)
    renderSettings()

    const trigger = (await screen.findByRole('button', { name: 'Erase vault…' })) as HTMLButtonElement
    await waitFor(() => expect(trigger.disabled).toBe(false))
    await user.click(trigger)
    const dialog = within(screen.getByRole('dialog'))
    expect(dialog.getByText(/made by another version of genpass and is not damaged/i)).toBeTruthy()
    expect(dialog.getByRole('button', { name: /download a backup first/i })).toBeTruthy()
    expect((dialog.getByRole('button', { name: /erase vault forever/i }) as HTMLButtonElement).disabled).toBe(true)
    await user.click(dialog.getByRole('button', { name: /cancel/i }))
    expect(await storedVault()).toBe(older)
  })

  it('asks again before it erases what another tab saved while the dialog was open', async () => {
    const user = userEvent.setup()
    await saveVaultFile(await sealVault({ entries: [] }, 'a-master-pw'))
    renderSettings()
    const trigger = (await screen.findByRole('button', { name: 'Erase vault…' })) as HTMLButtonElement
    await waitFor(() => expect(trigger.disabled).toBe(false))
    await user.click(trigger)
    await user.type(screen.getByLabelText(/type "erase" to confirm/i), 'erase')
    await saveVaultFile(await sealVault({ entries: [] }, 'a-master-pw'))
    const saved = await storedVault()
    await user.click(screen.getByRole('button', { name: /erase vault forever/i }))
    expect(await screen.findByText(/nothing was erased/i)).toBeTruthy()
    expect(await storedVault()).toBe(saved)

    await user.type(screen.getByLabelText(/type "erase" to confirm/i), 'erase')
    await user.click(screen.getByRole('button', { name: /erase vault forever/i }))
    expect(await screen.findByText('Vault erased')).toBeTruthy()
    expect(await storedVault()).toBeNull()
  })

  it('erases a vault kept on a storage only once its last changes are there, and as they were sent', async () => {
    const user = userEvent.setup()
    let sent!: (vault: string | undefined) => void
    const sendLatest = vi.fn(() => new Promise<string | undefined>((resolve) => (sent = resolve)))
    const keep = { subscribe: () => () => {}, sync: async () => ({ status: 'done' }), state: { skipped: [] } }
    const module = { getKeep: async () => keep, mountPanel: () => () => {}, countLeftOut: () => 0, sendLatest }
    vi.spyOn(sync, 'isSetUp').mockReturnValue(true)
    vi.spyOn(sync, 'load').mockResolvedValue(module as never)
    vi.spyOn(sync, 'forget').mockResolvedValue()
    try {
      let vault!: ReturnType<typeof useVault>
      const Probe = () => ((vault = useVault()), null)
      render(
        <SettingsProvider>
          <VaultProvider>
            <ToastProvider>
              <SettingsView />
              <Probe />
            </ToastProvider>
          </VaultProvider>
        </SettingsProvider>,
      )
      await waitFor(() => expect(vault.state.status).toBe('uninitialized'))
      await act(() => vault.createVault('a-master-pw'))
      await user.click(screen.getByRole('button', { name: 'Erase vault…' }))
      const confirm = () => screen.getByRole('button', { name: /erase vault forever/i }) as HTMLButtonElement
      await user.type(screen.getByLabelText(/type "erase" to confirm/i), 'erase')
      expect(confirm().disabled).toBe(true)
      await user.type(screen.getByLabelText(/type "erase" to confirm/i), '{Enter}')
      expect(await storedVault()).not.toBeNull()

      // Another tab saved since: asked again
      const older = (await storedVault())!
      await act(() => vault.addEntry({ label: 'Late', password: 'p' }))
      await act(async () => sent(older))
      expect(screen.getByText(/it has your latest changes/i)).toBeTruthy()
      await user.click(confirm())
      expect(await screen.findByText(/nothing was erased/i)).toBeTruthy()
      expect(sendLatest).toHaveBeenCalledTimes(2)
      expect(await storedVault()).not.toBeNull()

      await act(async () => sent((await storedVault())!))
      await user.type(screen.getByLabelText(/type "erase" to confirm/i), 'erase')
      await user.click(confirm())
      expect(await screen.findByText('Vault erased')).toBeTruthy()
      expect(await storedVault()).toBeNull()
    } finally {
      vi.restoreAllMocks()
    }
  })
})
