/* global URL, Response, fetch, window, document, localStorage */
// Proves PROD-3302 (single <main>, 404 title, >=24x24 targets, zero nested <main> in AdminLayout)
// and PROD-3314 (CloudflareStreamError 503 preservation through updateVideoSettings & /api/qa-video-thumbnail).
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomInt } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import * as React from 'react'
import { renderToString } from 'react-dom/server'
import { Outlet, RouterProvider, createMemoryHistory, createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { chromium, webkit } from '@playwright/test'
import { adminProfileFixture } from '../e2e/visual/fixtures.ts'
import { installVisualMocks } from '../e2e/visual/helpers/mock-api.ts'
import AdminLayout from '../src/components/layout/admin-layout.tsx'
import { DefaultCatchBoundary } from '../src/components/router/DefaultCatchBoundary.tsx'
import { CloudflareStreamError, videoManagement } from '../src/services/cloudflare-stream.ts'

const require = createRequire(import.meta.url)
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const root = resolve(import.meta.dirname, '..')
const dist = resolve(root, 'dist/server')
const assetsDir = resolve(root, 'dist/client/assets')
const appCssFile = readdirSync(assetsDir).find((name) => /^app-.*\.css$/.test(name))
assert.ok(appCssFile, 'Expected built app-*.css in dist/client/assets; run `bun run build` first')
const appCssText = readFileSync(join(assetsDir, appCssFile), 'utf8')
const STREAM_VIDEO_ID = '0123456789abcdef0123456789abcdef'
const VIDEO_UUID = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b'
const EXPECTED_404_TITLE = 'Page not found — Evolution Combatives'
const EXPECTED_ADMIN_TITLE = 'Evolution Combatives Admin'

async function checkDirectStreamErrorCodes() {
    const keys = ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_CUSTOMER_SUBDOMAIN']
    const savedEnv = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
    const savedFetch = globalThis.fetch
    Object.assign(process.env, { CLOUDFLARE_ACCOUNT_ID: 'standin-account', CLOUDFLARE_API_TOKEN: 'standin-token', CLOUDFLARE_CUSTOMER_SUBDOMAIN: 'customer-standin.cloudflarestream.com' })
    try {
        const cases = [
            ['unsigned', () => Response.json({ success: true, errors: [], messages: [], result: { uid: STREAM_VIDEO_ID, requireSignedURLs: false } }), 503],
            ['stream-500', () => Response.json({ success: false, errors: [{ code: 10000, message: 'Stream error' }], messages: [] }, { status: 500 }), undefined],
            ['network', () => Promise.reject(new TypeError('network unreachable')), undefined],
        ]
        for (const [label, responder, expectedCode] of cases) {
            globalThis.fetch = async () => responder()
            await assert.rejects(() => videoManagement.updateVideoSettings(STREAM_VIDEO_ID, { requireSignedURLs: true }), (err) => {
                assert.ok(err instanceof CloudflareStreamError, `${label}: expected CloudflareStreamError`)
                assert.equal(err.code, expectedCode, `${label}: expected code ${expectedCode}, got ${err.code}`)
                if (label === 'unsigned') assert.ok(err.details instanceof CloudflareStreamError && err.details.code === 503)
                if (label === 'stream-500') assert.ok(err.details instanceof CloudflareStreamError && err.details.code === 500)
                return true
            })
        }
        console.log('PASS direct videoManagement.updateVideoSettings preserves 503 and leaves 500/network non-503')
    } finally {
        globalThis.fetch = savedFetch
        for (const [k, v] of Object.entries(savedEnv)) {
            if (v === undefined) delete process.env[k]
            else process.env[k] = v
        }
    }
}

async function renderCatchBoundaryHtml(mode) {
    const boom = () => { throw new Error('Simulated route failure') }
    const unreachable = () => React.createElement('div', null, 'unreachable')
    const rootRoute = createRootRoute({ errorComponent: DefaultCatchBoundary, component: () => React.createElement(Outlet) })
    let routeTree
    let initialEntry = '/'
    if (mode === 'standalone') {
        routeTree = rootRoute.addChildren([createRoute({ getParentRoute: () => rootRoute, path: '/', loader: boom, errorComponent: DefaultCatchBoundary, component: unreachable })])
    } else if (mode === 'nested-admin') {
        const dash = createRoute({
            getParentRoute: () => rootRoute, path: '/dashboard',
            component: () => React.createElement(AdminLayout, { userRole: 'super_admin', user: { name: 'Admin', email: 'admin@example.invalid', role: 'SUPER ADMIN' }, children: React.createElement(Outlet) }),
        })
        routeTree = rootRoute.addChildren([dash.addChildren([createRoute({ getParentRoute: () => dash, path: '/boom', loader: boom, errorComponent: DefaultCatchBoundary, component: unreachable })])])
        initialEntry = '/dashboard/boom'
    } else {
        routeTree = rootRoute.addChildren([createRoute({ getParentRoute: () => rootRoute, path: '/dashboard', loader: boom, errorComponent: DefaultCatchBoundary, component: unreachable })])
        initialEntry = '/dashboard'
    }
    const router = createRouter({ routeTree, history: createMemoryHistory({ initialEntries: [initialEntry] }), defaultErrorComponent: DefaultCatchBoundary })
    await router.load()
    const savedError = console.error
    console.error = () => {}
    try { return renderToString(React.createElement(RouterProvider, { router })) } finally { console.error = savedError }
}

const supabase = 'https://supabase.invalid'
const origin = 'https://app.invalid'
const user = { id: adminProfileFixture.id, email: 'admin@example.invalid', aud: 'authenticated', role: 'authenticated' }
const session = { user, access_token: 'standin', refresh_token: 'standin', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 }
const cookie = { name: 'sb-supabase-auth-token', value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url'), url: origin }
const profile = { ...adminProfileFixture, admin_role: 'super_admin', last_login_at: new Date().toISOString(), last_activity_at: new Date().toISOString() }

let streamMode = 'unsigned'
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const chunks = readdirSync(dist, { recursive: true }).filter((f) => /\.m?js$/.test(f) && f !== 'index.js')
const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: randomInt(25000, 55001), handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist,
        modules: ['index.js', ...chunks].map((f) => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: { ...workerOptions.bindings, SUPABASE_URL: supabase, SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin', CLOUDFLARE_ACCOUNT_ID: 'standin-account', CLOUDFLARE_API_TOKEN: 'standin-token', CLOUDFLARE_CUSTOMER_SUBDOMAIN: 'customer-standin.cloudflarestream.com' },
        outboundService(request) {
            const url = new URL(request.url)
            if (url.origin === supabase && url.pathname === '/auth/v1/user') return Response.json(user)
            if (url.origin === supabase && url.pathname === '/rest/v1/profiles') return Response.json(profile)
            if (url.origin === supabase && url.pathname === '/rest/v1/videos') return Response.json({ id: VIDEO_UUID, cloudflare_video_id: STREAM_VIDEO_ID })
            if (url.origin === 'https://api.cloudflare.com' && url.pathname.endsWith(`/stream/${STREAM_VIDEO_ID}`)) {
                if (streamMode === 'unsigned') return Response.json({ success: true, errors: [], messages: [], result: { uid: STREAM_VIDEO_ID, requireSignedURLs: false } })
                if (streamMode === 'upstream-500') return Response.json({ success: false, errors: [{ code: 10000, message: 'Internal error' }], messages: [] }, { status: 500 })
                return new Response('upstream connection refused', { status: 599 })
            }
            return new Response(null, { status: 599 })
        },
    }],
}))

