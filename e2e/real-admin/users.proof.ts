import { writeFileSync } from 'node:fs'
import { test, expect } from '@playwright/test'
import { expectVisualScreenshot } from '../visual/helpers/screenshot'

test('real admin Users directory, empty search, and reset', async ({ page }, info) => {
  const password = process.env.LOCAL_PASSWORD
  if (!password) throw new Error('Missing disposable login')
  const side = process.env.SIDE === 'candidate' ? 'candidate' : 'main'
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
  const shot = (state: string) => page.screenshot({
    path: `/proof/${side}/${info.project.name}-${state}.png`,
    animations: 'disabled', caret: 'hide', fullPage: true,
  })
  await expectVisualScreenshot(page, 'populated')
  const search = page.getByPlaceholder('Search users...', { exact: true })
  await search.fill('unmatched')
  await expect(member).toHaveCount(0)
  // Record the exact copy shown for the unmatched search on this side, before any assertion can fail.
  const messages = {
    side,
    viewport: info.project.name,
    headings: await page.getByRole('heading').allInnerTexts(),
    paragraphs: await page.locator('p').allInnerTexts(),
  }
  writeFileSync(`/proof/${side}/${info.project.name}-messages.json`, JSON.stringify(messages, null, 2))
  await shot('empty-search')
  if (side === 'candidate') {
    await expect(page.getByRole('heading', { name: 'No matching users' })).toBeVisible()
    await expect(page.getByText(/once they register/)).toHaveCount(0)
    await expect(page.getByText('filtered from 2 total')).toBeVisible()
    await page.getByRole('button', { name: 'Clear search and filters' }).click()
    await expect(search).toHaveValue('')
    await expect(member).toBeVisible()
    await expect(page.getByText(/Showing 2 of 2 users/)).toBeVisible()
    await expect(page.getByText(/filtered from/)).toHaveCount(0)
    await shot('reset')
  }
})
