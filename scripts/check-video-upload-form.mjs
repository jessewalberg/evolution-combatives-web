/* global Bun, Buffer, URL, Response, document, localStorage, HTMLMediaElement, Event, queueMicrotask */
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium, webkit, expect } from '@playwright/test'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { unstable_getMiniflareWorkerOptions } from 'wrangler'

// Fail on scheduling itself, even when a delayed fetch would be caught by the service.
async function checkServerImports() {
    assert.equal(typeof globalThis.window, 'undefined')
    const { setTimeout, setInterval, fetch } = globalThis
    const calls = []
    try {
        globalThis.setTimeout = (_, ms) => calls.push(['timeout', ms])
        globalThis.setInterval = (_, ms) => calls.push(['interval', ms])
        globalThis.fetch = async url => {
            calls.push(['fetch', String(url)])
            throw new Error('Unexpected server fetch')
        }
        const { videoProcessingService } = await import('../src/services/video-processing-service.ts')
        await import('../src/components/video/video-upload-form.tsx')
        await videoProcessingService.initializeFromDatabase()
        assert.deepEqual(calls, [])
    } finally {
        Object.assign(globalThis, { setTimeout, setInterval, fetch })
    }
    console.log('PASS SSR imports and initialization, zero timers or fetches')
}
await checkServerImports()

const dist = resolve('dist/server')
const { workerOptions } = unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')
const user = { id: '00000000-0000-4000-8000-000000000900', email: 'admin@example.invalid',
    aud: 'authenticated', role: 'authenticated' }
const session = { access_token: 'standin-access', refresh_token: 'standin-refresh', user,
    token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 }
const cookie = 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url')
const stream = 'cfstream32charuid000000000000001'
const uuid = '550e8400-e29b-41d4-a716-446655440099'
const disciplines = [{ id: 'a', name: 'Discipline A' }, { id: 'b', name: 'Discipline B' }]
const categories = disciplines.map(d => ({ id: d.id + '1', name: d.name + '1', discipline_id: d.id }))

function standin(url, accept) {
    const { pathname } = new URL(url)
    if (pathname === '/auth/v1/user') return user
    if (pathname === '/rest/v1/profiles') {
        const profile = { ...user, full_name: 'Test Super Admin', admin_role: 'super_admin',
            is_active: true, last_login_at: new Date().toISOString() }
        return accept?.includes('vnd.pgrst.object') ? profile : [profile]
    }
    return []
}

const server = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: randomInt(25000, 32000), handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist,
        modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: { ...workerOptions.bindings, SUPABASE_URL: 'https://supabase.invalid',
            SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin' },
        outboundService: async req => Response.json(standin(req.url, req.headers.get('accept'))),
    }],
}))

