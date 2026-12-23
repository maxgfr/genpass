import { expect, test, type Page } from '@playwright/test'

async function openVaultTab(page: Page) {
  await page.goto('./')
  await page.getByRole('tab', { name: 'Vault' }).click()
}

async function createVault(page: Page) {
  await openVaultTab(page)
  await page.getByLabel('Master password', { exact: true }).fill('a test phrase')
  await page.getByLabel('Confirm master password', { exact: true }).fill('a test phrase')
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Create vault' }).click()
  await expect(page.getByText('Your vault is empty')).toBeVisible()
}

async function unlock(page: Page) {
  await page.getByLabel('Master password', { exact: true }).fill('a test phrase')
  await page.getByRole('button', { name: 'Unlock' }).click()
}

async function addEntry(page: Page, name: string) {
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Add a password' })
  await dialog.getByLabel('Name', { exact: true }).fill(name)
  await dialog.getByLabel('Password', { exact: true }).fill('not a real one')
  await dialog.getByRole('button', { name: 'Save' }).click()
  return dialog
}

function storedVault(page: Page): Promise<string> {
  return page.evaluate(
    () =>
      new Promise<string>((ok, fail) => {
        const open = indexedDB.open('genpass-vault', 1)
        open.onerror = () => fail(open.error)
        open.onsuccess = () => {
          const record = open.result.transaction('kv').objectStore('kv').get('vault')
          record.onerror = () => fail(record.error)
          record.onsuccess = () => {
            open.result.close()
            ok(record.result)
          }
        }
      }),
  )
}

test('two different stored copies are both reachable', async ({ page }) => {
  await createVault(page)
  const empty = await storedVault(page)
  await addEntry(page, 'Kept entry')
  await expect(page.getByText('1 saved password')).toBeVisible()
  await page.evaluate((copy) => localStorage.setItem('genpass.vault', copy), empty)

  await openVaultTab(page)
  await page.getByRole('button', { name: 'Use the second copy' }).click()
  await unlock(page)
  await expect(page.getByText('Your vault is empty')).toBeVisible()

  await page.getByRole('button', { name: 'Lock', exact: true }).click()
  await page.getByRole('button', { name: 'Switch to the other copy' }).click()
  await expect.poll(() => storedVault(page)).not.toBe(empty)
  await unlock(page)
  await expect(page.getByText('Kept entry')).toBeVisible()
})

test('a vault erased in one tab does not come back from another', async ({ page, context }) => {
  await createVault(page)
  await addEntry(page, 'Erased entry')
  await expect(page.getByText('1 saved password')).toBeVisible()

  const other = await context.newPage()
  await openVaultTab(other)
  await unlock(other)
  await expect(other.getByText('Erased entry')).toBeVisible()

  await page.getByRole('tab', { name: 'Settings' }).click()
  await page.getByRole('button', { name: 'Erase vault…' }).click()
  await page.getByLabel('Type "erase" to confirm').fill('erase')
  await page.getByRole('button', { name: 'Erase vault forever' }).click()
  await expect(page.getByText('Vault erased')).toBeVisible()

  const dialog = await addEntry(other, 'Late entry')
  await expect(dialog.getByRole('alert')).toContainText('erased in another tab')
  await openVaultTab(page)
  await expect(page.getByText('Create your vault')).toBeVisible()
})
