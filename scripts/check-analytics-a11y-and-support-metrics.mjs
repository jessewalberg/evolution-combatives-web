/* global URL, Response, fetch, window, localStorage, document, getComputedStyle */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium, webkit } from '@playwright/test'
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
const session = { user, access_token: 'standin', refresh_token: 'standin', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 }
const cookie = { name: 'sb-supabase-auth-token', value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url'), url: origin }

const today = new Date().toISOString()
const plans = [40, 5, 1].map((days, id) => ({
    id, tier: 'tier1', status: 'active', created_at: new Date(Date.now() - days * 86400000).toISOString(),
}))
let role = 'super_admin'
const reads = []
function outboundService(request) {
    const url = new URL(request.url)
    if (url.origin !== supabase) return new Response(null, { status: 599 })
    if (url.pathname === '/auth/v1/user') return request.headers.get('authorization') === 'Bearer standin'
        ? Response.json(user) : Response.json({}, { status: 401 })
    if (url.pathname === '/rest/v1/profiles' && url.searchParams.has('id')) {
        return Response.json({ ...adminProfileFixture, last_login_at: today, admin_role: role })
    }
    if (url.pathname === '/rest/v1/subscriptions') {
        reads.push([request.method, url.searchParams.get('select'), url.searchParams.get('status')])
        if (request.method === 'HEAD') return new Response(null, { headers: { 'content-range': '0-2/3' } })
        return Response.json(plans)
    }
    return Response.json([])
}

const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: randomInt(25000, 55001), handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist,
        modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: { ...workerOptions.bindings, SUPABASE_URL: supabase, SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin' },
        outboundService,
    }],
}))

async function checkMetrics() {
    const url = (await mf.ready).origin + '/api/dashboard/metrics'
    assert.equal((await fetch(url)).status, 401)
    for (role of ['super_admin', 'support_admin', 'content_admin']) {
        reads.length = 0
        const response = await fetch(url, { headers: { cookie: cookie.name + '=' + cookie.value } })
        assert.equal(response.status, 200, role)
        const { data } = await response.json()
        assert.equal(data.activeSubscriptions, 3, role)
        const support = role === 'support_admin'
        assert.equal(data.monthlyRevenue, support ? 0 : 59.97, role + ' monthly revenue')
        assert.equal(data.revenueGrowth, support ? 0 : 100, role + ' revenue growth')
        if (support) assert.deepEqual(reads, [['HEAD', 'id', 'eq.active']])
    }
    role = 'super_admin'
    console.log('PASS metrics: anonymous 401, super/content revenue and growth, support count only')
}

