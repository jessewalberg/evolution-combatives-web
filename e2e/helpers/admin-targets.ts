import { expect, type Locator, type Page } from '@playwright/test'

const viewports = [
  { width: 375, height: 812 },
  { width: 390, height: 844 },
  { width: 768, height: 900 },
  { width: 1440, height: 900 },
]

export async function checkAdminHeader(page: Page) {
  const header = page.locator('header').filter({ has: page.locator('[aria-label="Toggle menu"]') })
  const menu = header.locator('[aria-label="Toggle menu"]')
  const quick = header.getByRole('button', { name: 'Quick actions', exact: true })
  const search = header.getByRole('textbox')
  const original = page.viewportSize()
  try {
    for (const viewport of [{ width: 320, height: 640 }, { width: 360, height: 800 }, ...viewports]) {
      await page.setViewportSize(viewport)
      const mobile = viewport.width < 768
      await expect(menu).toBeVisible({ visible: viewport.width < 1024 })
      await expect(search).toBeVisible({ visible: !mobile })
      const targets = [
        header.getByRole('button', { name: /^Switch to (light|dark) mode$/ }),
        header.getByRole('button', { name: 'Notifications', exact: true }),
        header.getByRole('button', { name: /^Account menu/ }),
        header.getByRole('link', { name: 'Dashboard', exact: true }),
      ]
      if (viewport.width < 1024) targets.push(menu)
      if (await quick.count()) targets.push(quick)
      await checkViewportTargets(targets, viewport.width)
    }
  } finally {
    if (original) await page.setViewportSize(original)
  }
}

export async function checkAdminTargets(page: Page, targets: Locator[]) {
  const original = page.viewportSize()
  try {
    for (const viewport of viewports) {
      await page.setViewportSize(viewport)
      await checkViewportTargets(targets, viewport.width)
    }
  } finally {
    if (original) await page.setViewportSize(original)
  }
}

async function checkViewportTargets(targets: Locator[], viewportWidth: number) {
  for (const target of targets) {
    // Wide admin tables scroll horizontally. Check each control where a user can reach it.
    if (!await target.evaluate(el => el.closest('header') !== null)) await target.scrollIntoViewIfNeeded()
    const options = { message: `${target} at ${viewportWidth}px` }
    if (viewportWidth >= 768) {
      await expect.poll(() => target.evaluate(el => {
        const { width, height } = el.getBoundingClientRect()
        if (el.matches('[aria-label^="Account menu"]')) return width >= 56 && height >= 48
        if (el.matches('a')) return width >= 24 && height === 24
        const input = el.querySelector('input')?.getBoundingClientRect()
        if (input) return width === input.width + 12 && height === input.height + 12
        const size = el.closest('header') ? 40 : el.matches('[aria-label^="Reorder "]') ? 24 : 32
        return width === size && height === size
      }), options).toBe(true)
      continue
    }
    await expect.poll(() => target.evaluate(el => {
      const { left, top, width, height } = el.getBoundingClientRect()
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
    }), options).toBe(true)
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
