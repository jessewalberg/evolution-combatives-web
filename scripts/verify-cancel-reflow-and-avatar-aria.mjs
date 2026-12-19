#!/usr/bin/env bun
/* global URL, Response, window, localStorage, document */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { FIXTURE_IDS, adminProfileFixture } from '../e2e/visual/fixtures.ts'
import { installVisualMocks } from '../e2e/visual/helpers/mock-api.ts'

const require = createRequire(import.meta.url)
const dist = resolve('dist/server')
const user = { id: adminProfileFixture.id, email: 'admin@example.invalid', aud: 'authenticated', role: 'authenticated' }
const session = { access_token: 'standin', refresh_token: 'standin', token_type: 'bearer', user,
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 }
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

const tags = ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice']
const avatarRules = ['aria-prohibited-attr', 'role-img-alt', 'color-contrast']
const email = 'support@evolutioncombatives.com'
const member = '/users/' + FIXTURE_IDS.regularUser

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
    await installVisualMocks(page)
    page.setDefaultTimeout(10000)
    await page.addInitScript(t => localStorage.setItem('evolution-combatives-theme', t), theme)
    await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
    return page
}

const violations = (page, options, context) => page.evaluate(async ([ctx, opts]) => {
    const result = await window.axe.run(ctx ?? document, opts)
    return result.violations.map(rule => rule.id + ': ' + rule.nodes.map(node => node.html).join(' | '))
}, [context, options])

async function checkCancel(browser, origin, theme, width, height) {
    const page = await openPage(browser, origin, { width, height }, theme)
    try {
        await page.goto('/subscription-cancel')
        await page.locator('html.' + theme).waitFor({ state: 'attached' })
        await page.evaluate(() => { document.documentElement.style.fontSize = '20px' })
        const link = page.getByRole('link', { name: email })
        const box = await link.boundingBox()
        const reflow = await page.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth])
        assert.ok(reflow[0] <= reflow[1], 'cancel overflow ' + width + ' ' + theme + ' ' + reflow)
        assert.ok(box && box.x >= 0 && box.x + box.width <= width, 'email box ' + width + ' ' + theme + ' ' + JSON.stringify(box))
        assert.deepEqual(await violations(page, { runOnly: tags }), [], 'axe cancel ' + width + ' ' + theme)
        console.log('PASS cancel', theme, width, 'email right', Math.round(box.x + box.width))
    } finally {
        await page.close()
    }
}

async function checkMemberTabs(page) {
    const nav = page.getByRole('navigation', { name: 'Member details' })
    const tabs = nav.getByRole('button')
    await expect(tabs).toHaveCount(7)
    await expect(tabs.last()).toHaveAccessibleName('Payments')
    await page.evaluate(async () => {
        await document.fonts.ready
        // The sidebar transitions when the root font size changes.
        await Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity)
            .map(a => a.finished.catch(() => {})))
    })
    await nav.evaluate(el => el.scrollIntoView({ block: 'center', inline: 'nearest' }))
    // Check every button before focusing any of them can scroll the page.
    for (const tab of await tabs.all()) await expect(tab).toBeInViewport({ ratio: 1 })
    await tabs.first().focus()
    for (let i = 0; i < 7; i++) {
        if (i) await page.keyboard.press('Tab')
        await expect(tabs.nth(i)).toBeFocused()
        await page.keyboard.press('Enter')
        await expect(tabs.nth(i)).toHaveAttribute('aria-pressed', 'true')
    }
}

async function checkMember(browser, origin, theme) {
    const page = await openPage(browser, origin, { width: 1280, height: 800 }, theme)
    try {
        await page.goto(member)
        await page.getByText('Jane Officer').first().waitFor()
        await page.locator('html.' + theme).waitFor({ state: 'attached' })
        const avatars = await page.evaluate(() => [...document.querySelectorAll('[class*=rounded-full][role]')]
            .map(el => ({ role: el.getAttribute('role'), label: el.getAttribute('aria-label') })))
        const bare = await page.evaluate(() => document.querySelectorAll('div[aria-label]:not([role])').length)
        assert.ok(avatars.length > 0 && avatars.every(a => a.role === 'img' && a.label), 'avatar roles ' + JSON.stringify(avatars))
        assert.equal(bare, 0, 'aria-label without role on ' + bare + ' div(s)')
        assert.deepEqual(await violations(page, { runOnly: { type: 'rule', values: avatarRules } }), [], 'axe avatars ' + theme)
        assert.deepEqual(await violations(page, { runOnly: tags }, { include: [['div[role=img]']] }), [], 'axe avatar tags ' + theme)
        await page.evaluate(() => { document.documentElement.style.fontSize = '20px' })
        await checkMemberTabs(page)
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.evaluate(() => { document.documentElement.style.fontSize = '' })
        await checkMemberTabs(page)
        console.log('PASS member', theme, 'avatars and seven keyboard-accessible tabs at 1280/20px and 1440/default')
    } finally {
        await page.close()
    }
}

try {
    const { origin } = await mf.ready
    const browser = await chromium.launch()
    try {
        for (const theme of ['light', 'dark']) {
            for (const [width, height] of [[320, 812], [375, 812], [1440, 900]]) {
                await checkCancel(browser, origin, theme, width, height)
            }
            await checkMember(browser, origin, theme)
        }
    } finally {
        await browser.close()
    }
} finally {
    await mf.dispose()
}
