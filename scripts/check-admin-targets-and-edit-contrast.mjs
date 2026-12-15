#!/usr/bin/env bun
/* global URL, Response, window, localStorage, document */
// Run after the local preview build in docs/admin-targets-and-edit-contrast.md.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium, webkit } from '@playwright/test'
import { adminProfileFixture, FIXTURE_IDS } from '../e2e/visual/fixtures.ts'
import { installDeterminism, installVisualMocks } from '../e2e/visual/helpers/mock-api.ts'

const require = createRequire(import.meta.url)
const dist = resolve('dist/server')
const user = { id: adminProfileFixture.id, email: 'admin@example.invalid', aud: 'authenticated', role: 'authenticated' }
const session = { access_token: 'standin', refresh_token: 'standin', token_type: 'bearer', user,
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 }
const profile = { ...adminProfileFixture, last_login_at: new Date().toISOString() }
// As in check-csp, use the built application with no external Worker traffic.
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')
const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: randomInt(25000, 55001), handleStructuredLogs: () => {},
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
    await installDeterminism(page)
    await installVisualMocks(page)
    page.setDefaultTimeout(10000)
    await page.addInitScript(t => localStorage.setItem('evolution-combatives-theme', t), theme)
    await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
    return page
}

const videos = '/dashboard/content/videos'
const edit = `${videos}/${FIXTURE_IDS.video}/edit`
const processing = '/dashboard/content/processing'
const upload = `${videos}/upload`
const routes = [
    [edit, '#isPublished'], [processing, 'tbody tr'], [upload, 'button[aria-label="Go back"]'],
    [videos, 'tbody input[type=checkbox]'], ['/users', 'tbody input[type=checkbox]'],
    ['/qa', 'tbody input[type=checkbox]'], [`/qa/${FIXTURE_IDS.question}`, '#email-notification'],
]

async function audit(page, path) {
    const failures = await page.evaluate(async ({ contrast, monitor }) => {
        const runOnly = ['label', 'button-name', 'nested-interactive']
        if (contrast) runOnly.push('color-contrast')
        // Shared status badges are covered by #110. Keep the entire edit page in scope.
        const badges = ['bg-destructive', 'bg-blue-600', 'bg-green-600', 'bg-yellow-600']
        const scope = monitor ? { exclude: badges.map(c => ['.rounded-full.' + c]) } : document
        const { violations, passes } = await window.axe.run(scope, { runOnly })
        if (contrast && !passes.some(rule => rule.id === 'color-contrast')) return ['No contrast results']
        return violations.map(v => [v.id, v.nodes.map(n => [n.target, n.failureSummary])])
    }, { contrast: path === edit || path === processing, monitor: path === processing })
    assert.deepEqual(failures, [], path)
}

async function target(control) {
    await control.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }))
    const box = await control.evaluate(el => {
        const hit = el.closest('label') ?? el
        const { width, height, x, y } = hit.getBoundingClientRect()
        const clear = [y + 1, y + height - 1].every(top =>
            hit.contains(document.elementFromPoint(x + 12, top)))
        return { width, height, clear }
    })
    assert.ok(box.width >= 24 && box.height >= 24 && box.clear, `${control} ${JSON.stringify(box)}`)
}

async function checkBoxes(page, selector) {
    const inputs = await page.locator(selector).all()
    assert.ok(inputs.length, selector)
    for (const input of inputs) {
        const before = await input.isChecked()
        for (const expected of [!before, before]) {
            await target(input)
            const { x, y, width, height } = await input.boundingBox()
            assert.ok(width < 18)
            await page.mouse.click(x + width / 2 + 9, y + height / 2)
            assert.equal(await input.isChecked(), expected, `${page.url()} ${input}`)
        }
    }
    return inputs.length
}

async function verify(page, theme) {
    let boxes = 0, links = 0
    for (const [path, ready] of routes) {
        await page.goto(path)
        await page.locator(ready).first().waitFor()
        await page.locator('html.' + theme).waitFor({ state: 'attached' })
        await page.evaluate(() => document.fonts.ready)
        if (path === processing) await page.getByRole('checkbox', { name: 'Auto-refresh:' }).waitFor()
        if (path === edit) {
            await page.getByRole('heading', { name: 'Edit Video', exact: true }).waitFor()
            await page.getByText('Modify video details and settings').waitFor()
            await page.getByRole('button', { name: 'Back to Videos' }).waitFor()
        }
        await audit(page, path)
        if (!path.startsWith('/qa')) {
            const nav = page.locator('nav[aria-label="Current section"] a, nav[aria-label="Breadcrumb navigation"] a')
            assert.ok(await nav.count() >= (path === upload ? 4 : 1), path)
            for (const link of await nav.all()) {
                await target(link)
                links++
            }
        }
        if (path !== upload) boxes += await checkBoxes(page, 'input[type=checkbox]')
        if (path === '/users' || path === '/qa') {
            await page.getByRole('button', { name: 'Filters', exact: true }).click()
            const filters = 'label input[type=checkbox]:not(table *)'
            await page.locator(filters).first().waitFor()
            await audit(page, path)
            boxes += await checkBoxes(page, filters)
        }
    }
    console.log(`PASS ${page.context().browser().browserType().name()} ${theme} ${page.viewportSize().width}: axe, ${links} links, ${boxes} checkbox targets`)
}

try {
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            for (const theme of ['light', 'dark']) {
                for (const viewport of [{ width: 375, height: 812 }, { width: 1280, height: 800 }]) {
                    const page = await openPage(browser, (await mf.ready).origin, viewport, theme)
                    try { await verify(page, theme) } finally { await page.close() }
                }
            }
        } finally { await browser.close() }
    }
} finally { await mf.dispose() }
