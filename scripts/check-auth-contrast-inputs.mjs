/* global URL, Response, fetch, window, localStorage, document */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium, webkit } from '@playwright/test'
import { adminProfileFixture } from '../e2e/visual/fixtures.ts'
import { installVisualMocks } from '../e2e/visual/helpers/mock-api.ts'
import { componentClasses } from '../src/theme/index.ts'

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
const session = { user, access_token: 'standin', refresh_token: 'standin', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 }
const cookie = { name: 'sb-supabase-auth-token', value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url'), url: origin }
const profile = { ...adminProfileFixture, last_login_at: new Date().toISOString(), last_activity_at: new Date().toISOString() }
const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: randomInt(25000, 55001), handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist,
        modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: { ...workerOptions.bindings, SUPABASE_URL: supabase, SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin' },
        outboundService(request) {
            const url = new URL(request.url)
            if (url.origin === supabase && url.pathname === '/auth/v1/user') return Response.json(user)
            if (url.origin === supabase && url.pathname === '/rest/v1/profiles') return Response.json(profile)
            return new Response(null, { status: 599 })
        },
    }],
}))

async function fixture(browser, theme, role) {
    profile.admin_role = role
    const page = await browser.newPage({ colorScheme: theme, viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' })
    page.setDefaultTimeout(10000)
    await page.addInitScript(value => localStorage.setItem('evolution-combatives-theme', value), theme)
    await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
    if (role) await page.context().addCookies([cookie])
    const local = (await mf.ready).origin
    await page.routeWebSocket('**/*', socket => socket.close())
    await page.route('**/*', async route => {
        const url = new URL(route.request().url())
        if (url.origin === supabase) return route.fulfill(role && url.pathname === '/auth/v1/user'
            ? { json: user } : { status: 400, json: { error: 'invalid_grant' } })
        if (url.origin !== origin || route.request().method() !== 'GET') return route.abort()
        const path = url.pathname + url.search
        const response = await fetch(local + path, { redirect: 'manual', headers: {
            'MF-Original-URL': 'https://evolutioncombatives.com' + path,
            cookie: role ? cookie.name + '=' + cookie.value : '',
        } })
        const headers = Object.fromEntries(response.headers)
        delete headers['content-encoding']
        delete headers['content-length']
        return route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) })
    })
    await installVisualMocks(page)
    await page.route('**/rest/v1/profiles**', route => route.fulfill({ json: { ...profile, admin_role: role } }))
    return page
}

async function visit(page, path, visible) {
    await page.goto(origin + path)
    await visible.waitFor()
    await page.locator('html[data-hydrated]').waitFor()
}

async function contrast(page, theme) {
    assert.equal(await page.locator('html').evaluate(el => el.classList.contains('dark')), theme === 'dark')
    const failures = await page.evaluate(async () => {
        const result = await window.axe.run(document, { runOnly: ['color-contrast'] })
        return result.violations.flatMap(v => v.nodes.map(n => [n.target, n.failureSummary]))
    })
    assert.deepEqual(failures, [], page.url() + ' ' + theme + ' ' + JSON.stringify(failures))
}

const names = ['Upload & Manage Videos', 'Manage Categories', 'Manage Users', 'View Analytics']
async function verify(browser, theme) {
    const page = await fixture(browser, theme, 'super_admin')
    await visit(page, '/reset-password', page.getByRole('heading', { name: 'Set New Password' }))
    await contrast(page, theme)
    await page.locator('input[name=password]').fill('Example123!')
    await contrast(page, theme)
    await visit(page, '/forgot-password', page.getByRole('link', { name: 'Back to Login' }))
    await contrast(page, theme)
    const crumb = page.getByRole('navigation', { name: 'Breadcrumb navigation' })
    await visit(page, '/dashboard/content/videos/upload', crumb.getByRole('link').first())
    await page.getByText('Soon', { exact: true }).first().waitFor()
    await contrast(page, theme)
    await visit(page, '/dashboard', page.getByRole('heading', { name: 'Quick Actions' }))
    await contrast(page, theme)
    await visit(page, '/dashboard/content/categories', page.getByRole('button', { name: 'Create Category' }).first())
    await page.getByRole('button', { name: 'Create Category' }).first().click()
    const name = page.getByRole('dialog').getByRole('textbox', { name: 'Name', exact: true })
    await name.waitFor()
    assert.ok(await name.evaluate(input => input.required && input.validity.valueMissing), 'Category Name must be required')
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'detached' })
    assert.equal(await page.locator('[data-state=closed].backdrop-blur-sm').count(), 0)
    const rejected = page.getByRole('heading', { name: 'Invalid Reset Link' })
    await visit(page, '/reset-password?token_hash=rejected&type=recovery', rejected)
    await page.waitForURL(origin + '/reset-password')
    await page.waitForLoadState('networkidle')
    assert.ok(await rejected.isVisible(), 'Scrubbing a rejected OTP must preserve the rejection')
    await page.close()
}

try {
    assert.doesNotMatch(componentClasses.dialog.overlay, /data-\[state=closed\]:(?:animate-out|fade-out-0)/)
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            for (const theme of ['light', 'dark']) await verify(browser, theme)
            const page = await fixture(browser, 'light', null)
            for (const suffix of ['?code=invalid', '?token_hash=expired&type=recovery', '#access_token=expired&type=recovery']) {
                await visit(page, '/reset-password' + suffix, page.getByRole('heading', { name: 'Invalid Reset Link' }))
                await page.waitForURL(origin + '/reset-password', { timeout: 5000 })
                assert.equal(await page.evaluate(() => window.location.search + window.location.hash), '')
            }
            await page.close()
            for (const [role, expected] of Object.entries({
                super_admin: [...names, 'Upload Video', 'Add User', 'Answer Q&A', 'View Analytics'],
                content_admin: [names[0], names[1], names[3], 'Upload Video', 'View Analytics'],
                support_admin: [names[2], 'Answer Q&A'],
            })) {
                const destinations = {
                    [names[0]]: '/dashboard/content/videos', [names[1]]: '/dashboard/content/categories',
                    [names[2]]: '/users', [names[3]]: '/analytics', 'Upload Video': '/dashboard/content/videos/upload',
                    'Add User': '/users', 'Answer Q&A': '/qa',
                }
                for (const [index, label] of expected.entries()) {
                    const dash = await fixture(browser, 'light', role)
                    const heading = dash.getByRole('heading', { name: 'Quick Actions' })
                    await visit(dash, '/dashboard', heading)
                    const buttons = heading.locator('../..').getByRole('button')
                    assert.deepEqual((await buttons.allInnerTexts()).map(text => text.split('\n')[0]), expected, role)
                    await buttons.nth(index).click()
                    await dash.waitForURL(origin + destinations[label], { timeout: 5000 })
                    await dash.close()
                }
            }
            console.log(engine.name(), 'passed contrast, recovery URLs, roles and input checks')
        } finally { await browser.close() }
    }
} finally { await mf.dispose() }
