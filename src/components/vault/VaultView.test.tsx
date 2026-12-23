// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsProvider } from '../../state/SettingsProvider'
import { ToastProvider } from '../../state/useToasts'
import { VaultProvider } from '../../state/VaultProvider'
import { VAULT_STORAGE_KEY } from '../../lib/vaultStorage'
import { sealVault } from '../../lib/vaultCrypto'
import { serializeVault } from '../../lib/vaultFormat'
import { recordDownloads, refusedIndexedDb, storeRawVault, storedVault } from '../../test/helpers'
import { VaultView } from './VaultView'

const writeText = vi.fn<(t: string) => Promise<void>>()

beforeEach(() => {
  localStorage.clear()
  writeText.mockReset().mockResolvedValue(undefined)
})

function setupUser() {
  const user = userEvent.setup()
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  return user
}

function renderVault() {
  return render(
    <SettingsProvider>
      <VaultProvider>
        <ToastProvider>
          <VaultView />
        </ToastProvider>
      </VaultProvider>
    </SettingsProvider>,
  )
}

async function createVault(user: ReturnType<typeof userEvent.setup>, password = 'a-long-master-pw') {
  await screen.findByText(/create your vault/i)
  await user.type(screen.getByLabelText(/^master password$/i), password)
  await user.type(screen.getByLabelText(/confirm master password/i), password)
  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByRole('button', { name: /create vault/i }))
  await screen.findByText(/your vault is empty/i)
}

