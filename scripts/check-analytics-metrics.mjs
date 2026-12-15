/* global URL, Response, Buffer, fetch */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { SUBSCRIPTION_MONTHLY_CENTS, tierMonthlyCents } from '../src/lib/shared/subscription-pricing.ts'

const EXPECTED_PRICING = { none: 0, free: 0, tier1: 1999, tier2: 2999, tier3: 3999, beginner: 1999, intermediate: 2999, advanced: 3999 }
assert.deepEqual(SUBSCRIPTION_MONTHLY_CENTS, EXPECTED_PRICING, 'shared SUBSCRIPTION_MONTHLY_CENTS must match canonical mobile pricing')
for (const [tier, cents] of Object.entries(EXPECTED_PRICING)) assert.equal(tierMonthlyCents(tier), cents, `tierMonthlyCents(${tier})`)
for (const unknown of [null, undefined, '', 'unknown', 'toString', '__proto__']) assert.equal(tierMonthlyCents(unknown), 0, `tierMonthlyCents(${String(unknown)})`)
for (const consumer of ['src/server/dashboard/metrics.ts', 'src/routes/analytics.tsx']) {
    const src = readFileSync(resolve(consumer), 'utf8')
    assert.match(src, /from\s+['"]@\/src\/lib\/shared\/subscription-pricing['"]/, `${consumer} must import shared subscription pricing`)
    assert.doesNotMatch(src, /\b(?:const|let|var|function)\s+(?:SUBSCRIPTION_MONTHLY_CENTS|tierMonthlyCents)\b/, `${consumer} must not redefine subscription pricing helpers`)
    assert.doesNotMatch(src, /\b(?:1999|2999|3999)\b/, `${consumer} must not duplicate tier cent literals`)
}
const dist = resolve('dist/server'), require = createRequire(resolve('package.json')), { Miniflare, convertV4MiniflareOptions } = require('miniflare'), { chromium } = require('@playwright/test')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json')); delete workerOptions.analyticsEngineDatasets; delete workerOptions.modulesRules
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, USER = { id: uid(900), email: 'admin@standin.invalid', aud: 'authenticated', role: 'authenticated' }
const db = { profiles: [], subscriptions: [], videos: [], questions: [], user_progress: [] }
function handleSupabase(urlStr, method, headers) {
    const u = new URL(urlStr), sp = u.searchParams, single = (headers['accept'] || '').includes('vnd.pgrst.object')
    const reply = (rows) => single ? (rows[0] ? Response.json(rows[0]) : Response.json({ code: 'PGRST116' }, { status: 406 })) : new Response(method === 'HEAD' ? null : JSON.stringify(rows), { headers: { 'content-type': 'application/json', 'content-range': rows.length ? `0-${rows.length - 1}/${rows.length}` : '*/0' } })
    if (u.pathname === '/auth/v1/user') return (headers['authorization'] || '').includes('standin-access') ? Response.json(USER) : Response.json({ msg: 'unauth' }, { status: 401 })
    if (u.pathname === '/rest/v1/profiles') return reply(sp.get('id') === `eq.${USER.id}` ? [{ id: USER.id, email: USER.email, admin_role: 'super_admin', is_active: true, last_login_at: new Date().toISOString() }] : db.profiles)
    if (u.pathname === '/rest/v1/subscriptions') { if (sp.get('user_id') === `eq.${USER.id}`) return reply([]); const s = sp.get('status')?.replace(/^eq\./, ''), matched = s ? db.subscriptions.filter((r) => r.status === s) : db.subscriptions, off = Number(sp.get('offset') || 0), lim = Math.min(Number(sp.get('limit') || 1000), 1000); return reply(matched.slice(off, off + lim)) }
    if (u.pathname === '/rest/v1/questions') { const s = sp.get('status')?.replace(/^eq\./, ''); return reply(s ? db.questions.filter((r) => r.status === s) : db.questions) }
    if (u.pathname === '/rest/v1/videos') return reply(db.videos)
    if (u.pathname === '/rest/v1/user_progress') { const g = sp.get('last_watched_at')?.replace(/^gte\./, ''); return reply(g ? db.user_progress.filter((r) => Date.parse(r.last_watched_at) >= Date.parse(g)) : db.user_progress) }
    return reply([])
}
const chunks = readdirSync(dist, { recursive: true }).filter((f) => /\.m?js$/.test(f) && f !== 'index.js')
const mf = new Miniflare(convertV4MiniflareOptions({ host: '127.0.0.1', port: 0, handleStructuredLogs: () => {}, workers: [{ ...workerOptions, name: 'app', modulesRoot: dist, modules: ['index.js', ...chunks].map((f) => ({ type: 'ESModule', path: join(dist, f) })), bindings: { ...workerOptions.bindings, SUPABASE_URL: 'https://supabase.invalid', SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin', STRIPE_SECRET_KEY: 'sk_test_standin', STRIPE_WEBHOOK_SECRET: 'whsec_standin' }, outboundService: (req) => handleSupabase(req.url, req.method, Object.fromEntries(req.headers)) }] }))
let browser
try {
    const { origin } = await mf.ready, sessionVal = `base64-${Buffer.from(JSON.stringify({ access_token: 'standin-access', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'standin-refresh', user: USER })).toString('base64url')}`
    const clientRef = new URL(workerOptions.bindings?.VITE_SUPABASE_URL || 'https://supabase.invalid').hostname.split('.')[0], cookieNames = [...new Set(['sb-supabase-auth-token', `sb-${clientRef}-auth-token`])], authCookie = cookieNames.map((n) => `${n}=${sessionVal}`).join('; ')
    const getMetrics = async (authed = true) => { const res = await fetch(`${origin}/api/dashboard/metrics`, { headers: authed ? { cookie: authCookie } : {} }); return { status: res.status, body: await res.json() } }
    assert.equal((await getMetrics(false)).status, 401)
    const r1 = await getMetrics(), r2 = await getMetrics(); assert.equal(r1.status, 200, JSON.stringify(r1.body)); assert.deepEqual(r1.body.data, r2.body.data)
    const e = r1.body.data; assert.equal(e.monthlyRevenue, 0); assert.equal(e.pendingQA, 0); assert.equal(e.revenueGrowth, 0); assert.equal(e.engagementGrowth, 0); assert.equal(e.systemAlerts, 0)
    browser = await chromium.launch(); const ctx = await browser.newContext({ acceptDownloads: true })
    await ctx.addCookies(cookieNames.map((name) => ({ name, value: sessionVal, url: origin })))
    await ctx.route('**/*', async (r) => {
        const req = r.request(), u = new URL(req.url())
        if (u.origin === origin) return r.continue()
        if (u.host !== 'supabase.invalid' && !u.host.endsWith('.supabase.co')) return r.abort()
        const res = handleSupabase(req.url(), req.method(), req.headers()); return r.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) })
    })
    const page = await ctx.newPage(), openExport = async () => { const btn = page.getByRole('button', { name: /^export$/i }); await btn.focus(); await page.keyboard.press('Enter') }
    const downloadItem = async (label) => { await openExport(); const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: label }).click()]); return { name: dl.suggestedFilename(), text: readFileSync(await dl.path(), 'utf8') } }
    await page.goto(`${origin}/analytics`); await page.getByRole('heading', { name: /analytics dashboard/i }).waitFor({ state: 'visible' }); const ej1 = JSON.parse((await downloadItem('Export Data as JSON')).text)
    await page.reload(); await page.getByRole('heading', { name: /analytics dashboard/i }).waitFor({ state: 'visible' }); const ej2 = JSON.parse((await downloadItem('Export Data as JSON')).text)
    for (const k of ['totalRevenue', 'revenueGrowth', 'userGrowth', 'engagementRate', 'currentActiveUsers', 'revenueOverTime', 'userGrowthOverTime', 'subscriptionBreakdown']) assert.deepEqual(ej1[k], ej2[k], k)
    assert.equal(ej1.totalRevenue, 0); assert.equal(ej1.currentActiveUsers, 0); assert.equal(ej1.subscriptionBreakdown.reduce((s, t) => s + t.count, 0), 0); assert.equal(ej1.revenueOverTime.filter((p) => p.revenue > 0).length, 0)
    const nowIso = new Date().toISOString(); db.profiles.push({ id: uid(1), created_at: nowIso, last_login_at: nowIso }, { id: uid(2), created_at: nowIso, last_login_at: null })
    for (let i = 0; i < 1005; i++) db.subscriptions.push({ id: uid(1000 + i), tier: 'tier3', status: 'canceled', created_at: nowIso, current_period_end: nowIso, canceled_at: nowIso })
    db.subscriptions.push({ id: uid(11), tier: 'tier1', status: 'active', created_at: nowIso, current_period_end: nowIso, canceled_at: null }, { id: uid(12), tier: 'tier2', status: 'active', created_at: nowIso, current_period_end: nowIso, canceled_at: null }, { id: uid(13), tier: 'tier3', status: 'active', created_at: nowIso, current_period_end: nowIso, canceled_at: null })
    db.questions.push({ id: uid(21), status: 'pending' }, { id: uid(22), status: 'pending' }, { id: uid(23), status: 'pending' }, { id: uid(24), status: 'answered' })
    db.videos.push({ id: uid(31), title: 'Clinches & Retention', created_at: nowIso, processing_status: 'ready', view_count: 42, duration_seconds: 300 })
    db.user_progress.push({ id: uid(41), user_id: uid(1), video_id: uid(31), progress_seconds: 120, completed: true, last_watched_at: nowIso }, { id: uid(42), user_id: uid(2), video_id: uid(31), progress_seconds: 180, completed: false, last_watched_at: nowIso })
    const popDash = (await getMetrics()).body.data; assert.equal(popDash.monthlyRevenue, 89.97); assert.equal(popDash.activeSubscriptions, 3); assert.equal(popDash.pendingQA, 3); assert.equal(popDash.avgEngagementTime, 150)
    await page.reload(); await page.getByText('$89.97').waitFor({ state: 'visible' }); await openExport(); const menuLabels = (await page.getByRole('menuitem').allTextContents()).map((s) => s.trim()); assert.deepEqual(menuLabels, ['Export Data as CSV', 'Export Data as JSON']); await page.keyboard.press('Escape')
    for (const label of menuLabels) {
        const dl = await downloadItem(label); assert.ok(dl.text.length > 50, `${label} non-empty`)
        if (dl.name.endsWith('.csv')) assert.ok(dl.text.includes('Est. Monthly Plan Value (USD),89.97') && dl.text.includes('Tier 1 ($19.99/mo),1,19.99') && dl.text.includes('Clinches & Retention'))
        else { const p = JSON.parse(dl.text); assert.equal(p.totalRevenue, popDash.monthlyRevenue); assert.equal(p.activeSubscriptions, 3); assert.equal(p.revenueOverTime.at(-1).revenue, 89.97); assert.equal(p.currentActiveUsers, 2) }
    }
    await page.reload(); await page.getByText('$89.97').waitFor({ state: 'visible' }); await page.evaluate(() => { globalThis.URL.createObjectURL = () => { throw new Error('blocked') } })
    await openExport(); await page.getByRole('menuitem', { name: 'Export Data as CSV' }).click(); await page.getByText('Export failed. Please try again.').waitFor({ state: 'visible' }); assert.equal(await page.getByText(/Analytics report downloaded/i).count(), 0)
    console.log('PASS PROD-3125/3126/3127/3152 shared pricing + Worker API + Chromium analytics & export proof')
} finally { await browser?.close(); await mf.dispose() }
