#!/usr/bin/env bun
/* global window, document, getComputedStyle, localStorage, matchMedia */
// PROD-3501: drives the built admin shell (the real AdminLayout) in Chromium and measures it at
// 320, 359-361, 375, 400 and 1280 px, 16 px and 20 px root font, light and dark. Needs `vite build` output in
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
// 359/360/361 straddle the fixed 360 px boundary (the narrow layout applies strictly below 360). From 360 up the
// layout is the base one, which at a 20 px root has a known footer overflow, accepted below (acceptedFooterOverflow).
// 400 is between 24rem at a 16 px root (384) and at a 20 px root (480), so it tells rem media-query scaling apart.
const widths = [320, 359, 360, 361, 375, 400, 1280]
// The only accepted failure, and nothing else: the pre-existing base footer at a 20 px root reaches 368 px, so at
// 360-367 px its content (and the document scroll it alone causes) overflows. Below 360 px the narrow layout must
// pass cleanly, at 16 px nothing is accepted, and every other failure at every width fails the script.
const acceptedFooterOverflow = { minWidth: 360, maxWidth: 367, root: 20, maxRight: 368.5 }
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

// Runs in the page: boxes of the header controls and of everything in the footer status row, plus how far the
// header, the footer and the content of <main> each reach once clipping is taken into account.
function measure({ controlNames }) {
    const box = element => {
        const r = element.getBoundingClientRect()
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
    }
    // Right edge of an element as far as the document can scroll to it: cut at the padding box of EVERY ancestor that
    // clips horizontally (overflow hidden/clip/auto/scroll), whatever its position or containing block, so a wide child
    // inside a clipped box does not count. That can only under-count page content, which makes the check stricter.
    // Fixed boxes (and anything inside one) never extend the document. `strict` is for shell boxes, where under-counting
    // would hide an overflow: an absolute shell box is not cut by its ancestors (it can escape a static clipping one).
    const visibleRight = (element, strict = false) => {
        const own = getComputedStyle(element)
        if (own.position === 'fixed') return 0
        let right = element.getBoundingClientRect().right
        const escapes = strict && own.position === 'absolute'
        for (let ancestor = element.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
            const style = getComputedStyle(ancestor)
            if (style.position === 'fixed') return 0
            if (!escapes && style.overflowX !== 'visible') right = Math.min(right, ancestor.getBoundingClientRect().left + ancestor.clientLeft + ancestor.clientWidth)
        }
        return right
    }
    const reach = elements => elements.reduce((max, e) => Math.max(max, visibleRight(e, true)), 0)
    const describe = (e, right) => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 60) + ' right=' + Math.round(right)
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
    const footerMax = Math.max(...footerBoxes.map(b => b.right))
    const nav = document.querySelector('nav[aria-label="Current section"]')
    // Page content: only elements in <main> that reach past the viewport after clipping (a clipped wide child is not content overflow).
    const content = [...document.querySelectorAll('main *')].map(e => ({ e, right: visibleRight(e) }))
    // The shell: the header and every other box in the page outside <main>'s content and outside the footer (measured on its own).
    const main = document.querySelector('main')
    const shell = [...document.body.querySelectorAll('*')].filter(e => !footer.contains(e) && !(main && e !== main && main.contains(e)))
        .map(e => ({ e, right: visibleRight(e, true) }))
    return {
        innerWidth: window.innerWidth,
        rootFont: parseFloat(getComputedStyle(document.documentElement).fontSize),
        scrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        controls,
        footerMax,
        footerBoxes,
        breadcrumb: nav ? box(nav) : null,
        // Unclipped elements in <main> past the viewport (page content), so a content overflow is not mistaken for a shell one.
        wide: content.filter(c => c.right > window.innerWidth + 1)
            .slice(0, 3).map(c => describe(c.e, c.right)),
        contentReach: content.reduce((max, c) => Math.max(max, c.right), 0),
        shellReach: shell.reduce((max, c) => Math.max(max, c.right), 0),
        shellWidest: shell.filter(c => c.right > window.innerWidth + 0.5).sort((x, y) => y.right - x.right).slice(0, 2).map(c => describe(c.e, c.right)),
        // The footer with every box inside it, clipped the same way; it also keeps its leaf-text reach.
        footerReach: Math.max(footerMax, reach([footer, ...footer.querySelectorAll('*')])),
    }
}

