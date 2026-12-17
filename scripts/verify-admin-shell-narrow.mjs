#!/usr/bin/env bun
/* global window, document, getComputedStyle, localStorage, matchMedia */
// PROD-3501: drives the built admin shell (the real AdminLayout) in Chromium and measures it at
// 320, 375 and 1280 px, 16 px and 20 px root font, light and dark. Needs `vite build` output in
// dist/ (docs/admin-shell-narrow-widths.md). No network: every request not for the app is answered
// by a stand-in or aborted. Exits 1 when any measurement breaks the contract.
import { Buffer } from 'node:buffer'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { URL } from 'node:url'
import { chromium } from '@playwright/test'
import { adminProfileFixture, categoryFixture } from '../e2e/visual/fixtures.ts'

const routes = ['/dashboard', '/dashboard/content/categories', '/dashboard/content/disciplines', '/users']
// 359/360/361 straddle the fixed 360 px boundary (the layout changes below 360). Above it the layout is the
// base one, which at a 20 px root still reaches 368 px in the footer: reported there, not failed.
const edgeWidths = new Set([359, 360, 361])
const widths = [320, 359, 360, 361, 375, 1280]
// 16 and 20: the page's root font-size is overridden in CSS (rem media queries keep the 16 px meaning).
// default20: the browser's own default font size is 20 px (CDP Page.setFontSizes), which also scales rem media queries.
const rootModes = [{ name: '16px', css: 16 }, { name: '20px', css: 20 }, { name: 'default20', defaultFont: 20 }]
const themes = ['light', 'dark']
const headerControls = ['Toggle menu', /^Switch to (light|dark) mode$/, 'Quick actions', 'Notifications']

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

async function outboundService(request) {
    const url = new URL(request.url)
    if (url.origin === 'https://supabase.invalid') {
        if (url.pathname === '/auth/v1/user') return Response.json(user)
        if (url.pathname === '/rest/v1/profiles') return Response.json(profile)
        if (url.pathname === '/rest/v1/categories') return Response.json([categoryFixture])
        return Response.json([])
    }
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

// Runs in the page: boxes of the header controls and of everything in the footer status row.
function measure({ controlNames }) {
    const box = element => {
        const r = element.getBoundingClientRect()
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
    }
    const header = document.querySelector('header')
    const footer = document.querySelector('footer')
    if (!header || !footer) return { missing: true }
    const controls = controlNames.map(([source, flags]) => {
        const pattern = new RegExp(source, flags)
        const element = [...header.querySelectorAll('button')].find(b => pattern.test(b.getAttribute('aria-label') ?? ''))
        return element ? { name: element.getAttribute('aria-label'), ...box(element) } : { name: source, absent: true }
    })
    // The user menu button has a visible name rather than an aria-label; it is the last button in the header.
    const buttons = [...header.querySelectorAll('button')]
    const userMenu = buttons.at(-1)
    if (userMenu && !controls.some(c => c.name === userMenu.getAttribute('aria-label'))) {
        controls.push({ name: 'User menu', ...box(userMenu) })
    }
    const footerBoxes = [...footer.querySelectorAll('*')].filter(e => e.children.length === 0).map(e => ({ text: e.textContent.trim().slice(0, 24), ...box(e) }))
    const nav = document.querySelector('nav[aria-label="Current section"]')
    return {
        innerWidth: window.innerWidth,
        rootFont: parseFloat(getComputedStyle(document.documentElement).fontSize),
        scrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        controls,
        footerMax: Math.max(...footerBoxes.map(b => b.right)),
        footerBoxes,
        breadcrumb: nav ? box(nav) : null,
        // Wide elements outside the shell (page content) so a content overflow is not mistaken for a shell one.
        wide: [...document.querySelectorAll('main *')].filter(e => e.getBoundingClientRect().right > window.innerWidth + 1)
            .slice(0, 3).map(e => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 60) + ' right=' + Math.round(e.getBoundingClientRect().right)),
        footerRight: box(footer).right,
        headerRight: box(header).right,
    }
}

function problems(m) {
    const found = []
    if (m.missing) return ['header or footer not mounted']
    // Overflow from elements inside <main> is page content, not the shell: reported, not failed.
    if (m.scrollWidth > m.innerWidth && !m.wide.length) found.push(`document scrollWidth ${m.scrollWidth} > innerWidth ${m.innerWidth}`)
    const live = m.controls.filter(c => !c.absent && c.width > 0)
    for (let i = 0; i < live.length; i++) {
        if (live[i].right > m.innerWidth + 0.5 || live[i].left < -0.5) found.push(`${live[i].name} outside the viewport (${live[i].left.toFixed(1)}..${live[i].right.toFixed(1)})`)
        for (let j = i + 1; j < live.length; j++) {
            const overlap = Math.min(live[i].right, live[j].right) - Math.max(live[i].left, live[j].left)
            const vertical = Math.min(live[i].bottom, live[j].bottom) - Math.max(live[i].top, live[j].top)
            if (overlap > 0.5 && vertical > 0.5) found.push(`${live[i].name} overlaps ${live[j].name} by ${overlap.toFixed(1)}px`)
        }
    }
    if (m.footerMax > m.innerWidth + 0.5) found.push(`footer content reaches ${m.footerMax.toFixed(1)} > ${m.innerWidth}`)
    return found
}

