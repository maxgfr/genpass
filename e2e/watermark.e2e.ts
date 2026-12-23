import { expect, test } from '@playwright/test'
import { PDFDocument, rgb } from 'pdf-lib'

test('a PDF is drawn in the preview', async ({ page }) => {
  const doc = await PDFDocument.create()
  for (let i = 0; i < 2; i++)
    doc.addPage([300, 400]).drawRectangle({ x: 0, y: 0, width: 300, height: 400, color: rgb(0, 0, 1) })

  await page.goto('./')
  await page.getByRole('tab', { name: 'Watermark' }).click()
  // Once, in the middle: the corner read below stays free of it.
  await page.getByRole('radio', { name: 'Once, centred' }).click()
  await page.locator('input[type=file]').setInputFiles({
    name: 'blue.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from(await doc.save()),
  })

  // A page that cannot be drawn gets another caption, and a blank outline.
  await expect(page.getByText('Page 1 of 2. The watermark is applied to all 2 pages.')).toBeVisible({
    timeout: 15_000,
  })
  const preview = page.getByRole('img', { name: /page 1 of “blue\.pdf”/ })
  await expect
    .poll(() =>
      preview.evaluate((canvas: HTMLCanvasElement) => [
        ...(canvas.getContext('2d')?.getImageData(10, 10, 1, 1).data ?? []),
      ]),
    )
    .toEqual([0, 0, 255, 255])
})
