/* global URL, Response, fetch, window, localStorage, document, getComputedStyle */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium, expect, webkit } from '@playwright/test'
import { FIXTURE_IDS, adminProfileFixture } from '../e2e/visual/fixtures.ts'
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

async function fixture(browser, theme, viewport, signedIn) {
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
            if (url.pathname === '/auth/v1/signup') return route.fulfill({ json: { ...user, identities: [] } })
            if (signedIn && url.pathname === '/auth/v1/user') return route.fulfill({ json: user })
            return route.fulfill({ status: 400, json: { error: 'invalid_grant' } })
        }
        if (url.origin !== origin || route.request().method() !== 'GET') return route.abort()
        const path = url.pathname + url.search
        const response = await fetch(local + path, { redirect: 'manual', headers: {
            'MF-Original-URL': 'https://evolutioncombatives.com' + path,
            cookie: signedIn ? cookie.name + '=' + cookie.value : '',
        } })
        const headers = Object.fromEntries(response.headers)
        delete headers['content-encoding']
        delete headers['content-length']
        return route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) })
    })
    await installVisualMocks(page)
    return page
}

async function visit(page, path) {
    await page.goto(origin + path)
    await page.locator('html[data-hydrated]').waitFor()
    await page.waitForFunction(() => document.documentElement.classList.contains(localStorage.getItem('evolution-combatives-theme')))
}

async function axe(page, runOnly, selector) {
    const failures = await page.evaluate(async ({ runOnly, selector }) => {
        const result = await window.axe.run(selector || document, { runOnly })
        return result.violations.flatMap(rule => rule.nodes.map(node => [rule.id, node.target, node.failureSummary]))
    }, { runOnly, selector })
    assert.deepEqual(failures, [], page.url() + ' ' + JSON.stringify(failures))
}

// Canvas resolves color-mix and wide-gamut computed colors into sRGB in both engines.
async function contrast(text, surface, threshold = 4.5) {
    await text.first().waitFor()
    const ratios = await text.evaluateAll((nodes, surface) => {
        const ctx = document.createElement('canvas').getContext('2d')
        const luminance = color => {
            ctx.fillStyle = color
            ctx.fillRect(0, 0, 1, 1)
            const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, n => n / 255)
                .map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
            return 0.2126 * r + 0.7152 * g + 0.0722 * b
        }
        return nodes.map(node => {
            const bg = node.closest(surface)
            for (let el = node; el !== bg; el = el.parentElement) {
                if (getComputedStyle(el).opacity !== '1') throw Error('Translucent text: ' + node.textContent)
            }
            const a = luminance(getComputedStyle(bg).backgroundColor)
            const b = luminance(getComputedStyle(node).color)
            return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
        })
    }, surface)
    assert.ok(ratios.length && Math.min(...ratios) >= threshold, surface + ' contrast ' + ratios)
    return Math.min(...ratios).toFixed(2)
}

async function admin(page, theme) {
    await visit(page, '/dashboard')
    const skip = page.getByRole('link', { name: 'Skip to main content' })
    await expect(skip).toHaveAttribute('href', '#main-content')
    assert.ok((await skip.boundingBox()).width < 24)
    await page.keyboard.press('Tab')
    await expect(skip).toBeFocused()
    assert.ok((await skip.boundingBox()).width >= 24)
    await page.keyboard.press('Enter')
    await expect(page.locator('main#main-content')).toBeFocused()
    await axe(page, ['landmark-unique', 'landmark-one-main'])
    const primary = page.getByRole('button', { name: /^Upload (Video|& Manage Videos)/ })
    const subtitles = primary.locator('.text-left > .text-sm')
    await expect(subtitles).toHaveCount(2)
    const actions = await contrast(subtitles, 'button', 4.6)
    await axe(page, ['color-contrast'], 'main button .text-left')

    await visit(page, '/dashboard/content/videos/upload')
    const list = page.locator('nav[aria-label="Breadcrumb navigation"] ol')
    await list.locator('a').first().waitFor()
    const labels = await page.locator('nav').evaluateAll(navs => navs.map(nav => nav.getAttribute('aria-label')))
    assert.ok(labels.every(Boolean) && new Set(labels).size === labels.length)
    assert.ok(await list.evaluate(ol => Array.from(ol.children).every(el => el.tagName === 'LI')))
    await axe(page, ['list', 'landmark-unique'])

    await visit(page, '/users')
    const avatar = 'div.rounded-full[aria-label]'
    const minimum = theme === 'light' ? 7 : 4.5
    const initials = await contrast(page.locator(avatar + ' > span.leading-none'), avatar, minimum)
    await axe(page, ['color-contrast'], avatar)
    // Q&A supplies only alt text. Check the inherited color pair without inventing visible initials.
    for (const path of ['/qa', '/qa/' + FIXTURE_IDS.question]) {
        await visit(page, path)
        await contrast(page.locator(avatar), avatar, minimum)
        await axe(page, ['color-contrast'], avatar)
    }
    return { actions, initials }
}

