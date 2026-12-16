import { expect, test } from '../test'

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 375, height: 812 } })

test('account actions remain legible at double text size', async ({ page }) => {
  await page.goto('/login')
  await expect(page.getByRole('link', { name: /^sign up$/i })).toHaveCSS('text-decoration-line', 'underline')
  await expect(page.getByLabel(/^email address$/i)).not.toHaveAttribute('placeholder', /.+/)
  await expect(page.getByLabel(/^password$/i)).not.toHaveAttribute('placeholder', /.+/)

  await page.goto('/forgot-password')
  await page.evaluate(() => { document.documentElement.style.fontSize = '32px' })
  const reset = page.getByRole('button', { name: 'Send Reset Email' })
  await expect(reset).toBeVisible()
  await page.evaluate(() => document.fonts.ready.then(() => undefined))
  const label = reset.getByText('Send Reset Email', { exact: true })
  await expect(label).toBeVisible()
  const fits = await label.evaluate(el =>
    el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight
  )
  expect(fits, 'The full reset action must fit without an ellipsis').toBe(true)
})