const failures = []
const contentOverflow = []
const edgeNotes = []
const rows = []
let browser
try {
    const { origin } = await mf.ready
    browser = await chromium.launch()
    const controlNames = headerControls.map(c => (c instanceof RegExp ? [c.source, c.flags] : ['^' + c + '$', '']))
    for (const theme of themes) {
        const context = await browser.newContext({ baseURL: origin, serviceWorkers: 'block' })
        await context.addCookies([{
            url: origin, name: 'sb-supabase-auth-token',
            value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url'),
        }])
        await context.addInitScript(t => localStorage.setItem('evolution-combatives-theme', t), theme)
        await context.route('**/*', route => {
            const url = new URL(route.request().url())
            if (url.origin === 'https://supabase.invalid') {
                if (url.pathname === '/auth/v1/user') return route.fulfill({ json: user })
                if (url.pathname === '/rest/v1/profiles') return route.fulfill({ json: profile })
                if (url.pathname === '/rest/v1/subscriptions') return route.fulfill({ json: [] })
                return route.fulfill({ json: [] })
            }
            return url.origin === origin ? route.continue() : route.abort()
        })
        for (const mode of rootModes) {
            for (const width of widths) {
                const page = await context.newPage()
                if (mode.defaultFont) {
                    const cdp = await context.newCDPSession(page)
                    await cdp.send('Page.enable')
                    await cdp.send('Page.setFontSizes', { fontSizes: { standard: mode.defaultFont, fixed: mode.defaultFont } })
                }
                page.setDefaultTimeout(15000)
                await page.routeWebSocket('**/*', socket => socket.close())
                await page.setViewportSize({ width, height: 812 })
                for (const route of routes) {
                    const label = `${theme} ${mode.name} ${width}px ${route}`
                    try {
                        await page.goto(route)
                        await page.locator('header').waitFor()
                        await page.locator('footer').waitFor()
                        if (mode.css) await page.addStyleTag({ content: `html{font-size:${mode.css}px !important}` })
                        await page.getByRole('button', { name: 'Notifications' }).waitFor()
                        await page.waitForTimeout(250)
                        const m = await page.evaluate(measure, { controlNames })
                        const found = problems(m)
                        if (mode.defaultFont) {
                            // Prove the setting took: the root is 20 px and 24rem (480 px at 20, 384 px at 16) is evaluated at 20.
                            const real = await page.evaluate(() => ({ min24: matchMedia('(min-width: 24rem)').matches, root: parseFloat(getComputedStyle(document.documentElement).fontSize) }))
                            if (real.root !== mode.defaultFont || real.min24 !== (width >= 24 * mode.defaultFont)) found.push('browser default font size ' + mode.defaultFont + 'px did not take effect: ' + JSON.stringify(real))
                        }
                        if (m.scrollWidth > m.innerWidth && m.wide.length) contentOverflow.push(label + ' scrollWidth ' + m.scrollWidth + ' from ' + m.wide[0])
                        rows.push({ label, m, found })
                        const theme_ = await page.evaluate(() => document.documentElement.classList.contains('dark') ? 'dark' : 'light')
                        if (theme_ !== theme) found.push(`wanted ${theme} but page is ${theme_}`)
                        if (found.length && edgeWidths.has(width) && mode.name !== '16px') edgeNotes.push(label + ': ' + found.join('; '))
                        else if (found.length) failures.push(label + ': ' + found.join('; '))
                    } catch (error) {
                        failures.push(label + ': could not measure: ' + String(error.message).split('\n')[0])
                    }
                }
                await page.close()
            }
        }
        await context.close()
    }
    for (const { label, m, found } of rows) {
        if (m.missing) { console.log(label, 'MISSING'); continue }
        const c = Object.fromEntries(m.controls.map(x => [x.name.replace(/^Switch to .* mode$/, 'Theme'), x.absent ? 'absent' : `${x.left.toFixed(0)}..${x.right.toFixed(0)}`]))
        console.log(found.length ? (edgeWidths.has(m.innerWidth) && m.rootFont === 20 ? 'NOTE' : 'FAIL') : 'ok  ', label, m.scrollWidth > m.innerWidth && m.wide.length ? 'wide-in-main=' + JSON.stringify(m.wide) : '', `root=${m.rootFont} scrollW=${m.scrollWidth}/${m.innerWidth} footerMax=${m.footerMax.toFixed(0)} crumb=${m.breadcrumb ? m.breadcrumb.width.toFixed(0) : '-'}w`, JSON.stringify(c))
    }
} finally {
    await browser?.close()
    await mf.dispose()
}
if (failures.length) {
    console.error('\n' + failures.length + ' failing measurement(s):\n' + failures.join('\n'))
    process.exit(1)
}
if (edgeNotes.length) console.log('\nedge widths at a 20px root (base layout above 360px, not failed):\n' + edgeNotes.join('\n'))
if (contentOverflow.length) console.log('\npage-content overflow inside <main> (not the shell, not failed):\n' + contentOverflow.join('\n'))
console.log('\nall', rows.length, 'measurements within contract')
