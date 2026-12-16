/* global URL, Response, fetch, window, localStorage, document, getComputedStyle */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomInt } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium, expect, webkit } from '@playwright/test'
import { adminProfileFixture } from '../e2e/visual/fixtures.ts'
import { installVisualMocks } from '../e2e/visual/helpers/mock-api.ts'

const require = createRequire(import.meta.url)
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const dist = resolve('dist/server')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')

const origin = 'https://app.invalid'
const supabase = 'https://supabase.invalid'
const user = { id: adminProfileFixture.id, email: 'admin@example.invalid', aud: 'authenticated', role: 'authenticated' }
const session = {
    user,
    access_token: 'standin',
    refresh_token: 'standin',
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
}
const cookie = {
    name: 'sb-supabase-auth-token',
    value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url'),
    url: origin,
}

let activeAvatarUrl = null
const buildProfile = () => ({
    ...adminProfileFixture,
    avatar_url: activeAvatarUrl,
    last_login_at: new Date().toISOString(),
    last_activity_at: new Date().toISOString(),
})

const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1',
    port: randomInt(28000, 54001),
    handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions,
        name: 'app',
        modulesRoot: dist,
        modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: {
            ...workerOptions.bindings,
            SUPABASE_URL: supabase,
            SUPABASE_ANON_KEY: 'standin',
            SUPABASE_SERVICE_ROLE_KEY: 'standin',
        },
        outboundService(request) {
            const url = new URL(request.url)
            if (url.origin === supabase && url.pathname === '/auth/v1/user') return Response.json(user)
            if (url.origin === supabase && url.pathname === '/rest/v1/profiles') return Response.json(buildProfile())
            return new Response(null, { status: 599 })
        },
    }],
}))

async function openPage(browser, { theme, viewport, signedIn, mode = 'populated', avatarUrl = null }) {
    activeAvatarUrl = avatarUrl
    const page = await browser.newPage({ colorScheme: theme, viewport, serviceWorkers: 'block' })
    page.setDefaultTimeout(10000)
    await page.addInitScript(value => localStorage.setItem('evolution-combatives-theme', value), theme)
    await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
    if (signedIn) await page.context().addCookies([cookie])
    const local = (await mf.ready).origin
    await page.routeWebSocket('**/*', socket => socket.close())
    await page.route('**/*', async route => {
        const url = new URL(route.request().url())
        if (url.origin === supabase) {
            if (signedIn && url.pathname === '/auth/v1/user') return route.fulfill({ json: user })
            return route.fulfill({ status: 400, json: { error: 'invalid_grant' } })
        }
        if (url.origin !== origin || route.request().method() !== 'GET') return route.abort()
        const path = url.pathname + url.search
        const response = await fetch(local + path, {
            redirect: 'manual',
            headers: {
                'MF-Original-URL': 'https://evolutioncombatives.com' + path,
                cookie: signedIn ? `${cookie.name}=${cookie.value}` : '',
            },
        })
        const headers = Object.fromEntries(response.headers)
        delete headers['content-encoding']
        delete headers['content-length']
        return route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) })
    })
    await installVisualMocks(page, { mode })
    if (avatarUrl) {
        await page.route('**/rest/v1/profiles**', async route => {
            const accept = route.request().headers()['accept'] || ''
            const profile = buildProfile()
            return route.fulfill({
                status: 200,
                contentType: 'application/json',
                body: JSON.stringify(accept.includes('vnd.pgrst.object') ? profile : [profile]),
            })
        })
    }
    return page
}

async function visit(page, path) {
    await page.goto(origin + path)
    await page.locator('html[data-hydrated]').waitFor()
    await page.waitForFunction(() =>
        document.documentElement.classList.contains(localStorage.getItem('evolution-combatives-theme'))
    )
}

async function runAxe(page, runOnly) {
    const violations = await page.evaluate(async rules => {
        const options = rules ? { runOnly: rules } : {}
        const result = await window.axe.run(document, options)
        return result.violations.map(v => ({
            id: v.id,
            nodes: v.nodes.map(n => ({ target: n.target, summary: n.failureSummary })),
        }))
    }, runOnly)
    assert.deepEqual(violations, [], `${page.url()} axe failures: ${JSON.stringify(violations)}`)
}