async function main(page, name) {
    const region = page.locator('main#main-content')
    await region.getByRole('heading', { name, exact: true }).waitFor()
    await expect(page.getByRole('main')).toHaveCount(1)
    await axe(page, ['landmark-one-main'])
}

async function submitPassword(page) {
    for (const name of ['password', 'confirmPassword']) await page.locator(`input[name="${name}"]`).fill('SampleOnly123!')
    await page.locator('form button[type="submit"]').click()
}

async function recovery(page) {
    await visit(page, '/forgot-password')
    await main(page, 'Reset Password')
    await page.route('**/api/auth/forgot-password', route => route.fulfill({ status: 429, json: {} }), { times: 1 })
    await page.locator('input[name=email]').fill(user.email)
    const submit = page.locator('form button[type=submit]')
    await submit.click()
    await page.getByText(/Too many password reset requests/).waitFor()
    await main(page, 'Reset Password')
    await page.route('**/api/auth/forgot-password', route => route.fulfill({ json: {} }))
    await submit.click()
    await main(page, 'Check Your Email')
    await visit(page, '/reset-password')
    await main(page, 'Invalid Reset Link')
    const pending = Promise.withResolvers()
    await page.route('**/auth/v1/verify**', async route => {
        await pending.promise
        await route.fulfill({ status: 400, json: { error: 'expired' } })
    })
    try {
        await visit(page, '/reset-password?token_hash=expired&type=recovery')
        await page.locator('main#main-content').getByText('Validating reset link...').waitFor()
        await axe(page, ['landmark-one-main'])
    } finally { pending.resolve() }
    await main(page, 'Invalid Reset Link')
}

async function notification(page) {
    await visit(page, '/sign-up')
    await page.locator('input[name=fullName]').fill('Fixture Member')
    await page.locator('input[name=email]').fill(user.email)
    await submitPassword(page)
    const toast = '[data-sonner-toast][data-type=success]'
    const close = page.locator(toast + ' [data-close-button]')
    await close.waitFor()
    await expect(page.locator(toast)).toHaveAttribute('data-mounted', 'true')
    await close.evaluate(el => Promise.allSettled(el.closest('li').getAnimations({ subtree: true }).map(a => a.finished)))
    const box = await close.boundingBox()
    assert.ok(box.width >= 24 && box.height >= 24, JSON.stringify(box))
    const text = page.locator(toast).locator('[data-title], [data-description]')
    await expect(text).toHaveCount(2)
    const ratio = await contrast(text, toast)
    await axe(page, ['color-contrast', 'target-size'], toast)
    return { ratio, size: [box.width, box.height].map(n => n.toFixed(2)) }
}

try {
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            for (const viewport of [{ width: 375, height: 812 }, { width: 1280, height: 800 }]) {
                for (const theme of ['light', 'dark']) {
                    const page = await fixture(browser, theme, viewport, true)
                    const ratios = await admin(page, theme)
                    await visit(page, '/reset-password')
                    await main(page, 'Set New Password')
                    await submitPassword(page)
                    await main(page, 'Password Reset Successful')
                    await page.close()
                    const guest = await fixture(browser, theme, viewport, false)
                    await recovery(guest)
                    const toast = await notification(guest)
                    await guest.close()
                    console.log(engine.name(), viewport.width, theme, ratios, toast)
                }
            }
        } finally { await browser.close() }
    }
} finally { await mf.dispose() }
