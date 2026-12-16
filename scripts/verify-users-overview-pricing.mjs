#!/usr/bin/env bun
/* global URL, Response, window, localStorage, document */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium, webkit } from '@playwright/test'
import { adminProfileFixture } from '../e2e/visual/fixtures.ts'
import { installVisualMocks } from '../e2e/visual/helpers/mock-api.ts'
import { SUBSCRIPTION_PRICING, getTierPrice } from '../src/lib/shared/constants/subscriptionTiers.ts'

const EXPECTED_PRICES = { none: 0, tier1: 19.99, tier2: 29.99, tier3: 39.99 }
const EXPECTED_SUBTITLES = [
    ['Tier 1', '$19.99/month'],
    ['Tier 2', '$29.99/month'],
    ['Tier 3', '$39.99/month'],
    ['No Subscription', 'Free access'],
]
const STALE_SUBTITLES = ['$9/month', '$19/month', '$49/month']

function verifyPricingConstants() {
    for (const [tier, expected] of Object.entries(EXPECTED_PRICES)) {
        assert.equal(getTierPrice(tier), expected, `getTierPrice('${tier}') expected ${expected}`)
        assert.equal(
            SUBSCRIPTION_PRICING[tier].monthly,
            expected,
            `SUBSCRIPTION_PRICING.${tier}.monthly expected ${expected}`,
        )
    }
}

const require = createRequire(import.meta.url)
const dist = resolve('dist/server')
const user = { id: adminProfileFixture.id, email: 'admin@example.invalid', aud: 'authenticated', role: 'authenticated' }
const session = {
    access_token: 'standin',
    refresh_token: 'standin',
    token_type: 'bearer',
    user,
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
}
const profile = { ...adminProfileFixture, last_login_at: new Date().toISOString() }
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')

const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1',
    port: randomInt(28000, 54001),
    handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions,
        name: 'app',
        modulesRoot: dist,
        modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: {
            ...workerOptions.bindings,
            SUPABASE_URL: 'https://supabase.invalid',
            SUPABASE_ANON_KEY: 'standin',
            SUPABASE_SERVICE_ROLE_KEY: 'standin',
            STRIPE_SECRET_KEY: 'sk_test_standin',
        },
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

async function openPage(browser, origin, theme) {
    const page = await browser.newPage({
        baseURL: origin,
        viewport: { width: 1280, height: 800 },
        colorScheme: theme,
        serviceWorkers: 'block',
    })
    await page.context().addCookies([{
        url: origin,
        name: 'sb-supabase-auth-token',
        value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url'),
    }])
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

async function checkContrast(section, expectedTexts) {
    const result = await section.evaluate(async (element, labels) => {
        const { violations, passes } = await window.axe.run(element, {
            runOnly: ['color-contrast'],
            elementRef: true,
        })
        const ratios = passes.flatMap(rule => rule.nodes)
            .filter(node => labels.includes(node.element.textContent.trim()))
            .map(node => [node.element.textContent.trim(), node.any[0]?.data?.contrastRatio])
        const failures = violations.flatMap(rule => rule.nodes.map(node => ({
            target: node.target,
            summary: node.failureSummary,
        })))
        return { failures, ratios }
    }, expectedTexts)
    assert.deepEqual(result.failures, [], `axe color-contrast failures: ${JSON.stringify(result.failures)}`)
    for (const label of expectedTexts) {
        assert.ok(
            result.ratios.some(([text, ratio]) => text === label && ratio >= 4.5),
            `${label} missing AA contrast proof: ${JSON.stringify(result.ratios)}`,
        )
    }
    return result.ratios
}

async function verifyUsersOverview(browser, origin, theme) {
    const page = await openPage(browser, origin, theme)
    const engine = browser.browserType().name()
    try {
        await page.goto('/users')
        await page.locator('html.' + theme).waitFor({ state: 'attached' })
        await page.getByRole('heading', { name: 'Subscription Distribution', exact: true }).waitFor()
        await page.getByText('Free access', { exact: true }).waitFor()
        await page.evaluate(() => document.fonts.ready)

        const section = page.getByRole('heading', { name: 'Subscription Distribution', exact: true }).locator('..')
        const sectionText = await section.innerText()
        for (const [title, subtitle] of EXPECTED_SUBTITLES) {
            const card = section.getByRole('heading', { name: title, exact: true }).locator('../../..')
            await card.getByText(subtitle, { exact: true }).waitFor()
            assert.ok(sectionText.includes(subtitle), `${engine} ${theme}: missing "${subtitle}" in Subscription Distribution`)
        }

        const pageText = await page.locator('body').innerText()
        for (const stale of STALE_SUBTITLES) {
            assert.ok(!pageText.includes(stale), `${engine} ${theme}: found stale "${stale}" on /users`)
        }

        const ratios = await checkContrast(section, EXPECTED_SUBTITLES.map(([, subtitle]) => subtitle))
        if (engine === 'chromium' && theme === 'dark' && process.env.CAPTURE_PATH) {
            await section.screenshot({ path: process.env.CAPTURE_PATH, animations: 'disabled' })
        }
        const minRatio = Math.min(...ratios.map(([, ratio]) => ratio))
        console.log('PASS', engine, theme, 'min subtitle contrast', minRatio)
    } finally {
        await page.close()
    }
}

verifyPricingConstants()
console.log('PASS subscriptionTiers constants', EXPECTED_PRICES)

try {
    const { origin } = await mf.ready
    console.log('Local preview', origin)
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            for (const theme of ['light', 'dark']) {
                await verifyUsersOverview(browser, origin, theme)
            }
        } finally {
            await browser.close()
        }
    }
} finally {
    await mf.dispose()
}