async function checkQaVideoThumbnailRoute(localOrigin) {
    const headers = { cookie: `${cookie.name}=${cookie.value}`, 'MF-Original-URL': `https://evolutioncombatives.com/api/qa-video-thumbnail?videoId=${VIDEO_UUID}` }
    for (const [mode, expected] of [['unsigned', 503], ['upstream-500', 502], ['network-error', 502]]) {
        streamMode = mode
        const res = await fetch(`${localOrigin}/api/qa-video-thumbnail?videoId=${VIDEO_UUID}`, { headers })
        assert.equal(res.status, expected, `/api/qa-video-thumbnail ${mode}: expected ${expected}, got ${res.status}`)
        if (expected === 503) assert.equal(res.headers.get('cache-control'), 'private, no-store')
    }
    console.log('PASS /api/qa-video-thumbnail returns 503 on unsigned-playback refusal and 502 on Stream 500 / network error')
}

async function runAxeChecks(page, label) {
    const violations = await page.evaluate(async () => {
        const wcag = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] } })
        const rules = await window.axe.run(document, { runOnly: { type: 'rule', values: ['landmark-one-main', 'landmark-no-duplicate-main', 'region', 'color-contrast', 'document-title'] } })
        return [...wcag.violations, ...rules.violations].map((v) => ({ id: v.id, nodes: v.nodes.map((n) => [n.target, n.failureSummary]) }))
    })
    assert.deepEqual(violations, [], `${label} axe violations: ${JSON.stringify(violations)}`)
}

async function assertMinTargetSize(locator, label) {
    const box = await locator.boundingBox()
    assert.ok(box && box.width >= 24 && box.height >= 24, `${label}: target ${box?.width}x${box?.height} below 24x24`)
}

