import { expect, test, type Page } from '@playwright/test'

const SECRET = 'line <b>one</b> & é 🙂'

async function createLink(page: Page, passphrase: string, secret = SECRET): Promise<string> {
  await page.goto('./')
  await page.getByRole('tab', { name: 'Share & QR' }).click()
  await page.getByRole('radio', { name: 'Encrypted link' }).click()
  await page.getByLabel('Secret', { exact: true }).fill(secret)
  if (passphrase) await page.getByLabel(/^Passphrase/).fill(passphrase)
  await page.getByRole('button', { name: 'Create encrypted link' }).click()
  const field = page.getByRole('textbox', { name: 'Share link' })
  await expect(field).toHaveValue(/#s=/)
  return field.inputValue()
}

test('a shared link opens with its passphrase, and leaves the address', async ({ page, context }) => {
  const link = await createLink(page, 'over the phone')

  const other = await context.newPage()
  await other.goto(link)
  const dialog = other.getByRole('dialog', { name: 'A secret was shared with you' })
  const passphrase = dialog.getByLabel('Passphrase', { exact: true })

  await passphrase.fill('not this one')
  await dialog.getByRole('button', { name: 'Reveal secret' }).click()
  await expect(dialog.getByRole('alert')).toHaveText('Wrong passphrase, or the link is damaged.')

  await passphrase.fill('over the phone')
  await dialog.getByRole('button', { name: 'Reveal secret' }).click()
  // As text: the markup in it is shown, not rendered.
  await expect(dialog.locator('.share__secret')).toHaveText(SECRET)

  await dialog.getByRole('button', { name: 'Close', exact: true }).last().click()
  await expect(dialog).toHaveCount(0)
  expect(other.url()).not.toContain('#')
})

test('a shared link without a passphrase opens', async ({ page, context }) => {
  const link = await createLink(page, '')
  const other = await context.newPage()
  await other.goto(link)
  await other.getByRole('button', { name: 'Reveal secret' }).click()
  await expect(other.locator('.share__secret')).toHaveText(SECRET)
})

test('a secret of several lines is shown on several lines', async ({ page, context }) => {
  const lines = 'user: demo\n  indented\n\nlast line'
  const link = await createLink(page, '', lines)
  const other = await context.newPage()
  await other.goto(link)
  await other.getByRole('button', { name: 'Reveal secret' }).click()
  await expect(other.locator('.share__secret')).toBeVisible()
  expect(await other.locator('.share__secret').innerText()).toBe(lines)
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 360, height: 740 }, isMobile: true, hasTouch: true })

  test('the text box and the link are 16px, so that iOS does not zoom', async ({ page }) => {
    await page.goto('./')
    await page.getByRole('tab', { name: 'Share & QR' }).click()
    await expect(page.getByLabel('Text', { exact: true })).toHaveCSS('font-size', '16px')

    await createLink(page, '')
    await expect(page.getByLabel('Secret', { exact: true })).toHaveCSS('font-size', '16px')
    await expect(page.getByRole('textbox', { name: 'Share link' })).toHaveCSS('font-size', '16px')
  })
})
