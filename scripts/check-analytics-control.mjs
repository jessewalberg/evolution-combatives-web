/* global URL, Response, document, window, localStorage, navigator, getComputedStyle, Storage, requestAnimationFrame */
// bun scripts/check-analytics-control.mjs — see docs/analytics-control-target.md
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium, webkit } from '@playwright/test'

const require = createRequire(import.meta.url)
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const supabase = 'https://supabase.invalid'
const host = '127.0.0.1'

function startPreview(key) {
    const port = randomInt(25000, 55001)
    execFileSync('bunx', ['vite', 'build'], {
        stdio: 'inherit',
        env: {
            ...process.env,
            CLOUDFLARE_ENV: 'preview',
            VITE_APP_URL: `http://${host}:${port}`,
            VITE_SUPABASE_URL: supabase,
            VITE_SUPABASE_ANON_KEY: 'standin',
            VITE_POSTHOG_KEY: key,
            VITE_POSTHOG_HOST: 'https://posthog.invalid',
            VITE_ANALYTICS_CONSENT: 'on',
        },
    })

    // Run the built Worker as in check-csp.mjs, with no outbound services.
    const dist = resolve('dist/server')
    const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
    delete workerOptions.analyticsEngineDatasets
    delete workerOptions.modulesRules
    const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')
    return new Miniflare(convertV4MiniflareOptions({
        host, port, handleStructuredLogs: () => {},
        workers: [{
            ...workerOptions, name: 'app', modulesRoot: dist,
            modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
            bindings: { ...workerOptions.bindings, SUPABASE_URL: supabase, SUPABASE_ANON_KEY: 'standin' },
            outboundService: async () => new Response(null, { status: 599 }),
        }],
    }))
}

const sizes = [[375, 812], [390, 844], [768, 1024], [1024, 768], [1280, 800], [1440, 900]]
const paths = ['/login', '/sign-up', '/forgot-password']
const on = 'Analytics on · turn off'
const off = 'Analytics off · turn on'

async function audit(locator, label, interactive) {
    await locator.scrollIntoViewIfNeeded()
    const box = await locator.boundingBox()
    assert.ok(box, `${label}: missing box`)
    if (interactive) {
        assert.ok(box.width >= 24 && box.height >= 32, `${label}: target ${box.width} × ${box.height} below 24 × 32`)
    }
    // Require positive passes. A skipped or incomplete rule is not evidence of contrast.
    const rules = interactive ? ['color-contrast', 'target-size'] : ['color-contrast']
    const result = await locator.evaluate(async (element, values) => {
        const { passes, violations, incomplete } = await window.axe.run(element, {
            runOnly: { type: 'rule', values },
        })
        const contrast = passes.find(rule => rule.id === 'color-contrast')
        return {
            passed: passes.map(rule => rule.id),
            problems: [...violations, ...incomplete].map(rule => [rule.id, rule.nodes[0].failureSummary]),
            ratio: contrast?.nodes[0].any[0]?.data?.contrastRatio,
        }
    }, rules)
    assert.deepEqual(result.problems, [], label)
    assert.deepEqual(result.passed.sort(), rules, label)
    assert.ok(result.ratio >= 4.5, `${label}: contrast ${result.ratio}:1`)
    return `${box.width} × ${box.height}, ${result.ratio}:1`
}

async function check(browser, origin, theme, mode) {
    const blocked = mode === 'blocked'
    const page = await browser.newPage({ colorScheme: theme, serviceWorkers: 'block' })
    page.setDefaultTimeout(10000)
    if (mode === 'empty') {
        // The footer imports AnalyticsControl after hydration. With no key, only its mount
        // effect reads consent (maySend short-circuits). Observe it without changing the result.
        await page.addInitScript(() => {
            const getItem = Storage.prototype.getItem
            Storage.prototype.getItem = function (key) {
                if (this === localStorage && key === 'ec-analytics-consent') {
                    requestAnimationFrame(() => requestAnimationFrame(() => { window.consentRead = true }))
                }
                return getItem.call(this, key)
            }
        })
    } else {
        await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
    }
    await page.addInitScript(({ theme, blocked }) => {
        localStorage.setItem('evolution-combatives-theme', theme)
        if (blocked) Object.defineProperty(navigator, 'globalPrivacyControl', { value: true })
    }, { theme, blocked })
    await page.route('**/*', route => {
        const request = route.request()
        const url = new URL(request.url())
        if (request.method() !== 'GET' || url.origin !== origin || url.pathname.startsWith('/ingest')) {
            return route.abort()
        }
        return route.continue()
    })
    const button = page.locator('button[data-consent-mode]')
    const notice = page.getByText('Analytics off (browser privacy setting)', { exact: true })
    for (const path of paths) {
        await page.goto(origin + path)
        if (mode === 'empty') {
            await page.waitForFunction(() => document.documentElement.dataset.hydrated === 'true' && window.consentRead)
        } else {
            await (blocked ? notice : button).waitFor()
        }
        await page.evaluate(() => document.fonts.ready)
        assert.equal(await page.locator('html').getAttribute('data-theme'), theme)
        assert.equal(new URL(page.url()).pathname, path)
        if (mode === 'empty') {
            const label = `${browser.browserType().name()} ${theme} ${path} empty key`
            const controls = button.or(page.locator('[aria-label*="Analytics" i]')).or(page.getByText(/Analytics (on|off)\b/i))
            assert.equal(await controls.count(), 0, `${label}: unexpected analytics control`)
            console.log('PASS', label, 'no analytics control')
            continue
        }
        if (!blocked) {
            // Put the browser in keyboard modality before inspecting the shared focus outline.
            await page.keyboard.press('Tab')
            await button.focus()
            assert.ok(await button.evaluate(element => {
                const style = getComputedStyle(element)
                return element.matches(':focus-visible') && style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2
            }), `${path} ${theme}: missing focus outline`)
        }
        for (const [width, height] of sizes) {
            const label = `${browser.browserType().name()} ${theme} ${path} ${width}×${height}`
            await page.setViewportSize({ width, height })
            if (blocked) {
                assert.equal(await button.count(), 0)
                console.log('PASS', label, 'privacy notice', await audit(notice, label, false))
                continue
            }
            await page.mouse.move(0, 0)
            assert.equal(await button.innerText(), on)
            assert.equal(await button.getAttribute('aria-pressed'), 'true')
            const initial = await audit(button, label, true)
            await button.click()
            await page.getByRole('button', { name: off, pressed: false, exact: true }).waitFor()
            const disabled = await audit(button, label, true)
            await button.click()
            await page.getByRole('button', { name: on, pressed: true, exact: true }).waitFor()
            console.log('PASS', label, 'on', initial, 'off', disabled)
        }
    }
    await page.close()
}

async function run(key, modes) {
    const mf = startPreview(key)
    try {
        const { origin } = await mf.ready
        console.log('Local analytics control preview', origin)
        for (const engine of [chromium, webkit]) {
            const browser = await engine.launch()
            try {
                for (const theme of ['dark', 'light']) {
                    for (const mode of modes) await check(browser, origin, theme, mode)
                }
            } finally {
                await browser.close()
            }
        }
    } finally {
        await mf.dispose()
    }
}

await run('', ['empty'])
await run('phc_standin', ['toggle', 'blocked'])
