// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { onUpdateReady } from './lib/appUpdate'
import { createShareFragment } from './lib/share'

beforeEach(() => localStorage.clear())

// First: it needs a page that nobody has touched yet.
describe('a new version', () => {
  it('reloads an untouched page, and waits for the user of one in use', async () => {
    const reload = vi.fn()
    render(<App />)
    onUpdateReady(reload)
    expect(reload).toHaveBeenCalledTimes(1)

    await userEvent.setup().click(screen.getByRole('tab', { name: 'Vault' }))
    onUpdateReady(reload)
    expect(reload).toHaveBeenCalledTimes(1)
    expect(await screen.findByText(/new version of genpass is ready/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy()
  })
})

async function createVaultWithEntry(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('tab', { name: 'Vault' }))
  await user.type(await screen.findByLabelText(/^master password$/i), 'pw')
  await user.type(screen.getByLabelText(/confirm master password/i), 'pw')
  await user.click(screen.getByRole('checkbox'))
  await user.click(screen.getByRole('button', { name: /create vault/i }))
  await user.click(await screen.findByRole('button', { name: /^add$/i }))
  await user.type(screen.getByLabelText(/^name$/i), 'GitHub')
  await user.type(screen.getByLabelText(/^password$/i), 'from-the-vault')
  await user.click(screen.getByRole('button', { name: /^save$/i }))
}

describe('a second share link in the same page', () => {
  afterEach(() => history.replaceState(null, '', '/'))

  it('shows its own secret, not the one already revealed', async () => {
    const user = userEvent.setup()
    window.location.hash = await createShareFragment({ secret: 'first secret' }, null)
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /reveal secret/i }))
    expect(await screen.findByText('first secret')).toBeTruthy()

    // The event for the link the page was opened with, arriving late.
    act(() => void window.dispatchEvent(new HashChangeEvent('hashchange')))
    expect(screen.getByText('first secret')).toBeTruthy()

    window.location.hash = await createShareFragment({ secret: 'second secret' }, null)
    await waitFor(() => expect(screen.queryByText('first secret')).toBeNull())
    await user.click(screen.getByRole('button', { name: /reveal secret/i }))
    expect(await screen.findByText('second secret')).toBeTruthy()

    window.location.hash = '#s=damaged'
    await waitFor(() => expect(screen.queryByText('second secret')).toBeNull())
  })
})

describe('locking the vault', () => {
  it('takes an entry being shared off the screen, and its link', async () => {
    const user = userEvent.setup()
    render(<App />)
    await createVaultWithEntry(user)
    await user.click(await screen.findByRole('button', { name: /share github/i }))
    expect(screen.getByDisplayValue('from-the-vault')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /create encrypted link/i }))
    expect(await screen.findByRole('textbox', { name: /share link/i })).toBeTruthy()

    await user.click(screen.getByRole('button', { name: /lock vault/i }))
    await waitFor(() => expect(screen.queryByDisplayValue('from-the-vault')).toBeNull())
    expect(screen.queryByRole('textbox', { name: /share link/i })).toBeNull()
  })

  it('leaves alone what was typed in the Share tab', async () => {
    const user = userEvent.setup()
    render(<App />)
    await createVaultWithEntry(user)
    await screen.findByText('GitHub')
    await user.click(screen.getByRole('tab', { name: /share/i }))
    await user.type(screen.getByLabelText(/^text$/i), 'my own note')
    await user.click(screen.getByRole('button', { name: /lock vault/i }))
    await waitFor(() => expect(screen.queryByRole('button', { name: /lock vault/i })).toBeNull())
    expect(screen.getByDisplayValue('my own note')).toBeTruthy()
  })
})
