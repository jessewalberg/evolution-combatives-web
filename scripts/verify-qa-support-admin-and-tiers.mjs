import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { URL } from 'node:url'
import { chromium, webkit, expect } from '@playwright/test'
import { adminProfileFixture, questionFixture } from '../e2e/visual/fixtures.ts'
import { hasPermission, ROLE_PERMISSIONS } from '../src/lib/api-auth.ts'

for (const key of ['qa.read', 'qa.write']) {
    assert.equal(hasPermission('support_admin', key), true, 'support_admin ' + key)
    assert.equal(hasPermission('content_admin', key), false, 'content_admin ' + key)
    assert.ok(ROLE_PERMISSIONS.super_admin.has(key), 'explicit super_admin ' + key)
}
for (const key of ['analytics.read', 'content.write', 'users.write']) {
    assert.equal(hasPermission('support_admin', key), false, 'support_admin ' + key)
}

const standin = 'https://supabase.invalid'
process.env.SUPABASE_URL = standin
process.env.SUPABASE_ANON_KEY = 'standin'
const { normalizeQaUserTier, getQaTierLabel, getQaTierBadgeVariant } = await import('../src/routes/qa/index.tsx')
const tiers = [
    ['tier1', 'Tier 1', 'info', 'Tier 1 ($19.99/mo)', ['basic', 'beginner']],
    ['tier2', 'Tier 2', 'warning', 'Tier 2 ($29.99/mo)', ['intermediate']],
    ['tier3', 'Tier 3', 'success', 'Tier 3 ($39.99/mo)', ['advanced']],
    ['none', 'None', 'secondary', 'None', [null, undefined, 'unknown']],
]
for (const [tier, label, variant, , aliases] of tiers) {
    for (const raw of [tier, ...aliases]) {
        assert.equal(normalizeQaUserTier(raw), tier)
        assert.equal(getQaTierLabel(raw), label)
        assert.equal(getQaTierBadgeVariant(raw), variant)
    }
}
console.log('PASS role permissions, tier aliases, labels and variants')

const require = createRequire(import.meta.url)
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const dist = resolve('dist/server')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')
const origin = 'https://app.invalid'
const hosts = new Set([standin, workerOptions.bindings.VITE_SUPABASE_URL || standin])
const now = new Date().toISOString()
const profile = { ...adminProfileFixture, admin_role: 'support_admin', last_login_at: now, last_activity_at: now }
const user = { id: profile.id, email: profile.email, role: 'authenticated', aud: 'authenticated' }
const session = { user, access_token: 'standin', refresh_token: 'standin', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 }
const cookies = Array.from(hosts, host => ({
    name: 'sb-' + new URL(host).hostname.split('.')[0] + '-auth-token',
    value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url'), url: origin,
}))
const questions = tiers.map(([tier]) => {
    const id = randomUUID()
    return { ...questionFixture, id: randomUUID(), title: 'Question ' + tier, video: null, video_id: null,
        user_id: id, user: { ...questionFixture.user, id, subscription_tier: tier }, answers: [] }
})
const detail = questions[1]
const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: 0, handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist,
        modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: { ...workerOptions.bindings, SUPABASE_URL: standin, SUPABASE_ANON_KEY: 'standin' },
        outboundService(request) {
            const url = new URL(request.url)
            if (hosts.has(url.origin) && url.pathname === '/auth/v1/user') return globalThis.Response.json(user)
            if (hosts.has(url.origin) && url.pathname === '/rest/v1/profiles') return globalThis.Response.json(profile)
            return new globalThis.Response(null, { status: 599 })
        },
    }],
}))

async function mockRequests(page) {
    const local = (await mf.ready).origin
    await page.context().addCookies(cookies)
    await page.routeWebSocket('**/*', socket => socket.close())
    await page.route('**/*', async route => {
        const req = route.request()
        const url = new URL(req.url())
        if (req.method() !== 'GET') return route.abort()
        if (hosts.has(url.origin)) {
            if (url.pathname === '/auth/v1/user') return route.fulfill({ json: user })
            if (url.pathname === '/rest/v1/profiles') return route.fulfill({ json: profile })
            if (url.pathname === '/rest/v1/questions') {
                const single = url.searchParams.get('id') === 'eq.' + detail.id
                return route.fulfill({ json: single ? detail : questions })
            }
            return route.fulfill({ json: [] })
        }
        if (url.origin !== origin) return route.abort()
        const path = url.pathname + url.search
        const response = await globalThis.fetch(local + path, { redirect: 'manual', headers: {
            'MF-Original-URL': origin + path, cookie: cookies.map(c => c.name + '=' + c.value).join('; '),
        } })
        const headers = Object.fromEntries(response.headers)
        delete headers['content-encoding']
        delete headers['content-length']
        return route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) })
    })
}

async function verifyBadge(container, label) {
    const badge = container.locator('[data-slot="badge"]').filter({ hasText: label })
    await expect(badge).toHaveText(label)
    const issues = await badge.evaluate(async el => {
        const result = await globalThis.axe.run(el, { runOnly: ['color-contrast'] })
        return result.violations.map(v => v.nodes.map(n => n.failureSummary))
    })
    assert.deepEqual(issues, [], label + ' contrast')
}

async function verifyPage(browser, theme) {
    const page = await browser.newPage({ colorScheme: theme, serviceWorkers: 'block' })
    page.setDefaultTimeout(10000)
    await mockRequests(page)
    await page.addInitScript(value => globalThis.localStorage.setItem('evolution-combatives-theme', value), theme)
    await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
    await page.goto(origin + '/qa')
    const rows = page.locator('tbody tr')
    await expect(rows).toHaveCount(4)
    assert.equal(await page.locator('html').evaluate(el => el.classList.contains('dark')), theme === 'dark')
    await rows.first().getByRole('button', { name: 'Answer question' }).click()
    await expect(page.getByRole('dialog').getByLabel('Your Answer')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await rows.first().getByRole('checkbox').check()
    await expect(page.getByRole('button', { name: 'Mark as Answered' })).toBeVisible()
    await page.getByRole('button', { name: 'Filters', exact: true }).click()
    for (const [tier, label, , option] of tiers) {
        const filter = page.getByRole('checkbox', { name: option, exact: true })
        await filter.check()
        await expect(rows).toHaveCount(1)
        await expect(rows.getByRole('heading')).toHaveText('Question ' + tier)
        await verifyBadge(rows, label)
        await filter.uncheck()
        await expect(rows).toHaveCount(4)
    }
    await page.goto(origin + '/qa/' + detail.id)
    await expect(page.getByRole('button', { name: 'Post Answer' })).toBeVisible()
    await expect(page.getByLabel('Your Answer')).toBeEditable()
    await expect(page.getByRole('button', { name: 'Templates' })).toBeVisible()
    await verifyBadge(page, 'Tier 2')
    await page.close()
}

try {
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            for (const theme of ['light', 'dark']) await verifyPage(browser, theme)
            console.log('PASS', engine.name(), 'support_admin answers, filters and badge contrast in light and dark')
        } finally {
            await browser.close()
        }
    }
} finally {
    await mf.dispose()
}