describe('VaultView', () => {
  it('walks first-run → create → empty state', async () => {
    const user = setupUser()
    renderVault()
    await createVault(user)
    expect(screen.getByText(/no saved passwords/i)).toBeTruthy()
  })

  it('says so when the new vault cannot be stored', async () => {
    const user = setupUser()
    globalThis.indexedDB = undefined as unknown as IDBFactory
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError')
    })
    try {
      renderVault()
      await screen.findByText(/create your vault/i)
      await user.type(screen.getByLabelText(/^master password$/i), 'pw')
      await user.type(screen.getByLabelText(/confirm master password/i), 'pw')
      await user.click(screen.getByRole('checkbox'))
      await user.click(screen.getByRole('button', { name: /create vault/i }))
      expect(await screen.findByText(/could not store the vault/i)).toBeTruthy()
    } finally {
      setItem.mockRestore()
    }
  })

  it('blocks creation on mismatched confirmation', async () => {
    const user = setupUser()
    renderVault()
    await screen.findByText(/create your vault/i)
    await user.type(screen.getByLabelText(/^master password$/i), 'a-long-master-pw')
    await user.type(screen.getByLabelText(/confirm master password/i), 'different-pw-abc')
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /create vault/i }))
    expect(await screen.findByText(/do not match/i)).toBeTruthy()
  })

  it('requires the acknowledgment checkbox', async () => {
    renderVault()
    await screen.findByText(/create your vault/i)
    expect((screen.getByRole('button', { name: /create vault/i }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('suggests a master passphrase, revealed and pre-confirmed', async () => {
    const user = setupUser()
    renderVault()
    await screen.findByText(/create your vault/i)
    await user.click(screen.getByRole('button', { name: /suggest passphrase/i }))
    const pw = screen.getByLabelText(/^master password$/i) as HTMLInputElement
    const confirm = screen.getByLabelText(/confirm master password/i) as HTMLInputElement
    // Default settings: 5 capitalized words, dash-separated.
    expect(pw.value).toMatch(/^[A-Z][a-z]+(-[A-Z][a-z]+){4}$/)
    expect(confirm.value).toBe(pw.value)
    expect(pw.type).toBe('text')
    await user.click(screen.getByRole('checkbox'))
    await user.click(screen.getByRole('button', { name: /create vault/i }))
    await screen.findByText(/your vault is empty/i)
  })

  it('accepts any master password length (no minimum)', async () => {
    const user = setupUser()
    renderVault()
    await createVault(user, 'abc')
  })

  it('adds a password manually from the vault tab', async () => {
    const user = setupUser()
    renderVault()
    await createVault(user)
    await user.click(screen.getByRole('button', { name: /^add$/i }))
    await screen.findByText(/add a password/i)
    await user.type(screen.getByLabelText(/^name$/i), 'GitHub')
    await user.type(screen.getByLabelText(/^password$/i), 'hunter2-manual')
    await user.click(screen.getByRole('button', { name: /^save$/i }))
    expect(await screen.findByText('GitHub')).toBeTruthy()
    expect(screen.getByText(/1 saved password/i)).toBeTruthy()
  })

  it('generates a password into the add dialog, revealed', async () => {
    const user = setupUser()
    renderVault()
    await createVault(user)
    await user.click(screen.getByRole('button', { name: /^add$/i }))
    await user.click(screen.getByRole('button', { name: /generate password/i }))
    const input = screen.getByLabelText(/^password$/i) as HTMLInputElement
    expect(input.value.length).toBeGreaterThanOrEqual(8)
    expect(input.type).toBe('text')
  })

  it('lock → unlock round trip, wrong password shows an error and stays locked', async () => {
    const user = setupUser()
    renderVault()
    await createVault(user)
    await user.click(screen.getByRole('button', { name: /^lock$/i }))
    await screen.findByText(/vault locked/i)

    await user.type(screen.getByLabelText(/^master password$/i), 'wrong-password!')
    await user.click(screen.getByRole('button', { name: /unlock/i }))
    expect(await screen.findByText(/wrong master password/i)).toBeTruthy()

    await user.type(screen.getByLabelText(/^master password$/i), 'a-long-master-pw')
    await user.click(screen.getByRole('button', { name: /unlock/i }))
    await screen.findByText(/your vault is empty/i)
  })
})

const OLDER = '{ "version": 1, "kdf": "PBKDF2-SHA256", "iterations": 1000000, "salt": "AA==", "iv": "AA==", "ciphertext": "AQID" }'
const NEWER = JSON.stringify({ version: 3, salt: 'AAAAAAAAAAAAAAAAAAAAAA==', ciphertext: 'AQIDBA==', kdf: 'future' })

describe('VaultView with two different stored copies', () => {
  const sealed = async (label: string) =>
    serializeVault(
      await sealVault({ entries: [{ id: label, label, password: 'p', createdAt: 1, updatedAt: 1 }] }, 'pw'),
    )

  async function unlock(user: ReturnType<typeof userEvent.setup>) {
    await user.type(await screen.findByLabelText(/^master password$/i), 'pw')
    await user.click(screen.getByRole('button', { name: /unlock/i }))
  }

  it('asks which one to use, keeps the other, and switches', async () => {
    const [first, second] = [await sealed('In the first'), await sealed('In the second')]
    await storeRawVault(first)
    localStorage.setItem(VAULT_STORAGE_KEY, second)
    const user = setupUser()
    renderVault()

    await user.click(await screen.findByRole('button', { name: /use the second copy/i }))
    await unlock(user)
    expect(await screen.findByText('In the second')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: /^lock$/i }))
    const downloads = recordDownloads()
    try {
      await user.click(screen.getByRole('button', { name: /download every copy/i }))
      await screen.findByText(/2 stored copies of the vault downloaded/i)
      expect((await downloads.files()).map((f) => f.text)).toEqual([second, first])
    } finally {
      downloads.restore()
    }

    await user.click(screen.getByRole('button', { name: /switch to the other copy/i }))
    await vi.waitFor(async () => expect(await storedVault()).toBe(first))
    await unlock(user)
    expect(await screen.findByText('In the first')).toBeTruthy()
  })
})

describe('VaultView while the browser refuses the storage', () => {
  it('says so, rather than inviting to create a vault', async () => {
    globalThis.indexedDB = refusedIndexedDb()
    renderVault()
    expect(await screen.findByText(/browser refuses access to the storage/i)).toBeTruthy()
    expect(screen.queryByText(/create your vault/i)).toBeNull()
  })
})

describe('VaultView with a stored vault this build cannot open', () => {
  it.each([
    ['an older', OLDER],
    ['a newer', NEWER],
  ])('keeps %s version untouched, never calls it damaged, and offers it as stored', async (_name, raw) => {
    await storeRawVault(raw)
    const downloads = recordDownloads()
    try {
      const user = setupUser()
      renderVault()
      expect(
        await screen.findByText(/this vault was made by another version of genpass; it is kept untouched/i),
      ).toBeTruthy()
      expect(screen.queryByText(/stored vault data is damaged/i)).toBeNull()
      expect(screen.queryByText(/could not be read/i)).toBeNull()
      expect(screen.queryByText(/create your vault/i)).toBeNull()

      await user.click(screen.getByRole('button', { name: /download the stored vault/i }))
      await screen.findByText(/stored vault downloaded/i)
      const files = await downloads.files()
      expect(files).toHaveLength(1)
      expect(files[0]!.filename).toMatch(/^genpass-vault-\d{4}-\d{2}-\d{2}\.json$/)
      expect(files[0]!.text).toBe(raw)
    } finally {
      downloads.restore()
    }
    expect(await storedVault()).toBe(raw)
  })

  it('offers both copies when localStorage holds a different one', async () => {
    await storeRawVault(NEWER)
    localStorage.setItem(VAULT_STORAGE_KEY, OLDER)
    const downloads = recordDownloads()
    try {
      const user = setupUser()
      renderVault()
      await user.click(await screen.findByRole('button', { name: /download the stored vault/i }))
      await screen.findByText(/2 stored copies of the vault downloaded/i)
      expect((await downloads.files()).map((f) => f.text)).toEqual([NEWER, OLDER])
    } finally {
      downloads.restore()
    }
    expect(localStorage.getItem(VAULT_STORAGE_KEY)).toBe(OLDER)
  })

  it.each([
    ['invalid JSON', '{corrupt'],
    ['a malformed vault at the supported version', JSON.stringify({ version: 2, salt: 'short', ciphertext: 'AA==' })],
    ['a vault with no version', JSON.stringify({ salt: 'AAAAAAAAAAAAAAAAAAAAAA==', ciphertext: 'AA==' })],
  ])('reports %s as damaged, distinctly, and keeps it', async (_name, raw) => {
    await storeRawVault(raw)
    renderVault()
    expect(await screen.findByText(/stored vault data is damaged/i)).toBeTruthy()
    expect(screen.queryByText(/another version of genpass/i)).toBeNull()
    expect(screen.getByRole('button', { name: /download the stored vault/i })).toBeTruthy()
    expect(await storedVault()).toBe(raw)
  })
})
