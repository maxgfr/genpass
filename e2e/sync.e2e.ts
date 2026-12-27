/**
 * The vault on the user's own storage (localkeep, on a GitHub repository in memory). What must hold: no password is ever
 * lost, nothing is asked of the network while sync is off, and nothing readable leaves the device.
 */
import { readFileSync } from 'node:fs'
import { expect, test, type Browser, type Page } from '@playwright/test'
import {
  connectGithub,
  copySetupCode,
  dumpStorage,
  enterSetupCode,
  eraseBrowserData,
  expectConnected,
  fakeGithub,
  panel,
  requestsOutside,
  serveGithub,
  syncNow,
  type FakeGithub,
} from './fake-github.js'

const LAPTOP = 'a test phrase'
/** Of the other devices: each has its own. */
const PHONE = 'another phrase'
const FILE = 'localkeep/genpass.lk'
/** Written by the code of the version before localkeep: Library, Bank and Router, under `a test phrase`. */
const BEFORE = readFileSync('e2e/fixtures/vault-before-sync.json', 'utf8')

test.setTimeout(60_000)

const tab = (page: Page, name: string) => page.getByRole('tab', { name }).click()

async function createVault(page: Page, password = LAPTOP) {
  await page.goto('./')
  await tab(page, 'Vault')
  await page.getByLabel('Master password', { exact: true }).fill(password)
  await page.getByLabel('Confirm master password', { exact: true }).fill(password)
  await page.getByRole('checkbox').check()
  await page.getByRole('button', { name: 'Create vault' }).click()
  await expect(page.getByText('Your vault is empty')).toBeVisible()
}

async function unlock(page: Page, password = LAPTOP) {
  await tab(page, 'Vault')
  await page.getByLabel('Master password', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Unlock' }).click()
  await expect(page.locator('.vault__count')).toBeVisible()
}

async function add(page: Page, name: string, password = `secret of ${name}`) {
  await tab(page, 'Vault')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Add a password' })
  await dialog.getByLabel('Name', { exact: true }).fill(name)
  await dialog.getByLabel('Password', { exact: true }).fill(password)
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
}

async function remove(page: Page, name: string) {
  await tab(page, 'Vault')
  await page.getByRole('button', { name: `Delete ${name}` }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.locator('.entry__label', { hasText: name })).toHaveCount(0)
}

async function expectEntries(page: Page, names: string[]) {
  await tab(page, 'Vault')
  await expect(page.locator('.entry__label')).toHaveText(names)
}

async function openPanel(page: Page) {
  await tab(page, 'Settings')
  const open = page.getByRole('button', { name: 'Set up your storage' })
  await expect(open.or(panel(page))).toBeVisible()
  if (await open.isVisible()) await open.click()
  await expect(panel(page)).toBeVisible()
}

async function sync(page: Page) {
  await openPanel(page)
  await syncNow(page)
  await expect(panel(page).getByRole('alert')).toBeEmpty()
}

/** A vault with these entries, on the storage. */
async function connect(page: Page, ...names: string[]) {
  await createVault(page)
  for (const name of names) await add(page, name)
  await openPanel(page)
  await connectGithub(page)
  await expectConnected(page)
}

/** Another device, which gets the vault of `page` under a master password of its own. */
async function secondDevice(browser: Browser, page: Page) {
  await openPanel(page)
  const code = await copySetupCode(page)
  const context = await browser.newContext({ baseURL: test.info().project.use.baseURL, serviceWorkers: 'block' })
  await serveGithub(context, github)
  const phone = await context.newPage()
  await createVault(phone, PHONE)
  await openPanel(phone)
  await enterSetupCode(phone, code)
  await expectConnected(phone)
  return phone
}

async function changePassword(page: Page, from: string, to: string) {
  await tab(page, 'Vault')
  await page.getByRole('button', { name: 'Change password' }).click()
  const dialog = page.getByRole('dialog', { name: 'Change master password' })
  await dialog.getByLabel('Current master password').fill(from)
  await dialog.getByLabel('New master password', { exact: true }).fill(to)
  await dialog.getByLabel('Confirm new master password').fill(to)
  await dialog.getByRole('button', { name: 'Confirm new password' }).click()
  await expect(dialog).toBeHidden()
}

async function exportVault(page: Page): Promise<Buffer> {
  await tab(page, 'Vault')
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export' }).click()
  return readFileSync(await (await download).path())
}

async function importVault(page: Page, buffer: Buffer, password: string) {
  await tab(page, 'Vault')
  await page.getByLabel('Import vault file').setInputFiles({ name: 'v.json', mimeType: 'application/json', buffer })
  const dialog = page.getByRole('dialog', { name: 'Import vault' })
  await expect(dialog).toContainText('The copy on your own storage is replaced too')
  await dialog.getByLabel('Master password of the imported file').fill(password)
  await dialog.getByRole('button', { name: 'Replace vault' }).click()
  await expect(dialog).toBeHidden()
}

/** Writes (or deletes, without a value) one record of the vault's database, from a page that is not the app. */
const setRecord = (page: Page, key: string, value?: string) =>
  page.evaluate(
    ([key, value]) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('genpass-vault', 1)
        request.onupgradeneeded = () => request.result.createObjectStore('kv')
        request.onerror = () => reject(request.error)
        request.onsuccess = () => {
          const tx = request.result.transaction('kv', 'readwrite')
          if (value === undefined) tx.objectStore('kv').delete(key!)
          else tx.objectStore('kv').put(value, key)
          tx.oncomplete = () => resolve(request.result.close())
          tx.onabort = () => reject(tx.error)
        }
      }),
    [key, value] as const,
  )

