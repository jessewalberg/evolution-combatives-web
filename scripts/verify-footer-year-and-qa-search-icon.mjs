#!/usr/bin/env bun
/* global document, localStorage, getComputedStyle -- these run inside page.evaluate in the browser */
// PROD-3561 / PROD-3633: drives the built routes in Chromium (docs/footer-year-and-qa-search-icon.md).
// Needs `vite build` output in dist/ made with the Supabase stand-ins. No network: every request
// not for the app is answered by a stand-in or aborted.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { URL } from 'node:url'
import { chromium } from '@playwright/test'
import { adminProfileFixture } from '../e2e/visual/fixtures.ts'

const require = createRequire(import.meta.url)
const dist = resolve('dist/server')
const user = { id: adminProfileFixture.id, email: 'admin@example.invalid', aud: 'authenticated', role: 'authenticated' }
const session = {
    access_token: 'standin', refresh_token: 'standin', token_type: 'bearer', user,
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
}
const profile = { ...adminProfileFixture, last_login_at: new Date().toISOString() }
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')
const { Response } = globalThis

const unhandled = []
async function outboundService(request) {
    const url = new URL(request.url)
    if (url.origin === 'https://supabase.invalid') {
        if (url.pathname === '/auth/v1/user') return Response.json(user)
        if (url.pathname === '/rest/v1/profiles') return Response.json(profile)
        if (url.pathname.startsWith('/rest/v1/') && request.method === 'GET') return Response.json([])
    }
    unhandled.push(request.method + ' ' + url.origin + url.pathname)
    return new Response(null, { status: 599 })
}
const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: 0, handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist, outboundService,
        modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: {
            ...workerOptions.bindings, SUPABASE_URL: 'https://supabase.invalid', SUPABASE_ANON_KEY: 'standin',
            SUPABASE_SERVICE_ROLE_KEY: 'standin', STRIPE_SECRET_KEY: 'sk_test_standin',
        },
    }],
}))

const hydration = /hydrat|did not match|text content does not match|Minified React error #(418|419|422|423|425)\b/i
const pageErrors = []
const hydrationMessages = []
const otherConsoleErrors = []

// opts: { admin, theme, viewport, rootPx, clock: { iso, timezoneId } }
async function openPage(browser, origin, path, opts = {}) {
    const context = await browser.newContext({
        baseURL: origin, serviceWorkers: 'block',
        viewport: opts.viewport ?? { width: 1280, height: 900 },
        colorScheme: opts.theme ?? 'light',
        timezoneId: opts.clock?.timezoneId,
    })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    const tag = path + (opts.theme ? ' ' + opts.theme : '') + (opts.viewport ? ' ' + opts.viewport.width : '')
    page.on('pageerror', error => pageErrors.push(tag + ': ' + error.message))
    page.on('console', message => {
        if (!['error', 'warning'].includes(message.type())) return
        const text = message.text()
        if (hydration.test(text)) hydrationMessages.push(tag + ': ' + text.slice(0, 300))
        else if (message.type() === 'error' && !/Failed to load resource/.test(text)) otherConsoleErrors.push(tag + ': ' + text.slice(0, 200))
    })
    if (opts.theme) await page.addInitScript(theme => localStorage.setItem('evolution-combatives-theme', theme), opts.theme)
    if (opts.clock) await page.clock.install({ time: new Date(opts.clock.iso) })
    if (opts.admin) {
        await context.addCookies([{
            url: origin, name: 'sb-supabase-auth-token',
            value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url'),
        }])
    }
    await page.routeWebSocket('**/*', socket => socket.close())
    await page.route('**/*', route => {
        const url = new URL(route.request().url())
        if (url.href === 'https://supabase.invalid/auth/v1/user') return route.fulfill({ json: user })
        // useAuth reads the profile and subscriptions from the browser; answer them like the Worker's stand-in.
        if (url.origin === 'https://supabase.invalid' && url.pathname === '/rest/v1/profiles') return route.fulfill({ json: profile })
        if (url.origin === 'https://supabase.invalid' && url.pathname === '/rest/v1/subscriptions') return route.fulfill({ json: [] })
        if (url.origin === 'https://supabase.invalid' && url.pathname.startsWith('/rest/v1/')) return route.fulfill({ json: [] })
        return url.origin === origin ? route.continue() : route.abort()
    })
    await page.goto(path)
    if (opts.rootPx) await page.addStyleTag({ content: 'html{font-size:' + opts.rootPx + 'px !important}' })
    return page
}

const year = new Date().getUTCFullYear()

async function footerCase(browser, origin, path, opts = {}, expectYear = year) {
    const page = await openPage(browser, origin, path, opts)
    const footer = page.locator('footer, p:has-text("Evolution Combatives. All rights reserved.")').getByText('©').first()
    try {
        await footer.waitFor()
    } catch (error) {
        console.error('FOOTER NOT FOUND', page.url(), '\nbody:', (await page.locator('body').innerText().catch(() => '(none)')).slice(0, 600),
            '\nunhandled:', [...new Set(unhandled)])
        throw error
    }
    // Wait for hydration: React puts its fiber key on the year's own element once it has attached.
    const span = footer.locator('span').first()
    await page.waitForFunction(el => Object.keys(el).some(k => k.startsWith('__reactFiber')), await span.elementHandle())
    const text = (await footer.innerText()).replace(/\s+/g, ' ').trim()
    assert.match(text, new RegExp('^© ' + expectYear + ' Evolution Combatives\\.'), path + ' footer: ' + text)
    assert.ok(!text.includes('2024'), path + ' footer still says 2024')
    console.log('PASS footer', path, opts.clock ? '(browser clock ' + opts.clock.iso + ' in ' + opts.clock.timezoneId + ')' : '', '→', JSON.stringify(text))
    await page.context().close()
}