async function checkRawSsr404Title(localOrigin) {
    for (const [path, headers] of [['/category/ground-control', {}], ['/dashboard/does-not-exist', { cookie: `${cookie.name}=${cookie.value}`, 'MF-Original-URL': 'https://evolutioncombatives.com/dashboard/does-not-exist' }]]) {
        const res = await fetch(localOrigin + path, { headers })
        assert.equal(res.status, 404, `raw SSR ${path}: expected 404, got ${res.status}`)
        const titles = [...(await res.text()).matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi)].map((m) => m[1].trim())
        assert.deepEqual(titles, [EXPECTED_404_TITLE], `raw SSR ${path}: expected single 404 <title>, got ${JSON.stringify(titles)}`)
    }
    console.log('PASS raw SSR HTML emits single 404 <title> on /category/ground-control and /dashboard/does-not-exist')
}

async function checkNoJsChromium404Title(browser, localOrigin) {
    const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block' })
    try {
        const page = await context.newPage()
        await page.route('**/*', (r) => (new URL(r.request().url()).origin === localOrigin && r.request().method() === 'GET' ? r.continue() : r.abort()))
        assert.equal((await page.goto(localOrigin + '/category/ground-control'))?.status(), 404)
        assert.equal(await page.title(), EXPECTED_404_TITLE, 'no-JS Chromium /category/ground-control: unexpected title')
        assert.equal(await page.locator('head title').count(), 1, 'no-JS Chromium /category/ground-control: expected 1 <title>')
        console.log('PASS no-JS Chromium sees single 404 <title> on /category/ground-control')
    } finally { await context.close() }
}

