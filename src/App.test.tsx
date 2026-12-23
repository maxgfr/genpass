// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { onUpdateReady } from './lib/appUpdate'

beforeEach(() => localStorage.clear())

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