const databases = (page: Page) =>
  page.evaluate(async () => (await indexedDB.databases()).map(({ name }) => name).sort())

let github: FakeGithub
test.beforeEach(async ({ context }) => {
  github = fakeGithub()
  await serveGithub(context, github)
})

test('off, nothing is asked of the network nor loaded, until its panel is opened', async ({ page, context, baseURL }) => {
  const outside = requestsOutside(context, baseURL!)
  const loaded: string[] = []
  context.on('request', (request) => loaded.push(request.url()))
  await createVault(page)
  await add(page, 'Bank')
  await page.reload()
  await unlock(page)
  await tab(page, 'Settings')
  await expect(page.getByRole('button', { name: 'Set up your storage' })).toBeVisible()
  expect(loaded.filter((url) => /localkeep|\/(sync|engine|courier|remote)-/.test(url))).toEqual([])
  expect(await databases(page)).toEqual(['genpass-vault'])

  await openPanel(page)
  await expect(panel(page).getByText(/^Off\./)).toBeVisible()
  await add(page, 'Library')
  await page.waitForTimeout(500)
  expect(page.frames()).toHaveLength(1)
  expect(outside).toEqual([])
})

test('off, the service worker asks nothing outside, and knows the page of the sync from the app', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({ baseURL, serviceWorkers: 'allow' })
  const outside = requestsOutside(context, baseURL!)
  const page = await context.newPage()
  await createVault(page)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await page.reload()
  await unlock(page)
  expect(outside).toEqual([])
  expect(await databases(page)).toEqual(expect.not.arrayContaining(['localkeep:genpass']))
  await context.setOffline(true)
  await page.goto('/localkeep.html')
  expect(await page.content()).toContain('localkeep-courier.js')
  await context.close()
})

test('a vault of the version before opens, and an update changes nothing in it', async ({ page }) => {
  await page.goto('/robots.txt')
  await setRecord(page, 'vault', BEFORE)
  const stored = await dumpStorage(page)
  for (let i = 0; i < 2; i++) {
    await page.goto('./')
    await unlock(page)
    await expectEntries(page, ['Library', 'Bank', 'Router'])
  }
  await page.locator('.entry', { hasText: 'Bank' }).getByRole('button', { name: 'Show password' }).click()
  await expect(page.locator('.entry__password')).toHaveText('no "real" one é')
  expect(await dumpStorage(page)).toBe(stored)
})

test('erased with the browser’s data, the passwords come back with the setup code, under any master password', async ({
  page,
}) => {
  await page.goto('/robots.txt')
  await setRecord(page, 'vault', BEFORE)
  await page.goto('./')
  await unlock(page)
  await openPanel(page)
  await connectGithub(page)
  await expectConnected(page)
  const code = await copySetupCode(page)

  await page.goto('/robots.txt')
  await eraseBrowserData(page)
  await createVault(page, PHONE)
  await openPanel(page)
  await enterSetupCode(page, code)
  await expectConnected(page)
  await expectEntries(page, ['Library', 'Bank', 'Router'])
  await page.locator('.entry', { hasText: 'Library' }).getByRole('button', { name: 'Show password' }).click()
  await expect(page.locator('.entry__password')).toHaveText('books-1234')

  // It goes on by itself, without Settings: a new entry is sent once the vault is open again
  const { sha } = github.files.get(FILE)!
  await page.clock.install()
  await page.reload()
  await unlock(page, PHONE)
  await add(page, 'Pharmacy')
  await expect
    .poll(async () => {
      await page.clock.runFor(15_000)
      return github.files.get(FILE)!.sha
    }, { timeout: 30_000 })
    .not.toBe(sha)
})

