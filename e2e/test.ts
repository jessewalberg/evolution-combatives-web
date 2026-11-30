import { test as base, expect, type Page } from '@playwright/test'
import { appAccessHeaders, isAppOrigin } from './helpers/access'

/**
 * Waits until React has hydrated the current document (src/routes/__root.tsx sets
 * `data-hydrated` on <html>). Typing before that is lost: react-hook-form resets a field
 * typed into before hydration to its default value. The `load` event is not enough: once
 * analytics load after paint, `load` can come before hydration.
 */
export async function waitForHydration(page: Page): Promise<void> {
  await page.locator('html[data-hydrated="true"]').waitFor({ state: 'attached', timeout: 20_000 })
}

export const test = base.extend({
  page: async ({ page }, use) => {
    const headers = appAccessHeaders(process.env.VITE_APP_URL || 'http://localhost:3000')
    if (Object.keys(headers).length) {
      await page.route(isAppOrigin, (route) =>
        route.continue({ headers: { ...route.request().headers(), ...headers } })
      )
    }
    // Every app page is HTML that hydrates; a navigation that waits only for the response
    // (`waitUntil: 'commit'`, used where the app redirects at once) does not wait for it.
    const goto = page.goto.bind(page)
    page.goto = async (url, options) => {
      const response = await goto(url, options)
      if (options?.waitUntil !== 'commit') await waitForHydration(page)
      return response
    }
    // A proof never reaches PostHog: its hosts and the app's /ingest proxy are blocked, and a test that asked for
    // them fails (the build carries no key, so none should; docs/analytics.md).
    const analytics: string[] = []
    await page.route(
      (url) => url.hostname.endsWith('posthog.com') || (isAppOrigin(url) && url.pathname.startsWith('/ingest')),
      (route) => {
        analytics.push(route.request().url())
        return route.abort()
      }
    )
    await use(page)
    expect(analytics, 'requests to PostHog or /ingest').toEqual([])
  },
})

export { expect }
