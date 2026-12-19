import { test, expect } from '@playwright/test'
import { expectVisualScreenshot } from '../visual/helpers/screenshot'

test('real admin Users directory and empty search', async ({ page }, info) => {
  const password = process.env.LOCAL_PASSWORD
  if (!password) throw new Error('Missing disposable login')
  await page.goto('/login?redirectTo=%2Fusers')
  await page.getByLabel(/email address/i).fill('admin@example.invalid')
  await page.getByLabel(/^password$/i).fill(password)
  await page.getByRole('button', { name: /^sign in$/i }).click()
  await expect(page).toHaveURL(/\/users\/?$/)
  // Reload through the Worker with the session issued by the login form.
  await expect(page.getByRole('heading', { name: 'Sample Member' })).toBeVisible()
  const profiles = page.waitForResponse(response => {
    const url = new URL(response.url())
    return url.pathname === '/rest/v1/profiles' && url.searchParams.get('select')?.includes('manual_tier') === true
  })
  await page.reload()
  const response = await profiles
  expect(response.ok()).toBeTruthy()
  expect(await response.json()).toHaveLength(2)
  const member = page.getByText('Sample Member', { exact: true }).first()
  await expect(member).toBeVisible()
  const capture = async (state: string) => {
    await expectVisualScreenshot(page, state)
    if (process.env.SIDE === 'candidate') {
      await page.screenshot({
        path: `/proof/candidate/${info.project.name}-${state}.png`,
        animations: 'disabled', caret: 'hide', fullPage: true,
      })
    }
  }
  await capture('populated')
  await page.getByPlaceholder('Search users...', { exact: true }).fill('unmatched')
  await expect(page.getByRole('heading', { name: 'No users found' })).toBeVisible()
  await expect(member).toHaveCount(0)
  await capture('empty-search')
})
