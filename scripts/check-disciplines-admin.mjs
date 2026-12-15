/* global URL, Response, Buffer, fetch, window, localStorage, document */
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium, webkit } from '@playwright/test'

const dist = resolve('dist/server'), require = createRequire(resolve('package.json'))
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets; delete workerOptions.modulesRules
const axePath = require.resolve('axe-core/axe.min.js')
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, NOW = '2026-12-15T12:00:00.000Z'
const USER = { id: uid(900), email: 'admin@standin.invalid', aud: 'authenticated', role: 'authenticated' }

let currentRole = 'super_admin', emptyMode = false, postCalls = 0, putCalls = 0
const createdPayloads = []
const seedDisciplines = () => [
    { id: uid(101), name: 'Combatives', slug: 'combatives', description: 'Close-quarters combatives', color: '#2563EB', subscription_tier_required: 'tier1', sort_order: 1, is_active: true, created_at: NOW, updated_at: NOW },
    { id: uid(102), name: 'Firearms', slug: 'firearms', description: 'Duty weapon retention', color: '#16A34A', subscription_tier_required: 'tier2', sort_order: 2, is_active: true, created_at: NOW, updated_at: NOW },
    { id: uid(103), name: 'CQB', slug: 'cqb', description: 'Structure clearing', color: '#CA8A04', subscription_tier_required: 'tier3', sort_order: 3, is_active: false, created_at: NOW, updated_at: NOW },
    { id: uid(104), name: 'Foundations', slug: 'foundations', description: 'Core movement drills', color: '#475569', subscription_tier_required: 'none', sort_order: 4, is_active: true, created_at: NOW, updated_at: NOW },
]
let disciplines = seedDisciplines()
const categories = [
    { id: uid(201), discipline_id: uid(101), name: 'Striking', slug: 'striking', sort_order: 1, is_active: true },
    { id: uid(202), discipline_id: uid(101), name: 'Clinch', slug: 'clinch', sort_order: 2, is_active: true },
    { id: uid(203), discipline_id: uid(102), name: 'Retention', slug: 'retention', sort_order: 1, is_active: true },
    { id: uid(204), discipline_id: uid(104), name: 'Stance', slug: 'stance', sort_order: 1, is_active: true },
]
const videos = [
    { id: uid(301), category_id: uid(201) }, { id: uid(302), category_id: uid(201) }, { id: uid(303), category_id: uid(202) },
    { id: uid(304), category_id: uid(203) }, { id: uid(305), category_id: uid(203) },
]

function handleSupabase(urlStr, method, headers, bodyText) {
    const u = new URL(urlStr), sp = u.searchParams, single = (headers['accept'] || '').includes('vnd.pgrst.object')
    const reply = (rows, status = 200) => single
        ? (rows[0] ? Response.json(rows[0], { status }) : Response.json({ code: 'PGRST116' }, { status: 406 }))
        : Response.json(rows, { status })
    if (u.pathname === '/auth/v1/user') {
        return (headers['authorization'] || '').includes('standin-access') ? Response.json(USER) : Response.json({ msg: 'unauth' }, { status: 401 })
    }
    if (u.pathname === '/rest/v1/profiles') {
        return reply([{ id: USER.id, email: USER.email, full_name: 'Test Admin', admin_role: currentRole, is_active: true, last_login_at: NOW }])
    }
    if (u.pathname === '/rest/v1/disciplines') {
        if (method === 'POST') {
            postCalls++; const payload = JSON.parse(bodyText || '{}'); createdPayloads.push(payload)
            const row = { id: uid(500 + createdPayloads.length), ...payload }; disciplines.push(row); return reply([row], 201)
        }
        if (method === 'PATCH') {
            putCalls++; const payload = JSON.parse(bodyText || '{}'), id = (sp.get('id') || '').replace(/^eq\./, '')
            const row = disciplines.find((d) => d.id === id); if (row) Object.assign(row, payload); return reply(row ? [row] : [])
        }
        if (emptyMode) return reply([])
        const select = sp.get('select') || '*', withCats = select.includes('categories'), withVideos = /categories\s*\([\s\S]*videos\s*\(/.test(select)
        return reply([...disciplines].sort((a, b) => a.sort_order - b.sort_order).map((d) => !withCats ? d : ({
            ...d,
            categories: categories.filter((c) => c.discipline_id === d.id).map((c) => withVideos
                ? { ...c, videos: videos.filter((v) => v.category_id === c.id).map((v) => ({ id: v.id })) } : { ...c }),
        })))
    }
    return Response.json([])
}

const chunks = readdirSync(dist, { recursive: true }).filter((f) => /\.m?js$/.test(f) && f !== 'index.js')
const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: randomInt(25000, 55001), handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist,
        modules: ['index.js', ...chunks].map((f) => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: { ...workerOptions.bindings, SUPABASE_URL: 'https://supabase.invalid', SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin', STRIPE_SECRET_KEY: 'sk_test_standin', STRIPE_WEBHOOK_SECRET: 'whsec_standin' },
        async outboundService(req) { return handleSupabase(req.url, req.method, Object.fromEntries(req.headers), req.method === 'GET' || req.method === 'HEAD' ? '' : await req.text()) },
    }],
}))

