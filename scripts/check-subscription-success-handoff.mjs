/* global URL, Response, HTMLAnchorElement, window, document, Event */
// Run after the stand-in build in docs/subscription-success-handoff.md.
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, webkit, expect } from '@playwright/test'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { unstable_getMiniflareWorkerOptions } from 'wrangler'

const dist = resolve('dist/server')
const { workerOptions } = unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')
const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: randomInt(25000, 55001), handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist,
        modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: {
            ...workerOptions.bindings, SUPABASE_URL: 'https://supabase.invalid',
            SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin', STRIPE_SECRET_KEY: 'sk_test_standin',
        },
        outboundService: () => new Response(null, { status: 599 }),
    }],
}))

const base = 'evolutioncombatives://subscription/success'
const promise = "You'll be automatically redirected to the app in a few seconds"
async function verify(browser, origin) {
    const page = await browser.newPage({ serviceWorkers: 'block' })
    page.setDefaultTimeout(8000)
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    await page.clock.install()
    await page.addInitScript(() => {
        // Observe the actual click without asking the OS to launch a native app.
        window.attempts = []
        const click = HTMLAnchorElement.prototype.click
        HTMLAnchorElement.prototype.click = function () {
            if (this.protocol === 'evolutioncombatives:') window.attempts.push(this.href)
            else click.call(this)
        }
    })
    const attempts = () => page.evaluate(() => window.attempts)
    const main = page.getByRole('main')
    const button = main.getByRole('button')
    const status = main.getByRole('status')
    async function visit(query, confirmed = false) {
        await page.goto(origin + '/subscription-success' + query, { waitUntil: 'networkidle' })
        await expect(main.getByRole('heading', { name: confirmed ? 'Subscription Activated!' : 'Subscription billing' })).toBeVisible()
        if (!confirmed) await expect(main).toContainText('Check your subscription status in the Evolution Combatives app.')
        if (!confirmed) await expect(main).not.toContainText(/activated/i)
        await expect(main).not.toContainText(/offline/i)
        await expect(status).toHaveText(promise)
        await expect(button).toHaveText('Return to Evolution Combatives')
        assert.deepEqual(await attempts(), [])
    }
    async function settle() {
        await expect(button).toHaveText('Opening App...')
        await expect(button).toBeDisabled()
        await page.clock.fastForward(2100)
        await expect(button).toHaveText('Return to App')
        await expect(button).toBeEnabled()
        await expect(main).not.toContainText(promise)
        await expect(status).toBeVisible()
        await expect(status).toHaveText(/didn’t open automatically.*Tap Return to App.*open Evolution Combatives directly/)
    }

    await visit('?tier=tier2&upgrade=true')
    await expect(main).not.toContainText('Tier 2 Tier')
    await page.clock.fastForward(5000)
    await settle()
    const portal = base + '?tier=tier2'
    assert.deepEqual(await attempts(), [portal])
    await button.click()
    await settle()
    assert.deepEqual(await attempts(), [portal, portal])

    for (const [query, suffix] of [
        ['?tier=__proto__&session_id=cs_1%26evil%3D1', '?session_id=cs_1%26evil%3D1'],
        ['?tier=constructor&session_id=%20%20', ''],
        ['?tier=none&session_id=123', ''],
        ['', ''],
        ['?tier=&session_id=', ''],
        ['?tier=tier1', '?tier=tier1'],
        ['?session_id=cs_only', '?session_id=cs_only'],
        ['?tier=tier1&session_id=cs_1%2B2%23ok', '?tier=tier1&session_id=cs_1%2B2%23ok'],
        ['?tier=tier3&session_id=%20cs_2%20', '?tier=tier3&session_id=cs_2'],
    ]) {
        const confirmed = suffix.includes('tier=') && suffix.includes('session_id=')
        await visit(query, confirmed)
        if (!confirmed) await expect(main).not.toContainText('Tier')
        await button.click()
        await settle()
        await page.clock.fastForward(5000)
        assert.deepEqual(await attempts(), [base + suffix], query)
    }

    await button.click()
    await expect(button).toBeDisabled()
    for (const state of ['hidden', 'visible']) {
        await page.evaluate(value => {
            Object.defineProperty(document, 'visibilityState', { configurable: true, value })
            document.dispatchEvent(new Event('visibilitychange'))
        }, state)
    }
    await page.clock.fastForward(2500)
    await expect(button).toBeEnabled()
    await expect(status).not.toContainText(/automatically/)
}

try {
    const { origin } = await mf.ready
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            await verify(browser, origin)
            console.log('PASS', engine.name(), 'handoff URLs, automatic opening, manual retry and visibility')
        } finally {
            await browser.close()
        }
    }
} finally {
    await mf.dispose()
}