async function getHeadingOutline(page) {
    return page.locator('h1, h2, h3, h4, h5, h6').evaluateAll(els =>
        els
            .filter(el => getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden')
            .map(el => ({ level: el.tagName.toLowerCase(), text: el.textContent.trim() }))
    )
}

async function verifyAuthConfirm(browser, theme, screenshotDir) {
    const page = await openPage(browser, { theme, viewport: { width: 375, height: 812 }, signedIn: false })
    try {
        // Error state (no params)
        await visit(page, '/auth/confirm')
        await page.getByRole('heading', { level: 2, name: 'Verification Failed' }).waitFor()
        assert.deepEqual(await getHeadingOutline(page), [
            { level: 'h1', text: 'Evolution Combatives' },
            { level: 'h2', text: 'Verification Failed' },
        ])
        await runAxe(page, null)

        if (screenshotDir && theme === 'dark') {
            await page.locator('main#main-content > div.relative').screenshot({
                path: join(screenshotDir, 'after-auth-confirm-375.png'),
            })
        }

        // Loading + Already verified state
        const pending = Promise.withResolvers()
        await page.route('**/auth/v1/verify**', async route => {
            await pending.promise
            await route.fulfill({ status: 400, json: { message: 'User has already been verified' } })
        }, { times: 1 })
        try {
            await visit(page, '/auth/confirm?token_hash=standin&type=email')
            await page.getByRole('heading', { level: 2, name: 'Verifying...' }).waitFor()
            await runAxe(page, ['heading-order', 'page-has-heading-one'])
        } finally {
            pending.resolve()
        }
        await page.getByRole('heading', { level: 2, name: 'Already Verified' }).waitFor()
        await runAxe(page, ['heading-order', 'page-has-heading-one'])

        // Success state
        await page.route('**/auth/v1/verify**', route =>
            route.fulfill({ status: 200, json: { ...session } }),
        { times: 1 })
        await visit(page, '/auth/confirm?token_hash=standin&type=email')
        await page.getByRole('heading', { level: 2, name: 'Email Verified!' }).waitFor()
        await runAxe(page, ['heading-order', 'page-has-heading-one'])
    } finally {
        await page.close()
    }
}

async function verifyDrawerMobile(browser, viewport, screenshotDir) {
    const page = await openPage(browser, { theme: 'dark', viewport, signedIn: true })
    try {
        await visit(page, '/dashboard/content/categories')
        await page.getByRole('heading', { level: 1, name: 'Categories' }).waitFor()

        const skip = page.getByRole('link', { name: 'Skip to main content' })
        const toggle = page.getByRole('button', { name: 'Toggle menu' })
        const close = page.getByRole('button', { name: 'Close menu' })
        const sidebar = page.locator('#admin-sidebar')

        // Closed drawer must be inert & skipped in both Tab and Shift+Tab
        await expect(sidebar).toHaveAttribute('inert', '')
        await page.keyboard.press('Tab')
        await expect(skip).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(toggle).toBeFocused()
        await page.keyboard.press('Shift+Tab')
        await expect(skip).toBeFocused()
        await page.keyboard.press('Tab')
        await expect(toggle).toBeFocused()

        if (screenshotDir && viewport.width === 375) {
            await page.screenshot({
                path: join(screenshotDir, 'after-drawer-closed-375.png'),
                clip: { x: 0, y: 0, width: 375, height: 220 },
            })
        }

        // Open via Enter -> focus moves inside, dialog semantics present
        await page.keyboard.press('Enter')
        await expect(sidebar).toHaveAttribute('role', 'dialog')
        await expect(sidebar).toHaveAttribute('aria-modal', 'true')
        await expect(close).toBeFocused()

        // Focus trap: Shift+Tab from first wraps to last inside sidebar; Tab from last wraps to first
        await page.keyboard.press('Shift+Tab')
        const lastInside = await page.evaluate(() => {
            const active = document.activeElement
            const drawer = document.getElementById('admin-sidebar')
            return Boolean(drawer && active && drawer.contains(active) && active.getAttribute('aria-label') !== 'Close menu')
        })
        assert.equal(lastInside, true, 'Shift+Tab should wrap to last focusable inside open drawer')
        await page.keyboard.press('Tab')
        await expect(close).toBeFocused()

        // Escape closes drawer and restores focus to Toggle menu
        await page.keyboard.press('Escape')
        await expect(sidebar).toHaveAttribute('inert', '')
        await expect(toggle).toBeFocused()

        // Close menu button restores focus to Toggle menu
        await toggle.click()
        await expect(close).toBeFocused()
        await close.click()
        await expect(sidebar).toHaveAttribute('inert', '')
        await expect(toggle).toBeFocused()

        // Backdrop click closes drawer and restores focus to Toggle menu
        await toggle.click()
        await expect(close).toBeFocused()
        await page.mouse.click(viewport.width - 12, 120)
        await expect(sidebar).toHaveAttribute('inert', '')
        await expect(toggle).toBeFocused()
    } finally {
        await page.close()
    }
}

async function verifyDrawerDesktop(browser) {
    const page = await openPage(browser, { theme: 'dark', viewport: { width: 1280, height: 800 }, signedIn: true })
    try {
        await visit(page, '/dashboard/content/categories')
        const sidebar = page.locator('#admin-sidebar')
        const dashboardLink = sidebar.getByRole('link', { name: 'Dashboard' })
        await expect(dashboardLink).toBeVisible()
        const state = await sidebar.evaluate(el => ({
            inert: el.hasAttribute('inert'),
            role: el.getAttribute('role'),
            visibility: getComputedStyle(el).visibility,
        }))
        assert.deepEqual(state, { inert: false, role: null, visibility: 'visible' })
        await dashboardLink.focus()
        await expect(dashboardLink).toBeFocused()
    } finally {
        await page.close()
    }
}

async function verifyAccountMenu(browser, viewport, avatarUrl) {
    const page = await openPage(browser, { theme: 'dark', viewport, signedIn: true, avatarUrl })
    try {
        await visit(page, '/dashboard/content/categories')
        await page.getByRole('heading', { level: 1, name: 'Categories' }).waitFor()
        const trigger = page.locator('header').getByRole('button', { name: /Account menu/ })
        await expect(trigger).toHaveCount(1)
        await expect(trigger).toBeVisible()
        const aria = await trigger.ariaSnapshot()
        assert.match(aria, /Account menu/, `Expected Account menu in ariaSnapshot, got: ${aria}`)
        await trigger.click()
        await page.getByText('My Account').waitFor()
    } finally {
        await page.close()
    }
}

async function verifyCategoriesStates(browser, theme) {
    for (const [mode, expected] of [
        ['populated', [
            { level: 'h1', text: 'Categories' },
            { level: 'h2', text: 'Categories Management1 categories' },
        ]],
        ['empty', [
            { level: 'h1', text: 'Categories' },
            { level: 'h2', text: 'Categories Management' },
            { level: 'h3', text: 'No categories found' },
        ]],
        ['error', [
            { level: 'h1', text: 'Categories' },
            { level: 'h2', text: 'Failed to load categories' },
        ]],
    ]) {
        const page = await openPage(browser, { theme, viewport: { width: 1024, height: 768 }, signedIn: true, mode })
        try {
            await visit(page, '/dashboard/content/categories')
            if (mode === 'error') {
                await page.getByRole('heading', { level: 2, name: 'Failed to load categories' }).waitFor({ state: 'visible', timeout: 30000 })
            } else if (mode === 'empty') {
                await page.getByRole('heading', { level: 3, name: 'No categories found' }).waitFor({ state: 'visible', timeout: 30000 })
            } else {
                await page.getByRole('heading', { level: 2, name: /Categories Management/ }).waitFor({ state: 'visible', timeout: 30000 })
            }
            assert.deepEqual(await getHeadingOutline(page), expected)
            await runAxe(page, ['heading-order', 'page-has-heading-one'])
        } finally {
            await page.close()
        }
    }

    // Loading state still renders h1 Categories
    const loadingPage = await openPage(browser, { theme, viewport: { width: 1024, height: 768 }, signedIn: true })
    const pending = Promise.withResolvers()
    await loadingPage.route('**/api/content/categories**', async route => {
        await pending.promise
        await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) })
    })
    try {
        await visit(loadingPage, '/dashboard/content/categories')
        await loadingPage.getByRole('heading', { level: 1, name: 'Categories' }).waitFor()
        assert.deepEqual(await getHeadingOutline(loadingPage), [{ level: 'h1', text: 'Categories' }])
        await runAxe(loadingPage, ['heading-order', 'page-has-heading-one'])
    } finally {
        pending.resolve()
        await loadingPage.close()
    }
}