const searchLabel = 'Search questions, answers, or users'
async function iconCase(browser, origin, theme, width, rootPx) {
    const label = theme + ' ' + width + 'px root ' + rootPx + 'px'
    const page = await openPage(browser, origin, '/qa', {
        admin: true, theme, viewport: { width, height: 900 }, rootPx,
    })
    const input = page.getByRole('textbox', { name: searchLabel, exact: true })
    await input.waitFor()
    await page.waitForFunction(theme => document.documentElement.classList.contains(theme), theme)
    // The magnifier is the first svg in the field's wrapper, whether it is a sibling of <Input> or inside it.
    const icon = input.locator('xpath=ancestor::div[contains(@class,"col-span-full")][1]').locator('svg').first()
    await icon.waitFor()
    await input.scrollIntoViewIfNeeded()
    const m = await page.evaluate(([name]) => {
        const input = document.querySelector('input[aria-label="' + name + '"]')
        const svg = input.closest('.col-span-full').querySelector('svg')
        const i = input.getBoundingClientRect(), s = svg.getBoundingClientRect()
        const cs = getComputedStyle(input), is = getComputedStyle(svg)
        const hit = document.elementFromPoint(s.x + s.width / 2, s.y + s.height / 2)
        return {
            input: { x: i.x, y: i.y, w: i.width, h: i.height, padLeft: parseFloat(cs.paddingLeft), bg: cs.backgroundColor },
            icon: { x: s.x, y: s.y, w: s.width, h: s.height, color: is.color, visibility: is.visibility },
            wrapperPointerEvents: getComputedStyle(svg.parentElement).pointerEvents,
            hitIsInput: hit === input,
        }
    }, [searchLabel])
    const { input: i, icon: s } = m
    assert.ok(s.w > 0 && s.h > 0, label + ' icon box is empty')
    assert.ok(s.x >= i.x && s.x + s.w <= i.x + i.w, label + ' icon is outside the field')
    assert.ok(s.x + s.w <= i.x + 1 + i.padLeft, label + ' icon (right ' + (s.x + s.w) + ') reaches the placeholder at ' + (i.x + 1 + i.padLeft))
    assert.ok(Math.abs(s.y + s.h / 2 - (i.y + i.h / 2)) <= 1, label + ' icon is not vertically centred: ' + JSON.stringify(m))
    assert.equal(m.icon.visibility, 'visible')
    assert.equal(m.hitIsInput, true, label + ' icon takes pointer events')
    // Visible: hiding the icon must change the pixels under it (a covered icon changes nothing).
    await input.evaluate(el => el.blur())
    const withIcon = await input.screenshot({ animations: 'disabled' })
    await icon.evaluate(el => { el.style.visibility = 'hidden' })
    const withoutIcon = await input.screenshot({ animations: 'disabled' })
    await icon.evaluate(el => { el.style.visibility = '' })
    assert.ok(!withIcon.equals(withoutIcon), label + ' icon paints no pixels (covered by the field)')
    // The field still works: a click on the icon's own spot focuses it and typing fills it.
    await page.mouse.click(s.x + s.w / 2, s.y + s.h / 2)
    assert.equal(await input.evaluate(el => el === document.activeElement), true, label + ' click on icon did not focus the field')
    await page.keyboard.type('retention')
    assert.equal(await input.inputValue(), 'retention')
    console.log('PASS qa search icon', label, '→ icon', JSON.stringify([s.x, s.y, s.w, s.h].map(Math.round)),
        'field', JSON.stringify([i.x, i.y, i.w, i.h].map(Math.round)), 'padLeft', i.padLeft, 'color', m.icon.color)
    await page.context().close()
}

let browser
try {
    const { origin } = await mf.ready
    browser = await chromium.launch()

    for (const path of ['/login', '/sign-up', '/forgot-password']) await footerCase(browser, origin, path)
    // /reset-password and /auth/confirm show their footer only after a real recovery or confirm link, so they are not driven here.
    // /qa is not inside AdminLayout; /dashboard and /users are, and share its footer.
    await footerCase(browser, origin, '/users', { admin: true })
    await footerCase(browser, origin, '/dashboard', { admin: true })
    // The browser's own clock and zone are 14h ahead near New Year; the year must still match the server's.
    await footerCase(browser, origin, '/login', { clock: { iso: year + '-12-31T23:30:00Z', timezoneId: 'Pacific/Kiritimati' } })

    for (const theme of ['light', 'dark']) {
        for (const width of [320, 1280]) {
            for (const rootPx of [16, 20]) await iconCase(browser, origin, theme, width, rootPx)
        }
    }

    assert.deepEqual(hydrationMessages, [], 'hydration warnings: ' + JSON.stringify(hydrationMessages))
    assert.deepEqual(pageErrors, [], 'uncaught page errors: ' + JSON.stringify(pageErrors))
    console.log('PASS no hydration warnings and no uncaught page errors in any case above')
    console.log('other console errors (not hydration):', JSON.stringify([...new Set(otherConsoleErrors)]))
    console.log('unhandled stand-in requests:', JSON.stringify([...new Set(unhandled)]))
} finally {
    await browser?.close()
    await mf.dispose()
}