// Returns { found, accepted }: `found` fails the script, `accepted` is only the footer overflow described at
// acceptedFooterOverflow (it stays visible as a note).
function problems(m) {
    const found = []
    const accepted = []
    if (m.missing) return { found: ['header or footer not mounted'], accepted }
    const a = acceptedFooterOverflow
    const inAcceptedWindow = m.innerWidth >= a.minWidth && m.innerWidth <= a.maxWidth && m.rootFont === a.root && m.footerReach <= a.maxRight
    if (m.shellReach > m.innerWidth + 0.5) found.push(`shell (header or other box outside <main>) extends to ${m.shellReach.toFixed(1)} > ${m.innerWidth}: ${m.shellWidest.join(', ')}`)
    // Attribute the document scroll before excusing it. Unclipped page content in <main> may explain it (reported
    // separately, not failed), and so may the accepted footer overflow; a document wider than both is the shell's.
    if (m.scrollWidth > m.innerWidth) {
        const content = Math.ceil(m.contentReach)
        const footer = inAcceptedWindow ? Math.ceil(m.footerReach) : 0
        if (m.scrollWidth > Math.max(content, footer)) found.push(`document scrollWidth ${m.scrollWidth} > innerWidth ${m.innerWidth}, past page content (${content}) and the accepted footer (${footer})`)
        else if (m.scrollWidth > content) accepted.push(`document scrollWidth ${m.scrollWidth} > innerWidth ${m.innerWidth}`)
    }
    const live = m.controls.filter(c => !c.absent && c.width > 0)
    for (let i = 0; i < live.length; i++) {
        if (live[i].right > m.innerWidth + 0.5 || live[i].left < -0.5) found.push(`${live[i].name} outside the viewport (${live[i].left.toFixed(1)}..${live[i].right.toFixed(1)})`)
        for (let j = i + 1; j < live.length; j++) {
            const overlap = Math.min(live[i].right, live[j].right) - Math.max(live[i].left, live[j].left)
            const vertical = Math.min(live[i].bottom, live[j].bottom) - Math.max(live[i].top, live[j].top)
            if (overlap > 0.5 && vertical > 0.5) found.push(`${live[i].name} overlaps ${live[j].name} by ${overlap.toFixed(1)}px`)
        }
    }
    if (m.footerReach > m.innerWidth + 0.5) {
        const target = inAcceptedWindow ? accepted : found
        target.push(`footer content reaches ${m.footerReach.toFixed(1)} > ${m.innerWidth}`)
    }
    return { found, accepted }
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
                        const { found, accepted } = problems(m)
                        if (mode.defaultFont) {
                            // Prove the setting took: the root is 20 px and 24rem (480 px at 20, 384 px at 16) is evaluated at 20.
                            const real = await page.evaluate(() => ({ min24: matchMedia('(min-width: 24rem)').matches, root: parseFloat(getComputedStyle(document.documentElement).fontSize) }))
                            if (real.root !== mode.defaultFont || real.min24 !== (width >= 24 * mode.defaultFont)) found.push('browser default font size ' + mode.defaultFont + 'px did not take effect: ' + JSON.stringify(real))
                        }
                        if (m.scrollWidth > m.innerWidth && m.wide.length) contentOverflow.push(label + ' scrollWidth ' + m.scrollWidth + ' from ' + m.wide[0])
                        rows.push({ label, m, found, accepted })
                        const theme_ = await page.evaluate(() => document.documentElement.classList.contains('dark') ? 'dark' : 'light')
                        if (theme_ !== theme) found.push(`wanted ${theme} but page is ${theme_}`)
                        if (accepted.length) edgeNotes.push(label + ': ' + accepted.join('; '))
                        if (found.length) failures.push(label + ': ' + found.join('; '))
                    } catch (error) {
                        failures.push(label + ': could not measure: ' + String(error.message).split('\n')[0])
                    }
                }
                await page.close()
            }
        }
        await context.close()
    }
    for (const { label, m, found, accepted } of rows) {
        if (m.missing) { console.log(label, 'MISSING'); continue }
        const c = Object.fromEntries(m.controls.map(x => [x.name.replace(/^Switch to .* mode$/, 'Theme'), x.absent ? 'absent' : `${x.left.toFixed(0)}..${x.right.toFixed(0)}`]))
        console.log(found.length ? 'FAIL' : accepted.length ? 'NOTE' : 'ok  ', label, m.scrollWidth > m.innerWidth && m.wide.length ? 'wide-in-main=' + JSON.stringify(m.wide) : '', `root=${m.rootFont} scrollW=${m.scrollWidth}/${m.innerWidth} footerMax=${m.footerMax.toFixed(0)} crumb=${m.breadcrumb ? m.breadcrumb.width.toFixed(0) : '-'}w`, JSON.stringify(c))
    }
} finally {
    await browser?.close()
    await mf.dispose()
}
if (failures.length) {
    console.error('\n' + failures.length + ' failing measurement(s):\n' + failures.join('\n'))
    process.exit(1)
}
if (edgeNotes.length) console.log('\naccepted pre-existing footer overflow (base layout, 20px root, 360-367px; not failed):\n' + edgeNotes.join('\n'))
if (contentOverflow.length) console.log('\npage-content overflow inside <main> (not the shell, not failed):\n' + contentOverflow.join('\n'))
console.log('\nall', rows.length, 'measurements within contract')
