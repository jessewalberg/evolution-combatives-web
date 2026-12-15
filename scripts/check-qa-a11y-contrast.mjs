/* global URL, Response, fetch, window, localStorage, document */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium, webkit } from '@playwright/test'
import { FIXTURE_IDS, adminProfileFixture, questionFixture } from '../e2e/visual/fixtures.ts'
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
const transparentPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const templateFixture = { id: '00000000-0000-4000-8000-000000000099', title: 'Retention Checklist', content: 'Review muzzle discipline and retention posture.', category: 'Firearms', usage_count: 4 }
const detailQuestion = {
    ...questionFixture,
    answers: [{
        id: '00000000-0000-4000-8000-000000000088',
        content: 'Prior instructor guidance on retention transitions.',
        is_official: true, upvotes: 2, created_at: questionFixture.created_at, updated_at: questionFixture.updated_at,
        admin_id: adminProfileFixture.id,
        admin: { full_name: adminProfileFixture.full_name, email: adminProfileFixture.email, avatar_url: null },
    }],
}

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

const STRUCTURAL_RULES = [
    'landmark-one-main', 'region', 'aria-prohibited-attr',
    'heading-order', 'select-name', 'label', 'button-name', 'empty-table-header',
]

async function openPage(browser, theme, viewport, mode = 'populated') {
    const page = await browser.newPage({ colorScheme: theme, viewport, serviceWorkers: 'block' })
    page.setDefaultTimeout(10000)
    await page.addInitScript(value => localStorage.setItem('evolution-combatives-theme', value), theme)
    await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
    await page.context().addCookies([cookie])
    const local = (await mf.ready).origin
    await page.routeWebSocket('**/*', socket => socket.close())
    await page.route('**/*', async route => {
        const url = new URL(route.request().url())
        if (url.protocol === 'blob:' || url.protocol === 'data:') return route.continue()
        if (url.origin === supabase) return route.fulfill(url.pathname === '/auth/v1/user'
            ? { json: user } : { status: 400, json: { error: 'invalid_grant' } })
        if (url.origin !== origin || route.request().method() !== 'GET') return route.abort()
        const path = url.pathname + url.search
        const response = await fetch(local + path, { redirect: 'manual', headers: {
            'MF-Original-URL': 'https://evolutioncombatives.com' + path,
            cookie: cookie.name + '=' + cookie.value,
        } })
        const headers = Object.fromEntries(response.headers)
        delete headers['content-encoding']
        delete headers['content-length']
        return route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) })
    })
    await installVisualMocks(page, { mode })
    await page.route('**/rest/v1/profiles**', route => route.fulfill({ json: profile }))
    await page.route('**/rest/v1/answer_templates**', route => route.fulfill({ json: [templateFixture] }))
    await page.route('**/api/qa-video-thumbnail**', route => route.fulfill({ status: 200, contentType: 'image/png', body: transparentPng }))
    if (mode === 'populated') {
        await page.route('**/rest/v1/questions**', route => {
            const accept = route.request().headers()['accept'] || ''
            if (accept.includes('vnd.pgrst.object')) return route.fulfill({ json: detailQuestion })
            return route.fulfill({ json: [questionFixture] })
        })
    }
    return page
}

async function visit(page, path, visible) {
    await page.goto(origin + path)
    await visible.waitFor()
    await page.locator('html[data-hydrated]').waitFor()
}

async function assertAxe(page, context, runOnly, label) {
    const failures = await page.evaluate(async ({ ctx, rules }) => {
        const result = await window.axe.run(ctx === 'document' ? document : ctx, { runOnly: rules })
        return result.violations.flatMap(v => v.nodes.map(n => [v.id, n.target, n.failureSummary]))
    }, { ctx: context, rules: runOnly })
    assert.deepEqual(failures, [], `${label}: ${JSON.stringify(failures)}`)
}

async function assertMinContrast(page, selector, minRatio, label) {
    const info = await page.locator(selector).first().evaluate(el => {
        const parse = raw => (raw.match(/\d+(\.\d+)?/g) || []).map(Number)
        const lum = ([r, g, b]) => [r, g, b].map(c => {
            const s = c / 255
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
        }).reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0)
        const fg = window.getComputedStyle(el).color
        let node = el
        let bg = 'rgba(0, 0, 0, 0)'
        while (node) {
            const candidate = window.getComputedStyle(node).backgroundColor
            const parts = parse(candidate)
            if (parts.length >= 3 && (parts.length < 4 || parts[3] > 0)) { bg = candidate; break }
            node = node.parentElement
        }
        const [l1, l2] = [lum(parse(fg)), lum(parse(bg))].sort((a, b) => b - a)
        return { fg, bg, ratio: (l1 + 0.05) / (l2 + 0.05) }
    })
    assert.ok(info.ratio >= minRatio, `${label} (${selector}) contrast ${info.ratio.toFixed(2)}:1 < ${minRatio}:1 (fg=${info.fg}, bg=${info.bg})`)
    return info
}

