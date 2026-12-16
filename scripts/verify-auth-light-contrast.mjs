#!/usr/bin/env bun
/* global URL, Response, window, localStorage, document, getComputedStyle, Image */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium, webkit } from '@playwright/test'
import { adminProfileFixture } from '../e2e/visual/fixtures.ts'

const require = createRequire(import.meta.url)
const dist = resolve('dist/server')
const supabase = 'https://supabase.invalid'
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
const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: randomInt(28000, 54001), handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist,
        modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: {
            ...workerOptions.bindings, SUPABASE_URL: supabase,
            SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin', STRIPE_SECRET_KEY: 'sk_test_standin',
        },
        async outboundService(request) {
            const url = new URL(request.url)
            if (url.origin === supabase) {
                if (url.pathname === '/auth/v1/user') return Response.json(user)
                if (url.pathname === '/rest/v1/profiles') return Response.json(profile)
            }
            return new Response(null, { status: 599 })
        },
    }],
}))

const VIEWPORTS = [
    [375, 812],
    [390, 844],
    [768, 1024],
    [1024, 768],
    [1280, 800],
    [1440, 900],
]

async function openPage(browser, origin, theme, authenticated) {
    const page = await browser.newPage({
        baseURL: origin,
        viewport: { width: 1280, height: 800 },
        colorScheme: theme,
        serviceWorkers: 'block',
    })
    if (authenticated) {
        await page.context().addCookies([{
            url: origin,
            name: 'sb-supabase-auth-token',
            value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url'),
        }])
    }
    await page.routeWebSocket('**/*', socket => socket.close())
    await page.route('**/*', route => {
        const url = new URL(route.request().url())
        if (url.origin === supabase) {
            if (authenticated && url.pathname === '/auth/v1/user') return route.fulfill({ json: user })
            if (authenticated && url.pathname === '/rest/v1/profiles') return route.fulfill({ json: profile })
            return route.fulfill({ status: 400, json: { error: 'invalid_grant' } })
        }
        return url.origin === origin ? route.continue() : route.abort()
    })
    page.setDefaultTimeout(10000)
    await page.addInitScript(t => localStorage.setItem('evolution-combatives-theme', t), theme)
    await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
    return page
}

async function sampleRenderedContrast(page, locator) {
    await locator.scrollIntoViewIfNeeded()
    const info = await locator.evaluate(el => {
        const range = document.createRange()
        range.selectNodeContents(el)
        const rect = range.getBoundingClientRect()
        const box = rect.width > 1 && rect.height > 1 ? rect : el.getBoundingClientRect()
        return {
            color: getComputedStyle(el).color,
            clip: {
                x: Math.max(0, Math.floor(box.left)),
                y: Math.max(0, Math.floor(box.top)),
                width: Math.max(1, Math.ceil(box.width)),
                height: Math.max(1, Math.ceil(box.height)),
            },
        }
    })
    let png
    await locator.evaluate(el => { el.style.visibility = 'hidden' })
    try {
        png = await page.screenshot({ clip: info.clip, animations: 'disabled' })
    } finally {
        await locator.evaluate(el => { el.style.visibility = '' })
    }
    const base64 = png.toString('base64')
    return page.evaluate(async ({ fgCss, b64 }) => {
        const img = new Image()
        await new Promise((ok, fail) => {
            img.onload = ok
            img.onerror = () => fail(new Error('Failed to decode background clip'))
            img.src = 'data:image/png;base64,' + b64
        })
        const fgCanvas = document.createElement('canvas')
        fgCanvas.width = 1
        fgCanvas.height = 1
        const fgCtx = fgCanvas.getContext('2d', { willReadFrequently: true })
        fgCtx.fillStyle = fgCss
        fgCtx.fillRect(0, 0, 1, 1)
        const [fr, fg, fb, faByte] = fgCtx.getImageData(0, 0, 1, 1).data
        const fa = faByte / 255

        const bgCanvas = document.createElement('canvas')
        bgCanvas.width = img.naturalWidth
        bgCanvas.height = img.naturalHeight
        const bgCtx = bgCanvas.getContext('2d', { willReadFrequently: true })
        bgCtx.drawImage(img, 0, 0)
        const data = bgCtx.getImageData(0, 0, bgCanvas.width, bgCanvas.height).data

        const lin = c => {
            const v = c / 255
            return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
        }
        const lum = (r, g, b) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)

        let minRatio = Infinity
        let worstBg = ''
        for (let i = 0; i < data.length; i += 4) {
            const br = data[i], bg = data[i + 1], bb = data[i + 2]
            const cr = fr * fa + br * (1 - fa)
            const cg = fg * fa + bg * (1 - fa)
            const cb = fb * fa + bb * (1 - fa)
            const l1 = lum(cr, cg, cb)
            const l2 = lum(br, bg, bb)
            const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
            if (ratio < minRatio) {
                minRatio = ratio
                worstBg = `rgb(${br}, ${bg}, ${bb})`
            }
        }
        return { minRatio, fgCss, worstBg }
    }, { fgCss: info.color, b64: base64 })
}

