#!/usr/bin/env bun
/* global URL, Response, window, localStorage, document */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium, webkit } from '@playwright/test'
import { adminProfileFixture, videoFixture } from '../e2e/visual/fixtures.ts'
import { installVisualMocks } from '../e2e/visual/helpers/mock-api.ts'

const require = createRequire(import.meta.url)
const dist = resolve('dist/server')
const user = { id: adminProfileFixture.id, email: 'admin@example.invalid', aud: 'authenticated', role: 'authenticated' }
const session = { access_token: 'standin', refresh_token: 'standin', token_type: 'bearer', user,
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 }
const profile = { ...adminProfileFixture, last_login_at: new Date().toISOString() }
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')
const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: randomInt(28000, 54001), handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist,
        modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: { ...workerOptions.bindings, SUPABASE_URL: 'https://supabase.invalid',
            SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin', STRIPE_SECRET_KEY: 'sk_test_standin' },
        async outboundService(request) {
            const url = new URL(request.url)
            if (url.origin === 'https://supabase.invalid') {
                if (url.pathname === '/auth/v1/user') return Response.json(user)
                if (url.pathname === '/rest/v1/profiles') return Response.json(profile)
            }
            return new Response(null, { status: 599 })
        },
    }],
}))

async function openPage(browser, origin, viewport, theme) {
    const page = await browser.newPage({ baseURL: origin, viewport, colorScheme: theme, serviceWorkers: 'block' })
    await page.context().addCookies([{ url: origin, name: 'sb-supabase-auth-token',
        value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url') }])
    await page.routeWebSocket('**/*', socket => socket.close())
    await page.route('**/*', route => {
        const url = new URL(route.request().url())
        if (url.href === 'https://supabase.invalid/auth/v1/user') return route.fulfill({ json: user })
        return url.origin === origin ? route.continue() : route.abort()
    })
    await installVisualMocks(page)
    page.setDefaultTimeout(10000)
    await page.addInitScript(t => localStorage.setItem('evolution-combatives-theme', t), theme)
    await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
    await page.route('**/api/content/videos?*', route => {
        const query = new URL(route.request().url()).searchParams
        const current = Number(query.get('page')), size = Number(query.get('pageSize'))
        const data = videos.slice((current - 1) * size, current * size)
        return route.fulfill({ json: { success: true, data: {
            data, page: current, pageSize: size, count: videos.length, totalCount: videos.length,
            totalPages: Math.ceil(videos.length / size), hasMore: current * size < videos.length,
        } } })
    })
    await page.route('**/api/content/videos/*', route => {
        const data = videos.find(v => route.request().url().endsWith('/' + v.id))
        return route.fulfill({ json: { success: true, data } })
    })
    return page
}

const tierNumbers = { tier2: 2, intermediate: 2, tier1: 1, basic: 1, beginner: 1, tier3: 3, advanced: 3 }
const tiers = Object.keys(tierNumbers)
const videos = Array.from({ length: 65 }, (_, i) => ({
    ...videoFixture, id: '00000000-0000-4000-8000-' + String(i + 1).padStart(12, '0'),
    title: 'Lesson ' + (i + 1), tier_required: tiers[i] ?? 'tier2',
}))
const library = '/dashboard/content/videos'
const button = (page, name) => page.getByRole('button', { name, exact: true })
const prices = ['Tier 1 ($19.99/mo)', 'Tier 2 ($29.99/mo)', 'Tier 3 ($39.99/mo)']
const headings = ['Status', 'Subscription Tier', 'Admin Role', 'Activity Status', 'Join Date Range']
async function contrast(scope, expected) {
    const result = await scope.evaluate(async (element, labels) => {
        const { violations, passes } = await window.axe.run(element, { runOnly: ['color-contrast'], elementRef: true })
        const ratios = passes.flatMap(rule => rule.nodes)
            .filter(node => labels.includes(node.element.textContent.trim()) && node.element.closest('label, button'))
            .map(node => [node.element.textContent.trim(), node.any[0]?.data?.contrastRatio])
        return { failures: violations.flatMap(rule => rule.nodes.map(node => node.failureSummary)), ratios }
    }, expected)
    assert.deepEqual(result.failures, [])
    for (const name of expected) assert.ok(result.ratios.some(([text, ratio]) => text === name && ratio >= 4.5),
        name + ' missing AA contrast proof ' + JSON.stringify(result.ratios))
    return result.ratios.map(([, ratio]) => ratio)
}

async function checkUsers(page, capture) {
    await page.goto('/users')
    await button(page, 'Filters').click()
    await page.getByLabel('Join date start').waitFor()
    const filters = page.getByText('Join Date Range', { exact: true }).locator('../..')
    for (const price of prices) await filters.getByText(price, { exact: true }).waitFor()
    const ratios = await contrast(page.locator('body'), headings)
    await capture(filters, 'users-filters', 1280)
    return ratios
}

async function checkButtons(page, names) {
    const width = page.viewportSize().width
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'Page overflow at ' + width)
    for (const name of names) {
        const target = button(page, name)
        const box = await target.boundingBox()
        assert.ok(box && box.width >= 24 && box.height >= 24 && box.x >= 0 && box.x + box.width <= width,
            name + ' at ' + width + 'px ' + JSON.stringify(box))
    }
}

async function checkVideos(page, capture) {
    await page.goto(library)
    await page.getByText('Showing 1-20 of 65 results').waitFor()
    await page.evaluate(() => document.fonts.ready)
    const tier = page.getByLabel('Filter by tier')
    assert.deepEqual(await tier.locator('option[value^=tier]').allTextContents(), prices)
    const pages = ['Previous', '1', '2', '3', '4', 'Next']
    await checkButtons(page, pages)
    await page.getByRole('checkbox', { name: 'Select Lesson 1', exact: true }).check()
    await button(page, 'Publish Selected').waitFor()
    await checkButtons(page, [...pages, 'Clear Selection', 'Publish Selected', 'Archive Selected', 'Delete Selected',
        'Publish', 'Archive', 'Delete'])
    const actions = button(page, 'Publish').locator('..')
    const ratios = await contrast(actions, ['Publish', 'Archive'])
    await capture(button(page, 'Clear Selection').locator('../../../..'), 'videos-selection', 375)
    await capture(actions.locator('../..'), 'videos-actions', 375)
    await capture(button(page, 'Next').locator('../..'), 'videos-pagination', 375)
    await button(page, 'Next').click()
    await page.getByText('Showing 21-40 of 65 results').waitFor()
    return ratios
}

async function checkPreview(page, capture) {
    for (const [index, tier] of tiers.entries()) {
        await page.goto(library + '/' + videos[index].id + '/preview', { waitUntil: 'domcontentloaded' })
        const row = page.getByText('Subscription Tier', { exact: true }).locator('..')
        assert.equal(await row.locator('[data-slot=badge]').innerText(), prices[tierNumbers[tier] - 1], tier)
        await page.getByText('Ground Control', { exact: true }).waitFor()
        await page.getByText('Law Enforcement', { exact: true }).waitFor()
        if (tier === 'tier2') await capture(row.locator('../..'), 'videos-preview', 375)
    }
}

async function verify(browser, origin, theme, width, height) {
    const page = await openPage(browser, origin, { width, height }, theme)
    const engine = browser.browserType().name()
    const capture = async (target, name, size) => {
        if (width === size && engine === 'chromium' && process.env.A11Y_CAPTURE_DIR) {
            const path = join(process.env.A11Y_CAPTURE_DIR, 'after-' + name + '-' + width + '-' + theme + '.png')
            await target.screenshot({ path, animations: 'disabled' })
        }
    }
    try {
        const users = await checkUsers(page, capture)
        await page.locator('html.' + theme).waitFor({ state: 'attached' })
        const actions = await checkVideos(page, capture)
        await page.locator('html.' + theme).waitFor({ state: 'attached' })
        await checkPreview(page, capture)
        console.log('PASS', engine, theme, width, 'filter contrast', Math.min(...users), 'action contrast', actions)
    } finally {
        await page.close()
    }
}

try {
    const { origin } = await mf.ready
    console.log('Local preview', origin)
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            for (const theme of ['light', 'dark']) {
                for (const [width, height] of [[375, 812], [390, 844], [320, 720], [1280, 800]]) {
                    await verify(browser, origin, theme, width, height)
                }
            }
        } finally {
            await browser.close()
        }
    }
} finally {
    await mf.dispose()
}
