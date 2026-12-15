/* global URL, Response, fetch, document, window, getComputedStyle, localStorage */
import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Badge, AdminRoleBadge, SubscriptionBadge, UserStatusBadge, VideoStatusBadge } from '../src/components/ui/badge.tsx'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readdirSync } from 'node:fs'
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

async function preview(browser, theme) {
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } })
    await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
    await page.addInitScript(value => localStorage.setItem('evolution-combatives-theme', value), theme)
    await page.context().addCookies([{ name: 'sb-supabase-auth-token', value: cookie, url: origin }])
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
            cookie: `sb-supabase-auth-token=${cookie}`, accept: request.headers().accept ?? '*/*',
        } })
        const headers = Object.fromEntries(response.headers)
        delete headers['content-encoding']
        delete headers['content-length']
        return route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) })
    })
    await installVisualMocks(page)
    return page
}

const variants = ['default', 'primary', 'secondary', 'success', 'warning', 'error', 'info', 'gold']
const appearances = ['solid', 'soft', 'outline']
const wrappers = [
    [VideoStatusBadge, 'status', ['processing', 'ready', 'error', 'draft', 'uploaded', 'archived']],
    [UserStatusBadge, 'status', ['active', 'inactive', 'suspended', 'pending']],
    [AdminRoleBadge, 'role', ['super_admin', 'content_admin', 'support_admin', 'user']],
    [SubscriptionBadge, 'tier', ['none', 'tier1', 'tier2', 'tier3']],
]

// Render the actual components for combinations the route fixtures don't exercise.
function examples(theme) {
    const surfaces = theme === 'light' ? ['#fff', '#f8fafc'] : ['#0f172a', '#1e293b']
    return surfaces.map(background => renderToStaticMarkup(h('section', { style: { background, padding: 12 } },
        ...appearances.map(appearance => h('div', { style: { display: 'flex', gap: 10, padding: 4 } },
            ...variants.map(variant => h(Badge, { variant, appearance, 'data-case': [background, appearance, variant].join(' ') }, variant)))),
        ...wrappers.flatMap(([Component, key, values]) => values.map(value => h(Component, { [key]: value }))),
    ))).join('')
}

// Composite computed CSS colors over the actual ancestors, including transparent outlines.
// Let the browser convert CSS Color 4 (e.g. amber) to sRGB.
function measure(nodes) {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    function luminance(...colors) {
        ctx.clearRect(0, 0, 1, 1)
        for (const color of colors) {
            ctx.fillStyle = color
            ctx.fillRect(0, 0, 1, 1)
        }
        const [r, g, b, a] = Array.from(ctx.getImageData(0, 0, 1, 1).data, c => c / 255)
        if (a !== 1) throw new Error('Missing opaque surface')
        const linear = c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
        return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)
    }
    return nodes.map(node => {
        const style = getComputedStyle(node)
        const layers = []
        for (let el = node; el; el = el.parentElement) layers.unshift(getComputedStyle(el).backgroundColor)
        const gradient = style.backgroundImage !== 'none'
        const fills = gradient ? ['from', 'to'].map(end => style.getPropertyValue('--tw-gradient-' + end)) : ['transparent']
        const ratios = fills.map(fill => {
            if (!fill) throw new Error('Unknown gradient')
            const bg = luminance(...layers, fill)
            const fg = luminance(...layers, fill, style.color)
            return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05)
        })
        return { label: node.dataset.case || node.textContent.trim(), ratio: Math.min(...ratios), gradient }
    })
}

const selector = '[data-slot="badge"]'
const failures = []
async function audit(page, label, minimum) {
    const badges = page.locator(selector + ':visible')
    const results = await badges.evaluateAll(measure)
    assert.ok(results.length >= minimum, label + ' missing badges')
    if (label.endsWith('matrix')) {
        for (const { gradient, label } of results) {
            assert.equal(gradient, label.endsWith('solid gold') || label === 'T3', label)
        }
    }
    const axe = await page.evaluate(async css => {
        const report = await window.axe.run({ include: [css] }, { runOnly: ['color-contrast'] })
        return report.violations.flatMap(rule => rule.nodes.map(node => node.target))
    }, selector)
    const worst = results.sort((a, b) => a.ratio - b.ratio)[0]
    console.log(label, results.length, 'badges, min', worst.label, worst.ratio.toFixed(4), 'axe violations', axe.length)
    if (axe.length || worst.ratio < 4.5) failures.push({ label, axe, low: results.filter(r => r.ratio < 4.5) })
}

async function check(browser, theme) {
    const page = await preview(browser, theme)
    const engine = browser.browserType().name()
    const label = engine + ' ' + theme
    for (const path of ['/dashboard/content/processing', '/users/' + FIXTURE_IDS.regularUser]) {
        const processing = path.endsWith('processing')
        await page.goto(origin + path, { waitUntil: 'domcontentloaded' })
        await page.locator('html.' + theme + '[data-hydrated="true"]').waitFor({ state: 'attached' })
        await page.locator(selector).filter({ hasText: processing ? /^Processing$/ : /^Active$/ }).first().waitFor()
        await page.evaluate(() => document.fonts.ready)
        const soon = page.locator(selector).filter({ hasText: 'Soon' }).first()
        assert.deepEqual(await soon.evaluate(el => [getComputedStyle(el).color, getComputedStyle(el).backgroundColor]),
            ['rgb(254, 243, 199)', 'rgb(113, 63, 18)'], label + ' sidebar override')
        await page.waitForLoadState('networkidle')
        if (processing && engine === 'chromium' && process.env.BADGE_CAPTURE) {
            const queue = page.getByText('Queue Status', { exact: true }).locator('../..')
            await queue.screenshot({ path: process.env.BADGE_CAPTURE + '-' + theme + '.png', animations: 'disabled' })
        }
        await audit(page, label + ' ' + path, processing ? 5 : 2)
    }
    await page.evaluate(html => { document.body.innerHTML = html }, examples(theme))
    // Non-badge text utilities must still beat the unlayered `color: inherit` rule in app.css.
    const preserved = await page.evaluate(() => {
        const host = document.createElement('div')
        host.style.color = 'rgb(1, 2, 3)'
        host.innerHTML = ['p', 'span', 'div'].map(tag => `<${tag} class="text-muted-foreground">x</${tag}>`).join('')
            + '<i style="color: rgb(var(--muted-foreground))">x</i>'
        document.body.append(host)
        const [expected, ...colors] = [host.lastChild, ...host.children].map(el => getComputedStyle(el).color)
        host.remove()
        return { expected, colors: colors.slice(0, 3) }
    })
    assert.notEqual(preserved.expected, 'rgb(1, 2, 3)', label + ' probe')
    assert.deepEqual(preserved.colors, Array(3).fill(preserved.expected), label + ' non-badge .text-muted-foreground')
    const wrapperCount = wrappers.reduce((count, [, , values]) => count + values.length, 0)
    await audit(page, label + ' matrix', 2 * (variants.length * appearances.length + wrapperCount))
    for (const badge of await page.locator('[data-case]').all()) {
        await badge.hover()
        await badge.evaluate(el => Promise.allSettled(el.getAnimations().map(a => a.finished)))
        const [hover] = await badge.evaluateAll(measure)
        if (hover.ratio < 4.5) failures.push({ label, hover })
    }
    await page.close()
}

try {
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            for (const theme of ['light', 'dark']) await check(browser, theme)
        } finally {
            await browser.close()
        }
    }
    assert.equal(failures.length, 0, JSON.stringify(failures))
} finally {
    await mf.dispose()
}
