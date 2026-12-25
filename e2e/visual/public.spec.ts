import type { Page } from '@playwright/test'
import { expect, test } from '../test'
import { prepareVisualPage } from './helpers/prepare'
import { expectVisualScreenshot } from './helpers/screenshot'
import { viewportLabel } from './helpers/viewport'

/**
 * Public pages - no admin storageState (set on visual-public-* projects).
 * Covered: login, sign-up, subscription-success.
 * Skipped (not in issue #20 list): forgot-password, reset-password, auth/confirm, `/` redirect.
 */

/**
 * Terms, Privacy and Support sit in the shared auth footer (PROD-3564). Assert the accessible
 * links and their exact hrefs so a missing or mistargeted link fails here, not only as a pixel diff.
 */
async function expectLegalFooterLinks(page: Page): Promise<void> {
  const legalNav = page.getByRole('navigation', { name: 'Legal and support' })
  const links = [
    { name: 'Terms', href: '/terms' },
    { name: 'Privacy', href: '/privacy' },
    { name: 'Support', href: 'mailto:support@evolutioncombatives.com' },
  ]
  for (const { name, href } of links) {
    const link = legalNav.getByRole('link', { name, exact: true })
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute('href', href)
  }
}

test.describe('@visual public pages', () => {
  test.beforeEach(async ({ page }) => {
    await prepareVisualPage(page)
  })

  test('login @visual', async ({ page }, testInfo) => {
    const vp = viewportLabel(testInfo.project.name)
    await page.goto('/login')
    await page.getByLabel(/email address/i).waitFor({ state: 'visible', timeout: 30_000 })
    await expectLegalFooterLinks(page)
    await expectVisualScreenshot(page, `login-${vp}`)
  })

  test('sign-up @visual', async ({ page }, testInfo) => {
    const vp = viewportLabel(testInfo.project.name)
    await page.goto('/sign-up')
    await page.getByRole('heading', { name: 'Create Account', exact: true }).waitFor({
      state: 'visible',
      timeout: 30_000,
    })
    await expectLegalFooterLinks(page)
    await expectVisualScreenshot(page, `sign-up-${vp}`)
  })

  test('subscription-success @visual', async ({ page }, testInfo) => {
    const vp = viewportLabel(testInfo.project.name)
    await page.goto('/subscription-success?tier=tier2&session_id=cs_test_visual_001')
    await page.getByRole('heading', { name: 'Subscription Activated!', exact: true }).waitFor({
      state: 'visible',
      timeout: 30_000,
    })
    await expectVisualScreenshot(page, `subscription-success-${vp}`)
  })
})