async function verifyCategoriesReflow(browser, viewport, screenshotDir) {
    const page = await openPage(browser, { theme: 'dark', viewport, signedIn: true })
    try {
        await visit(page, '/dashboard/content/categories')
        await page.getByText('Avg Completion').waitFor()
        const overflow = await page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
        }))
        assert.ok(
            overflow.scrollWidth <= overflow.innerWidth,
            `Horizontal overflow at ${viewport.width}x${viewport.height}: ${JSON.stringify(overflow)}`
        )

        const labels = ['Total Categories', 'Active Categories', 'Total Videos', 'Avg Completion']
        for (const text of labels) {
            const label = page.locator('main p').filter({ hasText: text }).first()
            const bounds = await label.evaluate(el => {
                const card = el.closest('div.rounded-lg.border')
                const labelRect = el.getBoundingClientRect()
                const cardRect = card.getBoundingClientRect()
                return {
                    labelLeft: labelRect.left,
                    labelRight: labelRect.right,
                    cardLeft: cardRect.left,
                    cardRight: cardRect.right,
                }
            })
            assert.ok(
                bounds.labelRight <= bounds.cardRight + 0.5 && bounds.labelLeft >= bounds.cardLeft - 0.5,
                `Label "${text}" escaped card at ${viewport.width}x${viewport.height}: ${JSON.stringify(bounds)}`
            )
        }

        if (screenshotDir && viewport.width === 1024) {
            await page.locator('main#main-content').screenshot({
                path: join(screenshotDir, 'after-categories-1024.png'),
            })
        }
    } finally {
        await page.close()
    }
}