async function assertAxeClean(page, label) {
    const violations = await page.evaluate(async () => {
        await Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {})))
        const res = await window.axe.run(document, { runOnly: { type: 'rule', values: ['color-contrast', 'heading-order'] } })
        return res.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => ({ target: n.target, summary: n.failureSummary })) }))
    })
    assert.deepEqual(violations, [], `${label} axe violations: ${JSON.stringify(violations)}`)
}

async function openPage(browser, origin, cookieValue, theme, viewport) {
    const ctx = await browser.newContext({ colorScheme: theme, viewport, serviceWorkers: 'block' })
    await ctx.addCookies([{ name: 'sb-supabase-auth-token', value: cookieValue, url: origin }])
    await ctx.addInitScript((t) => localStorage.setItem('evolution-combatives-theme', t), theme)
    await ctx.addInitScript({ path: axePath })
    await ctx.routeWebSocket('**/*', (ws) => ws.close())
    await ctx.route('**/*', async (route) => {
        const req = route.request(), u = new URL(req.url())
        if (u.origin === origin) return route.continue()
        if (u.host !== 'supabase.invalid') return route.abort()
        const res = handleSupabase(req.url(), req.method(), req.headers(), req.postData() || '')
        return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) })
    })
    const page = await ctx.newPage(); page.setDefaultTimeout(15000)
    await page.goto(`${origin}/dashboard/content/disciplines`)
    await page.locator('html[data-hydrated="true"]').waitFor()
    return { ctx, page }
}