async function checkRoute(page, { path, heading, targets, theme, engine, width, height, capture }) {
    await page.goto(path, { waitUntil: 'domcontentloaded' })
    await page.locator('html.' + theme + '[data-hydrated="true"]').waitFor({ state: 'attached' })
    await page.getByRole('heading', { name: heading, exact: true }).waitFor()
    await page.evaluate(() => document.fonts.ready)

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    assert.ok(overflow <= 0, `${engine} ${theme} ${width}x${height} ${path} horizontal overflow ${overflow}px`)

    const axeFailures = await page.evaluate(async () => {
        const result = await window.axe.run(document, { runOnly: ['color-contrast'] })
        return result.violations.flatMap(v => v.nodes.map(n => ({ target: n.target, summary: n.failureSummary })))
    })
    assert.deepEqual(axeFailures, [], `${engine} ${theme} ${width}x${height} ${path} axe contrast: ${JSON.stringify(axeFailures)}`)

    const ratios = []
    for (const text of targets) {
        const locator = page.getByText(text, { exact: true })
        await locator.waitFor()
        const sample = await sampleRenderedContrast(page, locator)
        assert.ok(
            sample.minRatio >= 4.5,
            `${engine} ${theme} ${width}x${height} ${path} "${text}" contrast ${sample.minRatio.toFixed(4)} < 4.5 (fg=${sample.fgCss}, worstBg=${sample.worstBg})`,
        )
        ratios.push({ text, ...sample })
    }

    if (capture && path === '/login' && theme === 'light' && engine === 'chromium' && width === 1280) {
        const header = page.getByRole('heading', { name: 'Evolution Combatives', exact: true }).locator('..')
        await header.screenshot({ path: capture, animations: 'disabled' })
    }
    return ratios
}

async function verifyEngine(engine, origin, capture) {
    const browser = await engine.launch()
    const name = engine.name()
    try {
        for (const theme of ['light', 'dark']) {
            const publicPage = await openPage(browser, origin, theme, false)
            const authedPage = await openPage(browser, origin, theme, true)
            let worst = Infinity
            try {
                for (const [width, height] of VIEWPORTS) {
                    await publicPage.setViewportSize({ width, height })
                    await authedPage.setViewportSize({ width, height })
                    const publicSpecs = [
                        {
                            path: '/login', heading: 'Sign In',
                            targets: ['Admin Dashboard', 'Professional tactical training platform'],
                            capture,
                        },
                        {
                            path: '/forgot-password', heading: 'Reset Password',
                            targets: ['Admin Dashboard'],
                            capture: '',
                        },
                        {
                            path: '/sign-up', heading: 'Create Account',
                            targets: ['Admin Dashboard', 'Professional tactical training platform'],
                            capture: '',
                        },
                        {
                            path: '/reset-password', heading: 'Invalid Reset Link',
                            targets: ['This password reset link is invalid or has expired. Please request a new one.'],
                            capture: '',
                        },
                    ]
                    for (const spec of publicSpecs) {
                        const ratios = await checkRoute(publicPage, { ...spec, theme, engine: name, width, height })
                        for (const item of ratios) worst = Math.min(worst, item.minRatio)
                    }
                    const authedRatios = await checkRoute(authedPage, {
                        path: '/reset-password', heading: 'Set New Password',
                        targets: ['Admin Dashboard', 'Choose a strong password for your admin account'],
                        theme, engine: name, width, height, capture: '',
                    })
                    for (const item of authedRatios) worst = Math.min(worst, item.minRatio)
                }
                console.log('PASS', name, theme, `${VIEWPORTS.length} viewports x 4 routes`, 'min rendered contrast', worst.toFixed(4))
            } finally {
                await publicPage.close()
                await authedPage.close()
            }
        }
    } finally {
        await browser.close()
    }
}

try {
    const { origin } = await mf.ready
    const capture = process.env.AUTH_CONTRAST_CAPTURE || ''
    console.log('Local preview', origin)
    for (const engine of [chromium, webkit]) {
        await verifyEngine(engine, origin, capture)
    }
} finally {
    await mf.dispose()
}
