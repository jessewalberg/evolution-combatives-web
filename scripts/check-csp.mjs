/* global URL, Response, fetch, document, window, DOMParser, performance, requestAnimationFrame */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium, webkit } from '@playwright/test'
import { FIXTURE_IDS, adminProfileFixture } from '../e2e/visual/fixtures.ts'
import { installVisualMocks } from '../e2e/visual/helpers/mock-api.ts'

const require = createRequire(import.meta.url)
const dist = resolve('dist/server')
const origin = 'https://app.invalid'
const user = { id: FIXTURE_IDS.adminUser, email: 'admin@example.invalid', aud: 'authenticated', role: 'authenticated',
    app_metadata: {}, user_metadata: {}, identities: [{ provider: 'email' }] }
const session = { access_token: 'standin', token_type: 'bearer', refresh_token: 'standin', user,
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 }
const cookie = 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url')
const profile = { ...adminProfileFixture, last_login_at: new Date().toISOString(), last_activity_at: new Date().toISOString() }

const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')
const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: 0, handleStructuredLogs: () => {},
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

const nonces = new Set()
function checkHeaders(headers) {
    const policy = headers['content-security-policy']
    const nonce = policy?.match(/'nonce-([a-f0-9]{32})'/)?.[1]
    assert.ok(nonce && !nonces.has(nonce), 'missing or reused nonce')
    nonces.add(nonce)
    assert.equal(policy, [
        "default-src 'self'", `script-src 'self' 'nonce-${nonce}'`,
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", "font-src 'self' https://fonts.gstatic.com",
        "img-src 'self' data: https: blob:", "media-src 'self' https: blob:", "connect-src 'self' https: wss:",
        "frame-src 'self' https://*.cloudflarestream.com https://iframe.videodelivery.net",
        "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'",
    ].join('; '))
    assert.equal(headers['permissions-policy'], 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=()')
    assert.equal(headers['x-xss-protection'], undefined)
    assert.equal(headers['strict-transport-security'], 'max-age=31536000; includeSubDomains; preload')
    assert.equal(headers['x-frame-options'], 'DENY')
    assert.equal(headers['x-content-type-options'], 'nosniff')
    assert.equal(headers['referrer-policy'], 'strict-origin-when-cross-origin')
    return nonce
}

async function checkPasswordToggle(page, field, label) {
    const input = page.locator(`input[name="${field}"]`)
    assert.equal(await input.getAttribute('type'), 'password')
    for (const [action, type] of [['Show', 'text'], ['Hide', 'password']]) {
        await page.getByRole('button', { name: `${action} ${label}`, exact: true }).click()
        assert.equal(await input.getAttribute('type'), type)
    }
    await page.getByRole('button', { name: `Show ${label}`, exact: true }).waitFor()
}

async function checkAuthPage(page, path) {
    // A build with a dummy key exercises the same footer button as production.
    await page.locator('button[data-consent-mode]').waitFor()
    await page.waitForLoadState('networkidle')
    await page.evaluate(async () => {
        await document.fonts.ready
        // Hydration switches the theme and the text colours fade for 0.2 s. Waiting on one list of running fades can
        // end before the fades do (a fade restarted by the next frame settles as cancelled), and under load axe then
        // measured the Forgot password link mid-fade at 2.53:1 (#78's review). Measure only once two frames in a row
        // have nothing running.
        const deadline = performance.now() + 5000
        for (let quiet = 0; quiet < 2;) {
            await new Promise(resolve => requestAnimationFrame(resolve))
            quiet = document.getAnimations().length ? 0 : quiet + 1
            if (performance.now() > deadline) throw new Error('animations still running after 5 s')
        }
    })
    if (path === '/login' && process.env.CSP_CAPTURE && page.context().browser().browserType() === chromium) {
        await page.screenshot({ path: process.env.CSP_CAPTURE, fullPage: true })
    }
    await page.evaluate(readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8'))
    const findings = await page.evaluate(async () => (await window.axe.run()).violations
        .map(({ id, impact, nodes }) => ({ id, impact, targets: nodes.map(node => node.target) })))
    assert.deepEqual(findings.filter(v => ['critical', 'serious'].includes(v.impact)), [], 'axe on ' + path)
    console.log('axe', path, findings)
    assert.equal(await page.getByRole('main').count(), 1)
    await checkPasswordToggle(page, 'password', 'password')
    if (path === '/sign-up') await checkPasswordToggle(page, 'confirmPassword', 'confirmation password')
}

async function visit(browser, path, signedIn) {
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('console', message => {
        if (/content[- ]security[- ]policy|violates.*directive|\bCSP\b/i.test(message.text())) errors.push(message.text())
    })
    await page.exposeFunction('recordViolation', directive => errors.push(directive))
    await page.addInitScript(() => document.addEventListener('securitypolicyviolation', e => window.recordViolation(e.effectiveDirective)))
    if (signedIn) await page.context().addCookies([{ name: 'sb-supabase-auth-token', value: cookie, url: origin }])
    await page.routeWebSocket('**/*', socket => socket.close())
    const local = (await mf.ready).origin
    await page.route('**/*', async route => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin === 'https://supabase.invalid' && url.pathname === '/auth/v1/user')
            return route.fulfill({ json: user })
        if (url.origin !== origin) return route.abort()
        if (url.pathname.startsWith('/ingest')) return route.fulfill({ json: { status: 'Ok' } })
        if (request.method() !== 'GET') return route.abort()
        // Only loopback receives a request. Supply the HTTPS host to workerd as metadata.
        const resource = url.pathname + url.search
        const response = await fetch(local + resource, { redirect: 'manual', headers: {
            'MF-Original-URL': 'https://evolutioncombatives.com' + resource,
            cookie: signedIn ? `sb-supabase-auth-token=${cookie}` : '', accept: request.headers().accept ?? '*/*',
        } })
        const headers = Object.fromEntries(response.headers)
        delete headers['content-encoding']
        delete headers['content-length']
        return route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) })
    })
    await installVisualMocks(page)
    const response = await page.goto(origin + path, { waitUntil: 'domcontentloaded', timeout: 30000 })
    assert.equal(response.status(), 200, path)
    assert.equal(response.url(), origin + path)
    const nonce = checkHeaders(await response.allHeaders())
    // Hydration removes some inline scripts. Parse the original document before checking the live DOM.
    const scripts = await page.evaluate(html => Array.from(
        new DOMParser().parseFromString(html, 'text/html').scripts, script => script.getAttribute('nonce')
    ), await response.text())
    assert.ok(scripts.length && scripts.every(value => value === nonce), path + ': rendered script missing or mismatched nonce')
    await page.locator('html[data-hydrated="true"]').waitFor({ state: 'attached' })
    if (path === '/login' || path === '/sign-up') await checkAuthPage(page, path)
    if (path === preview) await page.frameLocator('iframe').getByText('Video preview mocked').waitFor()
    if (path === detail) {
        await page.getByRole('button', { name: /Payments/i }).click()
        await page.getByRole('heading', { name: 'Payment History' }).waitFor()
    }
    const heading = headings.get(path)
    if (heading) await page.getByRole('heading', { name: heading, exact: true }).waitFor()
    else if (!signedIn && path !== '/login') await page.getByText('Open in the app').waitFor()
    await page.waitForLoadState('networkidle', { timeout: 15000 })
    assert.equal(page.url(), origin + path)
    assert.ok(await page.evaluate(expected => [...document.scripts].every(s => s.nonce === expected), nonce), path)
    assert.deepEqual(errors, [], path)
    await page.close()
    console.log('PASS', browser.browserType().name(), path, scripts.length, 'scripts, 0 CSP violations')
}

const preview = `/dashboard/content/videos/${FIXTURE_IDS.video}/preview`
const detail = `/users/${FIXTURE_IDS.regularUser}`
const success = '/subscription-success?tier=tier2&session_id=cs_test_visual_001'
const publicPages = ['/login', '/sign-up', '/forgot-password', '/reset-password', '/auth/confirm', success,
    ...['video', 'discipline', 'category', 'instructor'].map(kind => `/${kind}/${FIXTURE_IDS.video}`)]
const adminPages = ['/dashboard', '/users', '/dashboard/content/videos', preview, detail]
const headings = new Map([
    ['/sign-up', 'Create Account'], ['/forgot-password', 'Reset Password'], ['/reset-password', 'Invalid Reset Link'],
    ['/auth/confirm', 'Verification Failed'], [success, 'Subscription Activated!'],
    ['/dashboard', 'Dashboard Overview'], ['/users', 'User Management'], ['/dashboard/content/videos', 'Video Library'],
])

try {
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            for (const path of [...publicPages, ...adminPages]) await visit(browser, path, adminPages.includes(path))
        } finally {
            await browser.close()
        }
    }
} finally {
    await mf.dispose()
}