try {
    const { origin } = await mf.ready
    const session = { access_token: 'standin-access', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'standin-refresh', user: USER }
    const cookieValue = `base64-${Buffer.from(JSON.stringify(session)).toString('base64url')}`
    const apiRes = await fetch(`${origin}/api/content/disciplines`, { headers: { cookie: `sb-supabase-auth-token=${cookieValue}` } })
    assert.equal(apiRes.status, 200)
    assert.equal((await apiRes.json()).data[0].categories.reduce((s, c) => s + (c.videos?.length || 0), 0), 3, 'Worker API must include category videos')

    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch(), engineName = engine.name()
        try {
            for (const theme of ['light', 'dark']) {
                for (const vp of [{ width: 375, height: 812 }, { width: 1280, height: 800 }]) {
                    disciplines = seedDisciplines(); currentRole = 'super_admin'; emptyMode = false
                    const tag = `${engineName} ${theme} ${vp.width}x${vp.height}`
                    const { ctx, page } = await openPage(browser, origin, cookieValue, theme, vp)
                    try {
                        await page.getByText('Combatives').waitFor({ state: 'visible' })
                        assert.equal(await page.locator('html').evaluate((el) => el.classList.contains('dark')), theme === 'dark', `${tag} html.dark`)
                        const rowCells = async (name) => (await page.locator('tbody tr', { hasText: name }).locator('td').allInnerTexts()).map((t) => t.trim())
                        const [c1, c2, c3, c4] = await Promise.all(['Combatives', 'Firearms', 'CQB', 'Foundations'].map(rowCells))
                        assert.deepEqual([c1[2], c1[3], c1[4]], ['Tier 1 ($19.99)', '2', '3'], `${tag} Combatives tier/cats/videos`)
                        assert.deepEqual([c2[2], c2[3], c2[4]], ['Tier 2 ($29.99)', '1', '2'], `${tag} Firearms tier/cats/videos`)
                        assert.equal(c3[2], 'Tier 3 ($39.99)', `${tag} tier3 label`)
                        assert.equal(c4[2], 'Free', `${tag} free label`)
                        const popHeadings = await page.locator('h1, h2, h3, h4, h5, h6').evaluateAll((els) => els.map((el) => [el.tagName, (el.textContent || '').trim()]))
                        assert.deepEqual(popHeadings.map(([h]) => h), ['H1', 'H2'], `${tag} populated headings`)
                        assert.equal(popHeadings[0][1], 'Disciplines'); assert.match(popHeadings[1][1], /^Disciplines Management/)
                        await assertAxeClean(page, `${tag} populated`)

                        emptyMode = true; await page.reload()
                        await page.getByRole('heading', { name: 'No disciplines found', level: 3 }).waitFor({ state: 'visible' })
                        const emptyHeadings = await page.locator('h1, h2, h3, h4, h5, h6').evaluateAll((els) => els.map((el) => [el.tagName, (el.textContent || '').trim()]))
                        assert.deepEqual(emptyHeadings, [['H1', 'Disciplines'], ['H2', 'Disciplines Management'], ['H3', 'No disciplines found']], `${tag} empty headings`)
                        await assertAxeClean(page, `${tag} empty`); emptyMode = false
                    } finally { await ctx.close() }
                }
            }

            // Whitespace-only Name/Slug rejection + valid trimmed submission
            disciplines = seedDisciplines(); currentRole = 'super_admin'; emptyMode = false; postCalls = 0; putCalls = 0; createdPayloads.length = 0
            let mutateReqs = 0
            const { ctx: formCtx, page: formPage } = await openPage(browser, origin, cookieValue, 'light', { width: 1280, height: 800 })
            try {
                formPage.on('request', (r) => { if (r.url().includes('/api/content/disciplines') && (r.method() === 'POST' || r.method() === 'PUT')) mutateReqs++ })
                await formPage.getByText('Combatives').waitFor({ state: 'visible' })
                await formPage.getByRole('button', { name: 'Create Discipline' }).click()
                const dialog = formPage.getByRole('dialog', { name: 'Create Discipline' }); await dialog.waitFor({ state: 'visible' })
                const nameInput = dialog.getByLabel(/^Name/), slugInput = dialog.getByLabel(/^Slug/), submitBtn = dialog.getByRole('button', { name: 'Create Discipline' })
                await nameInput.fill('   '); assert.equal(await slugInput.inputValue(), ''); await slugInput.fill('   ')
                await dialog.getByText('Name is required and cannot be blank.').waitFor({ state: 'visible' })
                await dialog.getByText('Slug is required and cannot be blank.').waitFor({ state: 'visible' })
                assert.equal(await submitBtn.isDisabled(), true); await assertAxeClean(formPage, `${engineName} dialog whitespace`)
                assert.equal(mutateReqs, 0); assert.equal(postCalls, 0)

                await nameInput.fill('  Grappling  '); assert.equal(await slugInput.inputValue(), 'grappling')
                await slugInput.fill('  grappling-arts  '); assert.equal(await submitBtn.isDisabled(), false); await submitBtn.click()
                await formPage.getByText('Grappling', { exact: true }).waitFor({ state: 'visible' })
                assert.equal(mutateReqs, 1); assert.equal(postCalls, 1)
                assert.deepEqual([createdPayloads[0].name, createdPayloads[0].slug], ['Grappling', 'grappling-arts'])

                await formPage.locator('tbody tr', { hasText: 'Combatives' }).getByRole('button', { name: 'Edit discipline' }).click()
                const editDialog = formPage.getByRole('dialog', { name: 'Edit Discipline' }); await editDialog.waitFor({ state: 'visible' })
                await editDialog.getByLabel(/^Name/).fill('   ')
                await editDialog.getByText('Name is required and cannot be blank.').waitFor({ state: 'visible' })
                assert.equal(await editDialog.getByRole('button', { name: 'Update Discipline' }).isDisabled(), true); assert.equal(putCalls, 0)
            } finally { await formCtx.close() }

            // support_admin RBAC hides Create, Edit, and Delete discipline buttons
            disciplines = seedDisciplines(); currentRole = 'support_admin'; emptyMode = false
            const { ctx: rbacCtx, page: rbacPage } = await openPage(browser, origin, cookieValue, 'light', { width: 1280, height: 800 })
            try {
                await rbacPage.getByText('Combatives').waitFor({ state: 'visible' })
                for (const label of ['Create Discipline', 'Edit discipline', 'Delete discipline']) {
                    assert.equal(await rbacPage.getByRole('button', { name: label }).count(), 0, `${engineName} support_admin ${label}`)
                }
            } finally { await rbacCtx.close() }

            console.log(`PASS ${engineName} light/dark 375x812+1280x800 counts, pricing, axe a11y, whitespace guard, and support_admin RBAC`)
        } finally { await browser.close() }
    }
} finally { await mf.dispose() }