async function verifyDrawerFontSizeBreakpoint(browser) {
    const page = await openPage(browser, { theme: 'dark', viewport: { width: 1100, height: 800 }, signedIn: true })
    try {
        const cdp = await page.context().newCDPSession(page)
        await cdp.send('Page.enable')
        await cdp.send('Page.setFontSizes', { fontSizes: { standard: 20 } })

        await visit(page, '/dashboard/content/categories')
        await page.getByRole('heading', { level: 1, name: 'Categories' }).waitFor()

        const matchesBelow = await page.evaluate(() => window.matchMedia('(min-width: 64rem)').matches)
        assert.equal(matchesBelow, false, 'Expected (min-width: 64rem) to be false at 1100px with 20px standard font')

        const toggle = page.getByRole('button', { name: 'Toggle menu' })
        const close = page.getByRole('button', { name: 'Close menu' })
        const sidebar = page.locator('#admin-sidebar')

        await expect(toggle).toBeVisible()
        await expect(sidebar).toHaveAttribute('inert', '')

        // Open drawer at 1100px (below 64rem=1280px): enters focus, traps Tab/Shift+Tab, closes on Escape
        await toggle.click()
        await expect(sidebar).toHaveAttribute('role', 'dialog')
        await expect(sidebar).toHaveAttribute('aria-modal', 'true')
        await expect(close).toBeFocused()
        await page.keyboard.press('Shift+Tab')
        const wrappedInside = await page.evaluate(() => {
            const active = document.activeElement
            const drawer = document.getElementById('admin-sidebar')
            return Boolean(drawer && active && drawer.contains(active) && active.getAttribute('aria-label') !== 'Close menu')
        })
        assert.equal(wrappedInside, true, 'Expected Shift+Tab to stay trapped in drawer at 20px font / 1100px')
        await page.keyboard.press('Tab')
        await expect(close).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(sidebar).toHaveAttribute('inert', '')
        await expect(toggle).toBeFocused()

        // Re-open and resize across 64rem (1280px) to 1300px: desktop sidebar active, inert & trap cleared
        await toggle.click()
        await expect(close).toBeFocused()
        await page.setViewportSize({ width: 1300, height: 800 })
        await page.waitForFunction(() => window.matchMedia('(min-width: 64rem)').matches)
        await expect(sidebar).not.toHaveAttribute('inert', '')
        await expect(sidebar).not.toHaveAttribute('role', 'dialog')
        const desktopLink = sidebar.getByRole('link', { name: 'Dashboard' })
        await expect(desktopLink).toBeVisible()
        await desktopLink.focus()
        await expect(desktopLink).toBeFocused()
        await page.keyboard.press('Escape')
        await expect(sidebar).not.toHaveAttribute('inert', '')
    } finally {
        await page.close()
    }
}

const screenshotDir = process.env.SCREENSHOT_DIR && existsSync(process.env.SCREENSHOT_DIR)
    ? process.env.SCREENSHOT_DIR
    : null

try {
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        const captureDir = engine === chromium ? screenshotDir : null
        try {
            if (engine === chromium) {
                await verifyDrawerFontSizeBreakpoint(browser)
            }
            for (const theme of ['light', 'dark']) {
                await verifyAuthConfirm(browser, theme, captureDir)
                await verifyCategoriesStates(browser, theme)
            }
            await verifyDrawerMobile(browser, { width: 375, height: 812 }, captureDir)
            await verifyDrawerMobile(browser, { width: 768, height: 1024 }, null)
            await verifyDrawerDesktop(browser)
            for (const viewport of [{ width: 375, height: 812 }, { width: 1280, height: 800 }]) {
                await verifyAccountMenu(browser, viewport, null)
                await verifyAccountMenu(browser, viewport, 'https://cdn.example.invalid/avatar.png')
            }
            for (const viewport of [
                { width: 375, height: 812 },
                { width: 768, height: 1024 },
                { width: 1024, height: 768 },
                { width: 1440, height: 900 },
            ]) {
                await verifyCategoriesReflow(browser, viewport, captureDir)
            }
            console.log(`${engine.name()}: all admin shell, auth confirm, and categories a11y checks passed`)
        } finally {
            await browser.close()
        }
    }
} finally {
    await mf.dispose()
}