async function checkBrowserFallbacks(browser, localOrigin, theme, catchHtml) {
    const newThemedPage = async () => {
        const p = await browser.newPage({ colorScheme: theme, viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' })
        p.setDefaultTimeout(10000)
        await p.addInitScript((v) => localStorage.setItem('evolution-combatives-theme', v), theme)
        await p.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
        return p
    }
    const page = await newThemedPage()
    await page.route('**/*', (r) => (new URL(r.request().url()).origin === localOrigin && r.request().method() === 'GET' ? r.continue() : r.abort()))
    for (const path of ['/category/ground-control', '/discipline/law-enforcement', '/instructor/test']) {
        const label = `${browser.browserType().name()} ${theme} ${path}`
        assert.equal((await page.goto(localOrigin + path))?.status(), 404, `${label}: expected HTTP 404`)
        await page.locator('html[data-hydrated="true"]').waitFor()
        await page.evaluate(() => document.fonts.ready)
        assert.equal(await page.locator('html').getAttribute('data-theme'), theme, `${label}: theme mismatch`)
        assert.equal(await page.locator('main').count(), 1, `${label}: expected 1 <main>`)
        assert.equal(await page.locator('main#main-content').count(), 1, `${label}: expected main#main-content`)
        assert.equal(await page.evaluate(() => document.querySelectorAll('main main').length), 0, `${label}: nested <main>`)
        assert.equal(await page.locator('head title').count(), 1, `${label}: expected 1 <title>`)
        assert.equal(await page.title(), EXPECTED_404_TITLE, `${label}: unexpected title`)
        await assertMinTargetSize(page.getByRole('link', { name: 'Back to home' }), `${label} Back to home`)
        await runAxeChecks(page, label)
        if (process.env.CAPTURE_SCREENSHOT_PATH && browser.browserType().name() === 'chromium' && theme === 'dark' && path === '/category/ground-control') {
            await page.locator('main#main-content').screenshot({ path: process.env.CAPTURE_SCREENSHOT_PATH })
        }
        if (path === '/category/ground-control') {
            await page.getByRole('link', { name: 'Back to home' }).click()
            await page.waitForURL((u) => u.pathname === '/dashboard' || u.pathname === '/login')
            await page.getByRole('heading', { name: 'Page not found' }).waitFor({ state: 'hidden' })
            assert.equal(await page.locator('head title').count(), 1, `${label} post-nav: expected 1 <title>`)
            assert.equal(await page.title(), EXPECTED_ADMIN_TITLE, `${label} post-nav: expected admin title`)
        }
    }
    for (const [mode, html, fullAxe] of [['standalone', catchHtml.standalone, true], ['dashboard-self-error', catchHtml.dashboardSelfError, true], ['nested-admin', catchHtml.nestedAdmin, false]]) {
        const label = `${browser.browserType().name()} ${theme} DefaultCatchBoundary(${mode})`
        const attrs = theme === 'dark' ? ' class="dark" data-theme="dark"' : ' data-theme="light"'
        await page.setContent(`<!doctype html><html lang="en"${attrs}><head><meta charset="utf-8"><title>Error — Evolution Combatives</title><style>${appCssText}</style></head><body class="font-sans">${html}</body></html>`)
        assert.equal(await page.locator('main').count(), 1, `${label}: expected 1 <main>`)
        assert.equal(await page.evaluate(() => document.querySelectorAll('main main').length), 0, `${label}: nested <main>`)
        await assertMinTargetSize(page.getByRole('button', { name: 'Try again' }), `${label} Try again`)
        await assertMinTargetSize(page.getByRole('link', { name: 'Back home' }), `${label} Back home`)
        if (fullAxe) await runAxeChecks(page, label)
        else {
            const nested = await page.evaluate(async () => {
                const l = await window.axe.run(document, { runOnly: { type: 'rule', values: ['landmark-one-main', 'landmark-no-duplicate-main'] } })
                const c = await window.axe.run(document.querySelector('main'), { runOnly: { type: 'rule', values: ['color-contrast'] } })
                return [...l.violations, ...c.violations].map((v) => v.id)
            })
            assert.deepEqual(nested, [], `${label} violations: ${JSON.stringify(nested)}`)
        }
    }
    await page.close()

    const adminPage = await newThemedPage()
    await adminPage.context().addCookies([cookie])
    await adminPage.routeWebSocket('**/*', (s) => s.close())
    await adminPage.route('**/*', async (route) => {
        const url = new URL(route.request().url())
        if (url.origin === supabase) return route.fulfill(url.pathname === '/auth/v1/user' ? { json: user } : { status: 400, json: { error: 'invalid_grant' } })
        if (url.origin !== origin || route.request().method() !== 'GET') return route.abort()
        const path = url.pathname + url.search
        const res = await fetch(localOrigin + path, { redirect: 'manual', headers: { 'MF-Original-URL': 'https://evolutioncombatives.com' + path, cookie: `${cookie.name}=${cookie.value}` } })
        const headers = Object.fromEntries(res.headers)
        delete headers['content-encoding']
        delete headers['content-length']
        return route.fulfill({ status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) })
    })
    await installVisualMocks(adminPage)
    await adminPage.route('**/rest/v1/profiles**', (r) => r.fulfill({ json: profile }))
    const adminLabel = `${browser.browserType().name()} ${theme} /dashboard/does-not-exist`
    await adminPage.goto(origin + '/dashboard/does-not-exist')
    await adminPage.getByRole('heading', { name: 'Page not found' }).waitFor()
    await adminPage.locator('html[data-hydrated="true"]').waitFor()
    assert.equal(await adminPage.locator('main').count(), 1, `${adminLabel}: expected 1 <main>`)
    assert.equal(await adminPage.evaluate(() => document.querySelectorAll('main main').length), 0, `${adminLabel}: nested <main>`)
    assert.equal(await adminPage.locator('head title').count(), 1, `${adminLabel}: expected 1 <title>`)
    assert.equal(await adminPage.title(), EXPECTED_404_TITLE, `${adminLabel}: expected 404 title`)
    const adminLandmarks = await adminPage.evaluate(async () => (await window.axe.run(document, { runOnly: { type: 'rule', values: ['landmark-one-main', 'landmark-no-duplicate-main'] } })).violations.map((v) => v.id))
    assert.deepEqual(adminLandmarks, [], `${adminLabel} violations: ${JSON.stringify(adminLandmarks)}`)
    await adminPage.getByRole('link', { name: 'Back to home' }).click()
    await adminPage.waitForURL(origin + '/dashboard')
    await adminPage.getByRole('heading', { name: 'Page not found' }).waitFor({ state: 'hidden' })
    assert.equal(await adminPage.locator('head title').count(), 1, `${adminLabel} post-nav: expected 1 <title>`)
    assert.equal(await adminPage.title(), EXPECTED_ADMIN_TITLE, `${adminLabel} post-nav: expected admin title`)
    await adminPage.close()
    console.log(`PASS ${browser.browserType().name()} ${theme}: 404 fallbacks, DefaultCatchBoundary standalone/nested, and admin nested 404`)
}

try {
    await checkDirectStreamErrorCodes()
    const catchHtml = { standalone: await renderCatchBoundaryHtml('standalone'), nestedAdmin: await renderCatchBoundaryHtml('nested-admin'), dashboardSelfError: await renderCatchBoundaryHtml('dashboard-self-error') }
    const { origin: localOrigin } = await mf.ready
    await checkQaVideoThumbnailRoute(localOrigin)
    await checkRawSsr404Title(localOrigin)
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            if (engine === chromium) await checkNoJsChromium404Title(browser, localOrigin)
            for (const theme of ['light', 'dark']) await checkBrowserFallbacks(browser, localOrigin, theme, catchHtml)
        } finally { await browser.close() }
    }
    console.log('ALL PASS')
} finally {
    await mf.dispose()
}
