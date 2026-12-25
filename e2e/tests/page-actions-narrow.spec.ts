import type { Locator } from '@playwright/test'
import { expect, test } from '../test'

// PROD-3502: the header actions stay inside the viewport and readable at narrow widths and larger root text.
// Real admin session and real pages; only the targets named here are measured (docs/page-actions-narrow-widths.md).
const pages = [
  {
    path: '/dashboard/content/disciplines',
    heading: 'Disciplines',
    targets: (header: Locator) => ({ 'Create Discipline': header.getByRole('button', { name: 'Create Discipline' }) }),
  },
  {
    path: '/dashboard/content/processing',
    heading: 'Video Processing Monitor',
    targets: (header: Locator) => ({
      'Auto-refresh toggle': header.locator('label', { hasText: 'Auto-refresh:' }),
      'Auto-refresh interval': header.getByLabel('Auto-refresh interval'),
    }),
  },
  {
    path: '/users',
    heading: 'User Management',
    targets: (header: Locator) => ({ 'Invite User': header.getByRole('button', { name: 'Invite User' }) }),
  },
]

const sizes = [
  { width: 320, root: 16 },
  { width: 320, root: 20 },
  { width: 375, root: 16 },
  { width: 375, root: 20 },
  { width: 1280, root: 16 },
]

// WCAG 2.2 SC 2.5.8: a target is at least 24 x 24 CSS px. Under 12 px text is not readable.
const MIN_TARGET = 24
const MIN_FONT = 12

async function readable(target: Locator) {
  return target.evaluate((el) => {
    return {
      fontSize: parseFloat(getComputedStyle(el).fontSize),
      clipped: el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1,
    }
  })
}

for (const { path, heading, targets } of pages) {
  test.describe(`${path} header actions`, () => {
    for (const { width, root } of sizes) {
      test(`stay reachable and readable at ${width}px, ${root}px root text`, async ({ page }) => {
        await page.setViewportSize({ width, height: 812 })
        await page.goto(path)
        await page.evaluate((size) => { document.documentElement.style.fontSize = `${size}px` }, root)
        const title = page.getByRole('heading', { level: 1, name: heading, exact: true })
        await expect(title).toBeVisible({ timeout: 20_000 })
        await page.evaluate(() => document.fonts.ready.then(() => undefined))

        // The empty state also offers Create Discipline. Measure only the header row.
        const titleBox = (await title.boundingBox())!
        for (const [name, target] of Object.entries(targets(title.locator('../..')))) {
          await expect(target, name).toBeVisible({ timeout: 20_000 })
          await expect(target, name).toBeInViewport({ ratio: 1 })
          if (name === 'Invite User') await expect(target).toBeDisabled()
          const box = (await target.boundingBox())!
          expect(box.x, `${name} left edge`).toBeGreaterThanOrEqual(0)
          expect(box.x + box.width, `${name} right edge within ${width}px`).toBeLessThanOrEqual(width)
          expect(box.width, `${name} width`).toBeGreaterThanOrEqual(MIN_TARGET)
          expect(box.height, `${name} height`).toBeGreaterThanOrEqual(MIN_TARGET)
          const text = await readable(target)
          expect(text.fontSize, `${name} text size`).toBeGreaterThanOrEqual(MIN_FONT)
          expect(text.clipped, `${name} text clipped`).toBe(false)
          // Wide enough for both: the action stays beside the title at the right edge instead of wrapping under it.
          if (width >= 1280) {
            expect(box.x, `${name} beside the title`).toBeGreaterThanOrEqual(titleBox.x + titleBox.width)
            expect(box.y).toBeLessThan(titleBox.y + titleBox.height)
          }
        }

        const scrolls = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
        expect(scrolls, 'document scrolls sideways').toBe(false)
      })
    }
  })
}