async function openForm(browser, theme) {
    const { origin } = await server.ready
    const page = await browser.newPage({ colorScheme: theme, viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(10000)
    await page.context().addCookies([{ name: 'sb-supabase-auth-token', value: cookie, url: origin }])
    await page.addInitScript(mode => {
        localStorage.setItem('evolution-combatives-theme', mode)
        // Exercise the thumbnail failure path without relying on native MP4 codecs.
        Object.defineProperty(HTMLMediaElement.prototype, 'src', {
            set() { queueMicrotask(() => this.dispatchEvent(new Event('error'))) },
        })
    }, theme)
    const records = []
    await page.route('**/*', route => {
        const req = route.request()
        const url = new URL(req.url())
        if (url.host === 'supabase.invalid') return route.fulfill({ json: standin(req.url(), req.headers().accept) })
        if (url.origin !== origin) return route.abort()
        const ok = data => route.fulfill({ json: { success: true, data } })
        if (url.pathname === '/api/content/disciplines') return ok(disciplines)
        if (url.pathname === '/api/content/categories') return ok(categories)
        if (url.pathname === '/api/cloudflare/upload') return ok({ videoId: stream, uploadUrl: origin + '/mock-stream' })
        if (url.pathname === '/mock-stream') return route.fulfill({ status: 204 })
        if (url.pathname === '/api/content/videos' && req.method() === 'POST') {
            const { videoData } = req.postDataJSON()
            records.push(videoData)
            return ok({ ...videoData, id: uuid })
        }
        if (url.pathname === '/api/content/videos/' + uuid) return ok({ ...records[0], id: uuid })
        return route.continue()
    })
    await page.goto(origin + '/dashboard/content/videos/upload')
    const zone = page.locator('div.border-dashed').filter({ has: page.locator('input[type=file]') })
    await zone.waitFor()
    await expect(page.locator('html')).toHaveClass(new RegExp(theme))
    await page.evaluate(() => document.fonts.ready)
    return { page, zone, records }
}

const clip = { name: 'Training.mp4', mimeType: 'video/mp4', buffer: Buffer.from('local') }

async function checkHeadings(page, queued) {
    const headings = ['H1 Upload Video', 'H2 Upload Training Videos']
    if (queued) headings.push('H2 Upload Queue (1)', 'H3 ' + clip.name)
    const actual = await page.locator('main :is(h1,h2,h3,h4,h5,h6)').evaluateAll(nodes =>
        nodes.map(node => node.tagName + ' ' + node.textContent.trim()))
    assert.deepEqual(actual, headings)
    const violations = await page.evaluate(async () =>
        (await globalThis.axe.run({ runOnly: ['heading-order'] })).violations.map(v => v.id))
    assert.deepEqual(violations, [])
}

async function checkUpload(browser, theme) {
    const { page, zone, records } = await openForm(browser, theme)
    const capture = process.env.UPLOAD_SCREENSHOTS && browser.browserType() === chromium && theme === 'dark'
    await page.evaluate(await Bun.file(import.meta.resolveSync('axe-core/axe.min.js')).text())
    await checkHeadings(page, false)
    if (capture) {
        for (const [width, height] of [[390, 844], [1440, 900]]) {
            await page.setViewportSize({ width, height })
            await zone.screenshot({ path: `test-results/after-${width}.png`, animations: 'disabled' })
            await page.screenshot({ path: `test-results/full-after-${width}.png`, fullPage: true, animations: 'disabled' })
        }
    }
    const button = zone.getByRole('button', { name: /browse files/i })
    await expect(button).toHaveAttribute('type', 'button')
    assert.equal(await button.evaluate(el => el.tagName), 'BUTTON')
    await button.drop({ files: clip })
    await page.getByText(clip.name, { exact: true }).waitFor()
    await page.getByRole('button', { name: 'Clear All' }).click()
    await expect(page.getByText(clip.name, { exact: true })).toHaveCount(0)

    let choosers = 0
    page.on('filechooser', () => { choosers++ })
    const choose = async trigger => {
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), trigger()])
        assert.ok(chooser.isMultiple())
        return chooser
    }
    await (await choose(() => zone.click())).setFiles([])
    await page.mouse.move(1, 1)
    // Start immediately before the drop zone, then use real keyboard navigation.
    await page.locator('main button').first().focus()
    await page.keyboard.press('Tab')
    await expect(button).toBeFocused()
    await expect(button).toHaveCSS('outline-width', '2px')
    await expect(button).toHaveCSS('outline-offset', '-4px')
    if (capture) await zone.screenshot({ path: 'test-results/focused.png' })
    await (await choose(() => page.keyboard.press('Enter'))).setFiles([])
    await (await choose(() => page.keyboard.press('Space'))).setFiles(clip)
    await page.getByText(clip.name, { exact: true }).waitFor()
    assert.equal(choosers, 3)
    await checkHeadings(page, true)

    const discipline = page.locator('select').filter({ hasText: 'Select discipline' })
    const category = page.locator('select').filter({ hasText: 'Select category' })
    const tier = page.locator('select').filter({ hasText: 'Tier 1' })
    assert.deepEqual(await tier.locator('option').evaluateAll(options => options.map(o => [o.value, o.text])), [
        ['none', 'Free'], ['tier1', 'Tier 1 ($19.99)'], ['tier2', 'Tier 2 ($29.99)'], ['tier3', 'Tier 3 ($39.99)'],
    ])
    if (capture) {
        // A native popup is outside the page screenshot. Show all four real options inline for the crop.
        await tier.evaluate(el => { el.size = 4 })
        await tier.locator('..').screenshot({ path: 'test-results/after-tiers.png' })
        await tier.evaluate(el => el.removeAttribute('size'))
    }
    await tier.selectOption('tier2')
    for (const next of ['', 'b']) {
        await discipline.selectOption('a')
        await category.selectOption('a1')
        await expect(page.getByRole('button', { name: 'Start Upload' })).toBeEnabled()
        await discipline.selectOption(next)
        await expect(category).toHaveValue('')
        await expect(page.getByRole('button', { name: 'Complete Required Fields' })).toBeDisabled()
    }
    await category.selectOption('b1')
    await page.getByRole('button', { name: 'Start Upload' }).click()
    await page.waitForURL('**/preview')
    assert.equal(new URL(page.url()).pathname, '/dashboard/content/videos/' + uuid + '/preview')
    assert.equal(records.length, 1)
    const [{ id, disciplineId, categoryId, subscriptionTier }] = records
    assert.deepEqual([id, disciplineId, categoryId, subscriptionTier], [stream, 'b', 'b1', 'tier2'])
    await page.context().close()
    console.log('PASS', browser.browserType().name(), theme, 'drop, chooser, headings, tiers, category and UUID preview')
}

try {
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            for (const theme of ['dark', 'light']) await checkUpload(browser, theme)
        } finally {
            await browser.close()
        }
    }
} finally {
    await server.dispose()
}