test('what two devices add and delete is joined, and a form being filled in stays', async ({ page, browser }) => {
  await connect(page, 'Bank', 'Library')
  const phone = await secondDevice(browser, page)
  await expectEntries(phone, ['Bank', 'Library'])

  await add(phone, 'Pharmacy')
  await remove(phone, 'Bank')
  await sync(phone)

  // Another tab of this device takes them in while a form is open here
  const other = await page.context().newPage()
  await other.goto('./')
  await unlock(other)
  await tab(page, 'Vault')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Add a password' })
  await dialog.getByLabel('Name', { exact: true }).fill('Router')
  await dialog.getByLabel('Password', { exact: true }).fill('typed by hand')
  await sync(other)
  await expect(page.locator('.vault__count')).toHaveText('2 saved passwords')
  await expect(page.locator('.entry__label')).toHaveText(['Library', 'Pharmacy'])
  await expect(dialog.getByLabel('Password', { exact: true })).toHaveValue('typed by hand')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expectEntries(page, ['Library', 'Pharmacy', 'Router'])
  await other.close()

  await sync(page)
  await sync(phone)
  for (const p of [page, phone]) await expectEntries(p, ['Library', 'Pharmacy', 'Router'])
  await phone.context().close()
})

test('a new master password sends nothing, stays connected, and brings back nothing deleted elsewhere', async ({
  page,
  browser,
}) => {
  await connect(page, 'Bank', 'Library', 'Router')
  const phone = await secondDevice(browser, page)
  await remove(phone, 'Bank')
  await sync(phone)
  const { sha } = github.files.get(FILE)!
  await changePassword(page, LAPTOP, 'a changed phrase')
  await sync(page)
  expect(github.files.get(FILE)!.sha).toBe(sha)
  await expectEntries(page, ['Library', 'Router'])
  await page.reload()
  await unlock(page, 'a changed phrase')
  await openPanel(page)
  await expectConnected(page)
  await add(page, 'Pharmacy')
  await sync(page)
  await sync(phone)
  await expectEntries(phone, ['Library', 'Router', 'Pharmacy'])
  await phone.context().close()
})

test('a vault imported over this one replaces it on every device, and keeps what they added since', async ({
  page,
  browser,
}) => {
  await connect(page, 'Bank', 'Library')
  const older = await exportVault(page)
  const phone = await secondDevice(browser, page)
  await remove(page, 'Bank')
  await add(page, 'Router')
  await sync(page)
  await sync(phone)
  await expectEntries(phone, ['Library', 'Router'])

  await add(phone, 'Pharmacy')
  await sync(phone)
  await importVault(page, older, LAPTOP)
  await sync(page)
  await sync(phone)
  for (const p of [page, phone]) await expectEntries(p, ['Bank', 'Library', 'Pharmacy'])

  // The vault of someone else, under another password: still connected
  const { salt } = JSON.parse(BEFORE) as { salt: string }
  await importVault(page, Buffer.from(BEFORE), LAPTOP)
  await sync(page)
  await page.reload()
  await unlock(page)
  await openPanel(page)
  await expectConnected(page)
  expect(await dumpStorage(page)).toContain(salt)
  await sync(phone)
  await expectEntries(phone, ['Library', 'Bank', 'Router'])
  await phone.context().close()
})

