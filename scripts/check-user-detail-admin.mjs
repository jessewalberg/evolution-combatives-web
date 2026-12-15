/* global Bun, Buffer, URL, Response, fetch, localStorage, document, window, getComputedStyle */
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { chromium, webkit } from '@playwright/test'
import { adminProfileFixture, regularUserFixture, subscriptionFixture, FIXTURE_TS } from '../e2e/visual/fixtures.ts'
const require = createRequire(import.meta.url), dist = resolve('dist/server'), sb = 'https://supabase.invalid'
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets; delete workerOptions.modulesRules
const admin = { ...adminProfileFixture, last_login_at: new Date().toISOString() }, member = { ...regularUserFixture }
const user = { id: admin.id, email: admin.email, role: 'authenticated', aud: 'authenticated' }
const session = { user, access_token: 'standin', refresh_token: 'standin', token_type: 'bearer', expires_at: Date.now() / 1000 + 3600 }
const writes = [], row = { id: 'fixture', user_id: member.id, created_at: FIXTURE_TS }, tables = {
    profiles: [admin, member], subscriptions: [subscriptionFixture], questions: [{ ...row, title: 'Fixture question', content: 'Question body', status: 'answered', upvotes: 1 }],
    user_progress: [{ ...row, last_watched_at: FIXTURE_TS, completed: true, progress_percentage: 100 }], support_notes: [{ ...row, type: 'note', content: 'Fixture note', admin_name: 'Admin' }],
    payment_records: [{ ...row, amount: 1, currency: 'usd', status: 'succeeded', payment_method: 'card' }],
}
const api = Bun.serve({ hostname: '127.0.0.1', port: randomInt(25000, 35000), async fetch(req) {
    const { pathname, searchParams } = new URL(req.url)
    if (pathname === '/auth/v1/user') return Response.json(user)
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
        const body = await req.json().catch(() => null); writes.push([req.method, pathname, searchParams.get('id'), body])
        if (pathname === '/rest/v1/profiles' && searchParams.get('id') === 'eq.' + member.id) member.manual_tier = body.manual_tier
    }
    const rows = (tables[pathname.split('/').pop()] ?? []).filter(r => [...searchParams].every(([k, v]) => !v.startsWith('eq.') || r[k] === v.slice(3)))
    return Response.json(req.headers.get('accept')?.includes('vnd.pgrst.object') ? rows[0] ?? null : rows)
} })
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')
const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: randomInt(35000, 55000), handleStructuredLogs: () => {}, workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist, modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: { ...workerOptions.bindings, SUPABASE_URL: sb, SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin' },
        outboundService: req => req.url.startsWith(sb + '/') ? fetch(req.url.replace(sb, api.url.origin), req) : new Response(null, { status: 599 }),
    }],
}))

async function audit(page, filters = false) {
    const violations = await page.evaluate(async list => {
        await Promise.all(document.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})))
        const results = await window.axe.run(list ? { include: [['select']] } : document, { runOnly: ['button-name', 'select-name', 'color-contrast'] })
        return results.violations.flatMap(v => v.nodes.map(n => [n.target, n.failureSummary]))
    }, filters)
    assert.deepEqual(violations, [])
}

async function verify(browser, viewport, theme, role) {
    const { origin } = await mf.ready, expected = []; writes.length = 0
    Object.assign(admin, { admin_role: role, last_activity_at: new Date().toISOString() })
    const page = await browser.newPage({ viewport, colorScheme: theme, serviceWorkers: 'block' }); page.setDefaultTimeout(8000)
    await page.context().addCookies([{ name: 'sb-supabase-auth-token', url: origin, value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url') }])
    await page.addInitScript(t => localStorage.setItem('evolution-combatives-theme', t), theme)
    await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
    await page.routeWebSocket('**/*', socket => socket.close())
    await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url())
        if (url.origin === origin) return route.continue()
        if (url.origin !== sb) return route.abort()
        await route.fulfill({ response: await route.fetch({ url: api.url.origin + url.pathname + url.search }) })
    })
    const button = name => page.getByRole('button', { name, exact: true })
    if (role === 'super_admin') {
        await page.goto(origin + '/users')
        for (const name of ['account status', 'subscription tier']) await page.getByLabel('Filter by ' + name).waitFor()
        await audit(page, true)
    }
    await page.goto(origin + '/users/' + member.id)
    const tabs = page.getByRole('navigation', { name: 'Member details' }).getByRole('button'); await tabs.first().waitFor()
    assert.ok(await page.locator('html.' + theme).count())
    if (role === 'super_admin') {
        await button('Edit personal information').waitFor()
        assert.equal(await page.getByRole('button', { name: /edit profile/i }).count(), viewport.width >= 640 ? 1 : 0)
        assert.equal(await tabs.count(), 7)
        for (let i = 0; i < 7; i++) {
            await tabs.nth(i).click(); await tabs.nth(i).and(page.locator('[aria-pressed=true]')).waitFor()
            if (i === 5) await button('Add Support Note').click()
            await audit(page)
            if (i === 0) { await button('Edit personal information').click(); await audit(page); await button('Cancel').last().click() }
            const colors = await tabs.evaluateAll(els => els.map(el => getComputedStyle(el).backgroundColor))
            if (theme === 'light') assert.ok(colors.every((c, j) => i === j || c !== colors[i]), 'inactive tab matches active background')
        }
    }
    await tabs.nth(1).click()
    const billing = page.getByRole('heading', { name: 'Stripe billing' }).locator('..')
    await billing.getByText('active', { exact: true }).waitFor(); await billing.getByText('tier2 Plan', { exact: true }).waitFor()
    if (role === 'super_admin') {
        await button(/How to use Cancel Subscription/).click(); await page.getByText(/This page cannot cancel billing/).waitFor()
        for (const [action, tier, label] of [['Grant Advanced', 'tier3', 'Advanced'], ['Clear grant', 'none', 'None']]) {
            await button(action).click(); await page.getByText('Current grant: ' + label, { exact: true }).waitFor()
            expected.push(['PATCH', '/rest/v1/profiles', 'eq.' + member.id, { manual_tier: tier }])
        }
    } else assert.equal(await page.getByRole('button', { name: /^(Grant |Clear grant|Edit personal)/i }).count(), 0)
    assert.deepEqual(writes, expected); await page.close()
    console.log('PASS', browser.browserType().name(), viewport.width, theme, role)
}

try {
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            for (const [width, height] of [[375, 812], [768, 1024], [1280, 800]])
                for (const theme of ['light', 'dark']) for (const role of ['super_admin', 'support_admin'])
                    await verify(browser, { width, height }, theme, role)
        } finally { await browser.close() }
    }
} finally { api.stop(true); await mf.dispose() }
