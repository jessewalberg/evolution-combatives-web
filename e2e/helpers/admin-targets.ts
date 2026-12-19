import { expect, type Locator, type Page } from '@playwright/test'

const viewports = [
  { width: 375, height: 812 },
  { width: 390, height: 844 },
  { width: 768, height: 900 },
  { width: 1440, height: 900 },
]

export async function checkAdminTargets(page: Page, targets: Locator[]) {
  const original = page.viewportSize()
  try {
    for (const viewport of viewports) {
      await page.setViewportSize(viewport)
      for (const target of targets) {
        // Wide admin tables scroll horizontally. Check each control where a user can reach it.
        await target.scrollIntoViewIfNeeded()
        await expect.poll(() => target.evaluate((el, mobile) => {
          const { left, top, width, height } = el.getBoundingClientRect()
          if (!mobile) {
            const input = el.querySelector('input')?.getBoundingClientRect()
            if (input) return width === input.width + 12 && height === input.height + 12
            const size = el.closest('header') ? 40 : el.matches('[aria-label^="Reorder "]') ? 24 : 32
            return width === size && height === size
          }
          if (width < 44 || height < 44) return false

          const group = el.closest('header, table')
          if (!group) return false
          for (const other of group.querySelectorAll('button, [role="button"], label, a[href]')) {
            if (other.contains(el) || el.contains(other)) continue
            const rect = other.getBoundingClientRect()
            if (rect.width && rect.height && rect.left < left + width && rect.right > left &&
                rect.top < top + height && rect.bottom > top) return false
          }

          // Sample inside the rounded corners as well as the center.
          return [4, width / 2, width - 4].every(x =>
            [4, height / 2, height - 4].every(y =>
              el.contains(document.elementFromPoint(left + x, top + y))
            )
          )
        }, viewport.width < 768), { message: `${target} at ${viewport.width}px` }).toBe(true)
      }
    }
  } finally {
    if (original) await page.setViewportSize(original)
  }
}

export async function checkTableSelection(page: Page, row: Locator) {
  const all = page.locator('thead label').filter({ has: page.getByRole('checkbox', { name: /^Select all / }) })
  const item = row.locator('label').filter({ has: page.getByRole('checkbox') })
  await checkAdminTargets(page, [all, item])
  const original = page.viewportSize()
  try {
    await page.setViewportSize(viewports[0])
    // Clicking outside the native input must toggle it, including after the bulk toolbar appears.
    for (const label of [all, item]) {
      const checkbox = label.getByRole('checkbox')
      await expect(checkbox).not.toBeChecked()
      await label.click({ position: { x: 5, y: 5 } })
      await expect(checkbox).toBeChecked()
      await expect(item.getByRole('checkbox')).toBeChecked()
      await label.click({ position: { x: 5, y: 5 } })
      await expect(item.getByRole('checkbox')).not.toBeChecked()
    }
  } finally {
    if (original) await page.setViewportSize(original)
  }
}