async function openPage(browser, theme, mode) {
    const page = await browser.newPage({ colorScheme: theme, viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' })
    page.setDefaultTimeout(20000)
    await page.addInitScript(value => localStorage.setItem('evolution-combatives-theme', value), theme)
    await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
    await page.context().addCookies([cookie])
    const local = (await mf.ready).origin
    await page.routeWebSocket('**/*', socket => socket.close())
    await page.route('**/*', async route => {
        const url = new URL(route.request().url())
        if (url.protocol === 'blob:' || url.protocol === 'data:') return route.continue()
        if (url.origin === supabase) return route.fulfill(url.pathname === '/auth/v1/user'
            ? { json: user } : { status: 400, json: { error: 'invalid_grant' } })
        if (url.origin !== origin || route.request().method() !== 'GET') return route.abort()
        const path = url.pathname + url.search
        const response = await fetch(local + path, { redirect: 'manual', headers: {
            'MF-Original-URL': 'https://evolutioncombatives.com' + path,
            cookie: cookie.name + '=' + cookie.value,
        } })
        const headers = Object.fromEntries(response.headers)
        delete headers['content-encoding']
        delete headers['content-length']
        let body = Buffer.from(await response.arrayBuffer())
        // The page currently has no telemetry source. Exercise its real conditional
        // rendering with a browser-only fixture, leaving the Worker and disk untouched.
        if (mode === 'telemetry' && /\/analytics-[^/]+\.js$/.test(url.pathname)) {
            const health = { cpuUsage: 24, memoryUsage: 42, diskUsage: 33, uptime: 99, errors: 1 }
            body = Buffer.from(body.toString().replace('systemHealth:null', 'systemHealth:' + JSON.stringify(health)))
        }
        return route.fulfill({ status: response.status, headers, body })
    })
    await installVisualMocks(page, { mode: mode === 'telemetry' ? 'populated' : mode })
    return page
}

async function landmark(page) {
    assert.equal(await page.locator('main').count(), 1)
    assert.equal(await page.locator('main#main-content').count(), 1)
}

async function audit(page) {
    await landmark(page)
    const failures = await page.evaluate(async () => {
        const tags = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']
        const rules = window.axe.getRules(tags).map(rule => rule.ruleId)
        const extra = ['landmark-one-main', 'region', 'color-contrast', 'heading-order', 'button-name', 'select-name']
        const result = await window.axe.run(document, { runOnly: { type: 'rule', values: [...new Set([...rules, ...extra])] } })
        return result.violations.map(v => [v.id, v.nodes.map(n => [n.target, n.failureSummary])])
    })
    assert.deepEqual(failures, [])
}

// axe can miss SVG text. Resolve CSS colors (including OKLCH) to sRGB
// before applying WCAG relative luminance to each tick or health label.
function measure(elements) {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    function luminance(color) {
        ctx.fillStyle = color
        ctx.fillRect(0, 0, 1, 1)
        const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, byte => {
            const c = byte / 255
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
        })
        return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    return elements.map(el => {
        const style = getComputedStyle(el)
        const color = el.matches('text') ? style.fill : style.color
        let parent = el.parentElement
        while (getComputedStyle(parent).backgroundColor === 'rgba(0, 0, 0, 0)') parent = parent.parentElement
        const bg = getComputedStyle(parent).backgroundColor
        const a = luminance(color), b = luminance(bg)
        return { color, bg, ratio: (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05) }
    })
}

async function checkPage(browser, theme, mode) {
    const page = await openPage(browser, theme, mode)
    await page.goto(origin + '/analytics')
    const health = page.getByTestId('system-health')
    const telemetry = mode === 'telemetry'
    await health.getByText(telemetry ? 'CPU Usage' : /Runtime telemetry/).waitFor()
    await page.locator('html[data-hydrated]').waitFor()
    assert.equal(await page.locator('h1').innerText(), 'Analytics Dashboard')
    assert.equal(await page.locator('h2').first().innerText(), 'Executive Summary')
    await page.getByTestId('realtime-metrics').scrollIntoViewIfNeeded()
    const ticks = page.locator('.recharts-cartesian-axis-tick-value')
    await ticks.first().waitFor()
    if (mode !== 'empty') {
        const groups = page.locator('.recharts-cartesian-axis-tick-labels').filter({ has: ticks })
        await groups.nth(5).waitFor()
        assert.equal(await groups.count(), 6)
    }
    const axes = await ticks.evaluateAll(measure)
    assert.ok(axes.length > 0)
    const expected = theme === 'dark' ? 'rgb(156, 163, 175)' : 'rgb(71, 85, 105)'
    for (const axis of axes) assert.equal(axis.color, expected, theme + ' axis fill')
    const labels = []
    if (telemetry) {
        for (const name of ['CPU Usage', 'Memory Usage', 'Disk Usage', 'Uptime', 'Active Errors']) {
            const label = health.getByText(name, { exact: true })
            await label.waitFor()
            labels.push(...await label.evaluateAll(measure))
        }
        assert.equal(labels.length, 5)
    }
    for (const sample of [...axes, ...labels]) assert.ok(sample.ratio >= 4.5, JSON.stringify(sample))
    await audit(page)
    const minimum = samples => Math.min(...samples.map(s => s.ratio)).toFixed(2)
    console.log(browser.browserType().name(), theme, mode, 'axe clean, axes', minimum(axes),
        telemetry ? 'health ' + minimum(labels) : '')
    if (telemetry && theme === 'light' && browser.browserType() === chromium && process.env.ANALYTICS_SCREENSHOT) {
        const top = await page.locator('.recharts-wrapper').last().evaluate(el => el.getBoundingClientRect().top + window.scrollY)
        const bottom = await health.evaluate(el => el.getBoundingClientRect().bottom + window.scrollY)
        await page.screenshot({ path: process.env.ANALYTICS_SCREENSHOT, fullPage: true, animations: 'disabled',
            clip: { x: 0, y: top - 70, width: 1280, height: bottom - top + 70 } })
    }
    await page.close()
}

async function checkStates(browser) {
    const page = await openPage(browser, 'light', 'error')
    const { promise, resolve: release } = Promise.withResolvers()
    await page.route('**/rest/v1/videos**', async route => {
        await promise
        await route.fallback()
    })
    try {
        await page.goto(origin + '/analytics')
        await page.locator('main .animate-pulse').first().waitFor()
        await landmark(page)
    } finally { release() }
    await page.getByText('Failed to load analytics').waitFor({ timeout: 30000 })
    await audit(page)
    await page.route('**/rest/v1/profiles**', route => route.fulfill({
        json: { ...adminProfileFixture, admin_role: 'support_admin' },
    }))
    await page.reload()
    await page.getByRole('heading', { name: 'Access Denied' }).waitFor()
    await audit(page)
    await page.close()
    console.log(browser.browserType().name(), 'loading, error and access denied landmarks')
}

try {
    await checkMetrics()
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            await checkStates(browser)
            for (const theme of ['light', 'dark']) {
                for (const mode of ['populated', 'empty', 'telemetry']) await checkPage(browser, theme, mode)
            }
        } finally { await browser.close() }
    }
} finally { await mf.dispose() }