test('nothing can be read in what is sent or kept, and erasing the vault forgets the storage', async ({ page }) => {
  await connect(page, 'Bank')
  const code = await copySetupCode(page)
  await add(page, 'Library')
  await sync(page)
  await remove(page, 'Bank')
  await sync(page)
  expect(await databases(page)).toEqual(['genpass-vault', 'localkeep:genpass'])
  const secrets = /Bank|Library|secret of|me\/data/
  const stored = await dumpStorage(page)
  expect(stored).not.toMatch(secrets)
  expect(stored).not.toContain(code)
  expect(github.files.get(FILE)!.bytes.toString('latin1')).not.toMatch(secrets)

  // What was not sent yet is, before the vault is erased
  await add(page, 'Router')
  const { sha } = github.files.get(FILE)!
  await tab(page, 'Settings')
  await page.getByRole('button', { name: 'Erase vault…' }).click()
  await expect(page.getByRole('dialog')).toContainText('It has your latest changes.')
  expect(github.files.get(FILE)!.sha).not.toBe(sha)
  await page.getByLabel('Type "erase" to confirm').fill('erase')
  await page.getByRole('button', { name: 'Erase vault forever' }).click()
  await expect(page.getByText('Vault erased')).toBeVisible()
  // Its database may stay, empty
  expect(await dumpStorage(page)).not.toMatch(/(genpass-vault|localkeep:genpass)\/\w+: \[[^\]]/)
  expect(await page.evaluate(() => localStorage.getItem('localkeep:genpass'))).toBeNull()

  await createVault(page)
  await openPanel(page)
  await expect(panel(page).getByText(/^Off\./)).toBeVisible()
  await enterSetupCode(page, code)
  await expectConnected(page)
  await expectEntries(page, ['Library', 'Router'])
})

test('forgotten master password: the vault is erased without opening it, its storage too', async ({ page }) => {
  await connect(page, 'Bank')
  await page.reload()
  await tab(page, 'Settings')
  await expect(page.getByText('Unlock the vault first, in the Vault tab.')).toBeVisible()
  await page.getByRole('button', { name: 'Erase vault…' }).click()
  await expect(page.getByRole('dialog')).toContainText('may not be there')
  await page.getByLabel('Type "erase" to confirm').fill('erase')
  await page.getByRole('button', { name: 'Erase vault forever' }).click()
  await expect(page.getByText('Vault erased')).toBeVisible()
  expect(await dumpStorage(page)).not.toMatch(/localkeep:genpass\/\w+: \[[^\]]/)
})

test('the key of what is kept here is lost: the vault stays, and the storage is connected again', async ({ page }) => {
  await connect(page, 'Bank')
  const code = await copySetupCode(page)
  // As the version before leaves it when it changes the master password
  await setRecord(page, 'sync-key', 'UFFCAjEB')
  await page.reload()
  await unlock(page)
  await openPanel(page)
  await expect(panel(page).getByText(/^Off\./)).toBeVisible()
  await expectEntries(page, ['Bank'])
  await openPanel(page)
  await enterSetupCode(page, code)
  await expectConnected(page)
  await expectEntries(page, ['Bank'])
})

test('another copy of the vault is picked: what it lacks is deleted nowhere', async ({ page, browser }) => {
  await createVault(page)
  await add(page, 'Bank')
  await tab(page, 'Vault')
  const older = (await exportVault(page)).toString('utf8')
  await add(page, 'Library')
  await openPanel(page)
  await connectGithub(page)
  await expectConnected(page)
  const code = await copySetupCode(page)
  const phone = await secondDevice(browser, page)

  await page.evaluate((copy) => localStorage.setItem('genpass.vault', copy), older)
  await page.reload()
  await tab(page, 'Vault')
  await expect(page.getByLabel('Two copies of the vault')).toContainText('is then disconnected here')
  await page.getByRole('button', { name: 'Use the second copy' }).click()
  await unlock(page)
  await expectEntries(page, ['Bank'])
  await openPanel(page)
  await expect(panel(page).getByText(/^Off\./)).toBeVisible()
  await enterSetupCode(page, code)
  await expectConnected(page)
  await sync(phone)
  for (const p of [page, phone]) await expectEntries(p, ['Bank', 'Library'])
  await phone.context().close()
})

test('locked, the vault asks nothing of the storage; a tab opened before it was set up syncs', async ({ page }) => {
  await createVault(page)
  const other = await page.context().newPage()
  await other.goto('./')
  await unlock(other)
  await openPanel(other)
  await connectGithub(other)
  await expectConnected(other)
  await other.close()

  const { sha } = github.files.get(FILE)!
  await page.clock.install({ time: Date.now() + 120_000 })
  await add(page, 'Bank')
  await expect
    .poll(async () => {
      await page.clock.runFor(15_000)
      return github.files.get(FILE)!.sha
    }, { timeout: 30_000 })
    .not.toBe(sha)

  await add(page, 'Library')
  await page.getByRole('button', { name: 'Lock', exact: true }).click()
  await expect(page.getByText('Vault locked')).toBeVisible()
  const calls = github.calls.length
  await page.clock.runFor(200_000)
  await page.waitForTimeout(500)
  expect(github.calls.length).toBe(calls)
})