async function verifyPopulated(browser, engineName, theme, viewport) {
    const tag = `${engineName} ${theme} ${viewport.width}x${viewport.height}`
    const page = await openPage(browser, theme, viewport, 'populated')
    try {
        // 1. /qa list
        await visit(page, '/qa', page.getByText(/firearm retention/i).first())
        assert.equal(await page.locator('html').evaluate(el => el.classList.contains('dark')), theme === 'dark', tag)
        assert.equal(await page.locator('main#main-content').count(), 1, `${tag} /qa main landmark`)
        await assertAxe(page, 'document', STRUCTURAL_RULES, `${tag} /qa structure`)
        await assertMinContrast(page, 'select[aria-label="Sort questions"]', 4.5, `${tag} /qa sort select`)

        // Open Filters panel and verify accessible names + contrast
        await page.getByRole('button', { name: 'Filters', exact: true }).click()
        await page.locator('#qa-filter-answer-status').waitFor()
        await assertAxe(page, 'document', STRUCTURAL_RULES, `${tag} /qa filters structure`)
        await assertAxe(page, { include: [['#qa-filter-answer-status'], ['label[for="qa-filter-answer-status"]']] }, ['color-contrast'], `${tag} /qa filter select contrast`)
        await assertMinContrast(page, 'label[for="qa-filter-answer-status"]', 4.5, `${tag} /qa filter label`)
        await assertMinContrast(page, '#qa-filter-answer-status', 4.5, `${tag} /qa filter select`)
        await page.getByRole('button', { name: 'Filters', exact: true }).click()

        // Open Answer modal and verify heading order, label linkage, and contrast
        await page.getByRole('button', { name: 'Answer question' }).first().click()
        await page.locator('#qa-modal-answer').waitFor()
        await page.waitForFunction(() => window.getComputedStyle(document.querySelector('[role="dialog"]')).opacity === '1')
        await assertAxe(page, { include: [['[role="dialog"]']] }, ['heading-order', 'label', 'color-contrast'], `${tag} /qa modal`)
        await assertMinContrast(page, 'label[for="qa-modal-answer"]', 4.5, `${tag} /qa modal label`)
        await page.keyboard.press('Escape')
        await page.locator('[role="dialog"]').waitFor({ state: 'detached' })

        // 2. /qa/$id detail
        await visit(page, `/qa/${FIXTURE_IDS.question}`, page.getByRole('heading', { name: 'Question Details' }))
        assert.equal(await page.locator('main#main-content').count(), 1, `${tag} /qa/$id main landmark`)
        await assertAxe(page, 'document', STRUCTURAL_RULES, `${tag} /qa/$id structure`)

        // Verify Answer Composer label linkage, WCAG AA contrast (>= 4.5:1), and Templates drawer
        assert.equal(await page.getByLabel('Your Answer').getAttribute('id'), 'qa-answer-content', `${tag} textarea label`)
        for (const sel of ['label[for="qa-answer-content"]', 'label[for="email-notification"]', 'label[for="push-notification"]', '#qa-answer-content']) {
            const info = await assertMinContrast(page, sel, 4.5, `${tag} /qa/$id composer`)
            if (theme === 'dark' && sel.startsWith('label')) {
                assert.equal(info.fg, 'rgb(203, 213, 225)', `${tag} dark label color must stay neutral-300`)
            }
        }
        await page.getByRole('button', { name: 'Templates' }).click()
        await page.getByRole('button', { name: /Retention Checklist/ }).waitFor()
        // Scope composer card contrast check (excludes shared Badge variant="info" owned outside this PR)
        await assertAxe(page, { include: [['main']], exclude: [['.bg-blue-600'], ['.bg-yellow-600'], ['.bg-green-600'], ['[data-avatar]']] }, ['color-contrast'], `${tag} /qa/$id contrast`)
    } finally {
        await page.close()
    }
}

async function verifyEmptyAndNotFound(browser, engineName) {
    const page = await openPage(browser, 'light', { width: 1280, height: 800 }, 'empty')
    try {
        await visit(page, '/qa', page.getByRole('heading', { name: 'No questions found' }))
        assert.equal(await page.locator('main#main-content').count(), 1, `${engineName} /qa empty main`)
        await assertAxe(page, 'document', STRUCTURAL_RULES, `${engineName} /qa empty`)
        await visit(page, `/qa/${FIXTURE_IDS.question}`, page.getByRole('heading', { name: 'Question not found' }))
        assert.equal(await page.locator('main#main-content').count(), 1, `${engineName} /qa/$id not-found main`)
        await assertAxe(page, 'document', STRUCTURAL_RULES, `${engineName} /qa/$id not-found`)
    } finally {
        await page.close()
    }
}

try {
    const viewports = [{ width: 375, height: 812 }, { width: 1280, height: 800 }]
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            for (const theme of ['light', 'dark']) {
                for (const viewport of viewports) {
                    await verifyPopulated(browser, engine.name(), theme, viewport)
                }
            }
            await verifyEmptyAndNotFound(browser, engine.name())
            console.log(`PASS ${engine.name()} /qa and /qa/$id contrast, landmarks, headings, and control labels`)
        } finally {
            await browser.close()
        }
    }
} finally {
    await mf.dispose()
}
