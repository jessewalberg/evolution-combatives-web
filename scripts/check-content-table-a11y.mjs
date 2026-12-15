#!/usr/bin/env bun
/* global URL, Response, window */
// Run after the local preview build in docs/content-table-accessibility.md.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium, webkit } from '@playwright/test'
import { adminProfileFixture, categoryFixture, regularUserFixture, videoFixture } from '../e2e/visual/fixtures.ts'
import { installVisualMocks } from '../e2e/visual/helpers/mock-api.ts'

const require = createRequire(import.meta.url)
const dist = resolve('dist/server')
const user = { id: adminProfileFixture.id, email: 'admin@example.invalid', aud: 'authenticated', role: 'authenticated' }
const session = { access_token: 'standin', refresh_token: 'standin', token_type: 'bearer', user,
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 }
const profile = { ...adminProfileFixture, last_login_at: new Date().toISOString() }
const users = Array.from({ length: 21 }, (_, i) => ({
    ...regularUserFixture,
    id: `00000000-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`,
    full_name: i === 1 ? null : `Member ${i + 1}`,
    email: `row${i + 1}@example.invalid`,
    created_at: new Date(Date.UTC(2026, 0, 21 - i)).toISOString(),
}))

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

async function openPage(browser, origin) {
    const page = await browser.newPage({ baseURL: origin, serviceWorkers: 'block' })
    await page.context().addCookies([{ url: origin, name: 'sb-supabase-auth-token',
        value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url') }])
    await page.routeWebSocket('**/*', socket => socket.close())
    await page.route('**/*', route => {
        const url = new URL(route.request().url())
        if (url.href === 'https://supabase.invalid/auth/v1/user') return route.fulfill({ json: user })
        return url.origin === origin ? route.continue() : route.abort()
    })
    await installVisualMocks(page)
    await page.route('**/rest/v1/profiles**', route => {
        const params = new URL(route.request().url()).searchParams
        return params.has('id') ? route.fallback() : route.fulfill({ json: users })
    })
    await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
    return page
}

async function audit(root) {
    const failures = await root.evaluate(async element => {
        const { violations } = await window.axe.run(element, {
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
        })
        return violations.filter(v => ['button-name', 'select-name', 'label', 'frame-title'].includes(v.id))
            .map(v => [v.id, v.nodes.map(node => node.target)])
    })
    assert.deepEqual(failures, [], root.page().url())
}

const byName = (page, role, name) => page.getByRole(role, { name, exact: true })
async function checkContent(page) {
    const video = `videos/${videoFixture.id}`
    const pages = [
        ['videos', [
            ['checkbox', 'Select all videos'], ['checkbox', `Select ${videoFixture.title}`],
            ['button', 'Video actions'], ['textbox', 'Search videos'],
            ...['category', 'discipline', 'status', 'tier'].map(field => ['combobox', `Filter by ${field}`]),
        ]],
        ['videos/upload', [['button', 'Go back']]],
        [`${video}/edit`, [['combobox', 'Category'], ['combobox', 'Required Tier']]],
        [`${video}/preview`, []],
        ['categories', [['combobox', 'Filter by discipline'], ['button', `Reorder ${categoryFixture.name}`]]],
        ['processing', [['checkbox', 'Auto-refresh:'], ['combobox', 'Auto-refresh interval']]],
    ]
    for (const [path, controls] of pages) {
        await page.goto(`/dashboard/content/${path}`, { waitUntil: 'domcontentloaded' })
        for (const [role, name] of controls) await byName(page, role, name).waitFor()
        if (path.endsWith('/preview')) {
            await page.locator('iframe').waitFor()
            assert.equal(await page.locator('iframe').getAttribute('title'), `Video preview: ${videoFixture.title}`)
        }
        if (path === 'categories') {
            const handle = byName(page, 'button', `Reorder ${categoryFixture.name}`)
            assert.equal(await handle.getAttribute('tabindex'), '0')
            const box = await handle.boundingBox()
            assert.ok(box.width >= 24 && box.height >= 24)
        }
        await audit(page.locator('body'))
        console.log(`PASS ${path} names and axe`)
    }
}

async function checkUsers(page) {
    // Pause before navigation so even a slow machine clicks during the initial debounce window.
    const start = Date.now()
    await page.clock.install({ time: start })
    await page.clock.pauseAt(start + 60000)
    await page.goto('/users', { waitUntil: 'domcontentloaded' })
    const next = byName(page, 'button', 'Next')
    // Allow React Query's queued renders while advancing at most 200 ms before the click.
    for (let i = 0; i < 100 && !await next.isVisible(); i++) {
        await page.clock.runFor(2)
        await page.waitForTimeout(100)
    }
    assert.ok(await next.isVisible(), 'Expected two pages of synthetic users')
    const row = n => page.getByText(`row${n}@example.invalid`, { exact: true })
    await next.dispatchEvent('click')
    assert.ok(await page.evaluate(() => Date.now()) - (start + 60000) < 300, 'Page two click missed the mount window')
    await row(21).waitFor()
    await page.clock.runFor(301)
    assert.ok(await row(21).isVisible(), 'Mount reset page two')

    const search = byName(page, 'textbox', 'Search users by name, email, department')
    await search.fill('row3@')
    await page.clock.runFor(299)
    assert.ok(await row(21).isVisible(), 'Search reset page two early')
    await page.clock.runFor(1)
    await row(3).waitFor()
    assert.equal(await page.locator('tbody tr').count(), 1)
    await search.fill('')
    await page.clock.runFor(300)
    await row(1).waitFor()
    await byName(page, 'button', 'Filters').dispatchEvent('click')
    for (const label of ['Join date start', 'Join date end']) await page.getByLabel(label).waitFor()
    for (const name of ['Select all users', 'Select Member 1', 'Select row2@example.invalid'])
        await byName(page, 'checkbox', name).waitFor()
    // The two independent filters above UserTable belong to the directory route.
    await page.clock.resume()
    await audit(page.locator('table'))
    console.log('PASS users pagination, search debounce, date filters, selection names and axe')
}

try {
    const { origin } = await mf.ready
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            console.log(engine.name())
            await checkContent(await openPage(browser, origin))
            await checkUsers(await openPage(browser, origin))
        } finally {
            await browser.close()
        }
    }
} finally {
    await mf.dispose()
}
