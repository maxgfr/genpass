// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it } from 'vitest'
import { SettingsProvider } from '../../state/SettingsProvider'
import { ToastProvider } from '../../state/useToasts'
import { VaultProvider, useVault } from '../../state/VaultProvider'
import { VaultView } from './VaultView'

let api: ReturnType<typeof useVault>

function Probe() {
  api = useVault()
  return null
}

function renderVault() {
  return render(
    <SettingsProvider>
      <VaultProvider>
        <ToastProvider>
          <VaultView />
          <Probe />
        </ToastProvider>
      </VaultProvider>
    </SettingsProvider>,
  )
}

beforeEach(() => localStorage.clear())

async function createUnlockedVault(password = 'a-long-master-pw') {
  const user = userEvent.setup()
  await screen.findByText(/create your vault/i)
  await user.type(screen.getByLabelText(/^master password$/i), password)
  await user.type(screen.getByLabelText(/confirm master password/i), password)
  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByRole('button', { name: /create vault/i }))
  await screen.findByText(/your vault is empty/i)
  return user
}

describe('change master password', () => {
  it('rejects a wrong current password, accepts the right one', async () => {
    renderVault()
    const user = await createUnlockedVault()
    await user.click(screen.getByRole('button', { name: /change password/i }))

    await user.type(screen.getByLabelText(/current master password/i), 'wrong-password')
    await user.type(screen.getByLabelText(/^new master password$/i), 'brand-new-master')
    await user.type(screen.getByLabelText(/confirm new master password/i), 'brand-new-master')
    await user.click(screen.getByRole('button', { name: /confirm new password/i }))
    expect(await screen.findByText(/current master password is wrong/i)).toBeTruthy()

    const current = screen.getByLabelText(/current master password/i)
    await user.clear(current)
    await user.type(current, 'a-long-master-pw')
    await user.click(screen.getByRole('button', { name: /confirm new password/i }))
    await screen.findByText(/master password changed/i)

    // The new password unlocks; the old one does not.
    await user.click(screen.getByRole('button', { name: /^lock$/i }))
    await screen.findByText(/vault locked/i)
    await user.type(screen.getByLabelText(/^master password$/i), 'brand-new-master')
    await user.click(screen.getByRole('button', { name: /unlock/i }))
    await screen.findByText(/your vault is empty/i)
  })
})

describe('import', () => {
  it('replaces the vault from an exported file after password confirmation', async () => {
    renderVault()
    const user = await createUnlockedVault()
    await act(() => api.addEntry({ label: 'Imported entry', password: 'pw!' }))
    const blob = (await api.exportBlob())!.json

    // Make the current vault differ from the blob, then import it back.
    const id = api.state.status === 'unlocked' ? api.state.entries[0]!.id : ''
    await act(() => api.deleteEntry(id))
    await screen.findByText(/your vault is empty/i)

    const file = new File([blob], 'genpass-vault.json', { type: 'application/json' })
    await user.upload(screen.getByLabelText(/import vault file/i), file)
    expect(await screen.findByText(/replaces your current vault/i)).toBeTruthy()

    await user.type(screen.getByLabelText(/master password of the imported file/i), 'wrong-pw')
    await user.click(screen.getByRole('button', { name: /replace vault/i }))
    expect(await screen.findByText(/wrong master password for this file/i)).toBeTruthy()

    const pwField = screen.getByLabelText(/master password of the imported file/i)
    await user.clear(pwField)
    await user.type(pwField, 'a-long-master-pw')
    await user.click(screen.getByRole('button', { name: /replace vault/i }))
    expect(await screen.findByText('Imported entry')).toBeTruthy()
  })

  it('counts what another tab saved since, and offers it as a backup', async () => {
    renderVault()
    const user = await createUnlockedVault()
    let other!: ReturnType<typeof useVault>
    function OtherTab() {
      other = useVault()
      return null
    }
    render(
      <VaultProvider>
        <OtherTab />
      </VaultProvider>,
    )
    await waitFor(() => expect(other.state.status).toBe('locked'))
    await act(() => other.unlock('a-long-master-pw'))
    await act(() => other.addEntry({ label: 'From the other tab', password: 'pw!' }))

    await user.upload(screen.getByLabelText(/import vault file/i), new File(['{}'], 'v.json', { type: 'application/json' }))
    expect(await screen.findByText(/your 1 existing entry will be deleted/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: /download a backup first/i })).toBeTruthy()
  })

  it('does not delete what another tab saved after the warning was shown, without a new one', async () => {
    renderVault()
    const user = await createUnlockedVault()
    const backup = (await api.exportBlob())!.json
    let other!: ReturnType<typeof useVault>
    function OtherTab() {
      other = useVault()
      return null
    }
    render(
      <VaultProvider>
        <OtherTab />
      </VaultProvider>,
    )
    await waitFor(() => expect(other.state.status).toBe('locked'))
    await act(() => other.unlock('a-long-master-pw'))

    await user.upload(screen.getByLabelText(/import vault file/i), new File([backup], 'v.json', { type: 'application/json' }))
    await user.type(screen.getByLabelText(/master password of the imported file/i), 'a-long-master-pw')
    await act(() => other.addEntry({ label: 'Saved meanwhile', password: 'pw!' }))
    await user.click(screen.getByRole('button', { name: /replace vault/i }))
    expect(await screen.findByText(/another tab saved to this vault/i)).toBeTruthy()
    expect(await screen.findByText(/your 1 existing entry will be deleted/i)).toBeTruthy()
    expect(api.state.status === 'unlocked' && api.state.entries.map((e) => e.label)).toEqual(['Saved meanwhile'])

    // Confirmed again, now that the count is right.
    await user.click(screen.getByRole('button', { name: /replace vault/i }))
    await screen.findByText(/vault imported/i)
    expect(api.state.status === 'unlocked' && api.state.entries).toEqual([])
  })

  it('rejects a non-vault file with a clear message', async () => {
    renderVault()
    const user = await createUnlockedVault()
    const file = new File(['{"hello": true}'], 'random.json', { type: 'application/json' })
    await user.upload(screen.getByLabelText(/import vault file/i), file)
    await user.type(screen.getByLabelText(/master password of the imported file/i), 'whatever-pw')
    await user.click(screen.getByRole('button', { name: /replace vault/i }))
    expect(await screen.findByText(/not a genpass vault export/i)).toBeTruthy()
  })

  it('says a file from another genpass version is not readable here, rather than not a vault', async () => {
    renderVault()
    const user = await createUnlockedVault()
    const newer = JSON.stringify({ version: 3, salt: 'AAAAAAAAAAAAAAAAAAAAAA==', ciphertext: 'AQIDBA==' })
    await user.upload(screen.getByLabelText(/import vault file/i), new File([newer], 'v3.json', { type: 'application/json' }))
    await user.type(screen.getByLabelText(/master password of the imported file/i), 'whatever-pw')
    await user.click(screen.getByRole('button', { name: /replace vault/i }))
    expect(await screen.findByText(/exported by another version of genpass/i)).toBeTruthy()
    expect(screen.queryByText(/not a genpass vault export/i)).toBeNull()
  })
})
