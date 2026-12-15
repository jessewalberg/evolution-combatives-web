/* global URL, Response, Buffer */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const dist = resolve('dist/server'), clientAssets = resolve('dist/client/assets'), require = createRequire(resolve('package.json'))
const { Miniflare, convertV4MiniflareOptions } = require('miniflare'), { chromium } = require('@playwright/test')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets; delete workerOptions.modulesRules
const clientJs = readdirSync(clientAssets).filter((f) => f.endsWith('.js')).map((f) => readFileSync(join(clientAssets, f), 'utf8')).join('\n')
const sbUrl = clientJs.includes('https://supabase.invalid') ? 'https://supabase.invalid' : String(workerOptions.bindings?.VITE_SUPABASE_URL || 'https://supabase.invalid')
const sbHost = new URL(sbUrl).host, cookieName = `sb-${sbHost.split('.')[0]}-auth-token`, uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const profiles = Array.from({ length: 101 }, (_, i) => {
    const ts = new Date((i === 51 ? 50 : i) * 1000).toISOString()
    return { id: uid(i), full_name: `Member${i}`, email: `fixture${i}@example.invalid`, admin_role: i === 100 ? 'super_admin' : null, is_active: true, manual_tier: 'none', subscription_tier: 'none', created_at: ts, updated_at: ts, last_active: ts, last_login_at: i === 100 ? new Date().toISOString() : ts }
})
const ADMIN = { id: uid(100), email: 'fixture100@example.invalid', aud: 'authenticated', role: 'authenticated' }
const progressRows = [{ id: uid(9000), user_id: uid(100), video_id: uid(7000), progress_percentage: 100, completed: true, last_watched_at: '2026-01-02T00:00:00.000Z' }, ...Array.from({ length: 51 }, (_, i) => ({ id: uid(5000 + i), user_id: uid(0), video_id: uid(6000 + i), progress_percentage: i === 0 ? 49 : 100, completed: true, last_watched_at: new Date((i + 1) * 1000).toISOString() }))]
const questionRows = Array.from({ length: 21 }, (_, i) => ({ id: uid(8000 + i), user_id: uid(0), title: `Question ${i + 1}`, content: `Body ${i + 1}`, status: 'answered', upvotes: 0, created_at: new Date((i + 1) * 1000).toISOString() }))
let failProgress = false, failProgressAggPage = false, failQuestionsAggPage = false
const rangeStart = (sp, headers) => headers['range'] ? Number(headers['range'].replace(/^[a-z]+=/i, '').split('-')[0]) : Number(sp.get('offset') || 0)
const matchExpr = (v, e) => e.startsWith('eq.') ? String(v) === e.slice(3) : e.startsWith('in.(') ? e.slice(4, -1).split(',').map((s) => s.replace(/^"|"$/g, '')).includes(String(v)) : true
const filterRows = (list, sp) => list.filter((row) => [...sp].every(([k, v]) => ['select', 'order', 'offset', 'limit', 'columns'].includes(k) ? true : matchExpr(row[k], v)))
function serveTable(rows, sp, headers, method) {
    const single = (headers['accept'] || '').includes('vnd.pgrst.object'), matched = filterRows(rows, sp)
    if (single) return matched[0] ? Response.json(matched[0]) : Response.json({ code: 'PGRST116' }, { status: 406 })
    const orders = (sp.get('order') || '').split(',').filter(Boolean).map((o) => o.split('.'))
    const sorted = [...matched].sort((a, b) => { for (const [c, d] of orders) if (a[c] !== b[c]) return (a[c] < b[c] ? -1 : 1) * (d === 'asc' ? 1 : -1); return 0 })
    const off = Number(sp.get('offset') || 0), [from, to] = headers['range'] ? headers['range'].replace(/^[a-z]+=/i, '').split('-').map(Number) : [off, off + Number(sp.get('limit') || sorted.length) - 1]
    const page = sorted.slice(from, to + 1)
    return new Response(method === 'HEAD' ? null : JSON.stringify(page), { headers: { 'content-type': 'application/json', 'content-range': page.length ? `${from}-${from + page.length - 1}/${sorted.length}` : `*/${sorted.length}` } })
}
async function handleSupabase(urlStr, method, headers) {
    const u = new URL(urlStr), sp = u.searchParams
    if (u.pathname === '/auth/v1/user') return (headers['authorization'] || '').includes('standin-access') ? Response.json(ADMIN) : Response.json({ msg: 'unauth' }, { status: 401 })
    if (u.pathname === '/rest/v1/profiles') return serveTable(profiles, sp, headers, method)
    if (u.pathname === '/rest/v1/user_progress') return (failProgress || (failProgressAggPage && rangeStart(sp, headers) >= 50)) ? Response.json({ message: 'progress unavailable' }, { status: 500 }) : serveTable(progressRows, sp, headers, method)
    if (u.pathname === '/rest/v1/questions') return (failQuestionsAggPage && rangeStart(sp, headers) >= 20) ? Response.json({ message: 'questions unavailable' }, { status: 500 }) : serveTable(questionRows, sp, headers, method)
    return serveTable([], sp, headers, method)
}
const chunks = readdirSync(dist, { recursive: true }).filter((f) => /\.m?js$/.test(f) && f !== 'index.js')
const mf = new Miniflare(convertV4MiniflareOptions({ host: '127.0.0.1', port: 0, handleStructuredLogs: () => {}, workers: [{ ...workerOptions, name: 'app', modulesRoot: dist, modules: ['index.js', ...chunks].map((f) => ({ type: 'ESModule', path: join(dist, f) })), bindings: { ...workerOptions.bindings, SUPABASE_URL: sbUrl, SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin', STRIPE_SECRET_KEY: 'sk_test_standin', STRIPE_WEBHOOK_SECRET: 'whsec_standin' }, async outboundService(req) { return new URL(req.url).host === sbHost ? handleSupabase(req.url, req.method, Object.fromEntries(req.headers)) : new Response(null, { status: 599 }) } }] }))
let browser
try {
    const { origin } = await mf.ready, cookieVal = `base64-${Buffer.from(JSON.stringify({ access_token: 'standin-access', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'standin-refresh', user: ADMIN })).toString('base64url')}`
    browser = await chromium.launch(); const ctx = await browser.newContext({ acceptDownloads: true }); await ctx.addCookies([{ name: cookieName, value: cookieVal, url: origin }])
    await ctx.route('**/*', async (r) => { const req = r.request(), u = new URL(req.url()); if (u.origin === origin) return r.continue(); if (u.host !== sbHost) return r.abort(); const res = await handleSupabase(req.url(), req.method(), req.headers()); return r.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) }) })
    const page = await ctx.newPage(); page.setDefaultTimeout(5000); await page.goto(`${origin}/users`); await page.getByRole('heading', { name: 'Users (101)', exact: true }).waitFor({ state: 'visible' }); await page.waitForTimeout(350)
    await page.getByRole('button', { name: '3', exact: true }).click(); await page.getByText('Showing 41-60 of 101 results').waitFor({ state: 'visible' }); await page.getByText('fixture50@example.invalid').waitFor({ state: 'visible' })
    await page.getByRole('button', { name: '5', exact: true }).click(); await page.getByText('Showing 81-100 of 101 results').waitFor({ state: 'visible' })
    await page.getByRole('button', { name: 'Next', exact: true }).click(); await page.getByText('Showing 101-101 of 101 results').waitFor({ state: 'visible' }); await page.getByText('fixture0@example.invalid').waitFor({ state: 'visible' })
    const search = page.getByPlaceholder('Search users...', { exact: true })
    await search.fill('fixture0@example.invalid'); await page.getByRole('heading', { name: 'Users (1)', exact: true }).waitFor({ state: 'visible' }); await page.getByText('Member0').waitFor({ state: 'visible' })
    await search.fill('Member0'); await page.getByRole('heading', { name: 'Users (1)', exact: true }).waitFor({ state: 'visible' }); await page.getByText('fixture0@example.invalid').waitFor({ state: 'visible' })
    await page.getByRole('button', { name: 'Clear All', exact: true }).click(); await page.getByRole('heading', { name: 'Users (101)', exact: true }).waitFor({ state: 'visible' }); await page.getByText('fixture100@example.invalid').waitFor({ state: 'visible' })
    await page.locator('tr', { hasText: 'fixture100@example.invalid' }).locator('input[type="checkbox"]').check()
    const [dlOk] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Export \(1\)$/i }).click()])
    const csvOk = readFileSync(await dlOk.path(), 'utf8').trim().split('\n'); assert.equal(csvOk.length, 2); assert.match(csvOk[1], /"fixture100@example\.invalid".*"100\.0%","100\.0%"/)
    failProgress = true; await page.locator('tr', { hasText: 'fixture100@example.invalid' }).locator('input[type="checkbox"]').check()
    const [dlErr] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^Export \(1\)$/i }).click()])
    const csvErr = readFileSync(await dlErr.path(), 'utf8').trim().split('\n'); assert.match(csvErr[1], /"fixture100@example\.invalid".*"unavailable","unavailable"/); failProgress = false
    const watchedCard = page.locator('div', { has: page.getByText('Videos Watched', { exact: true }) }).first(), questionsCard = page.locator('div', { has: page.getByText('Questions Asked', { exact: true }) }).first()
    failProgressAggPage = true; await page.goto(`${origin}/users/${uid(0)}`); await page.getByRole('heading', { name: 'Member0', exact: true }).first().waitFor({ state: 'visible' })
    await watchedCard.getByText('Unavailable', { exact: true }).waitFor({ state: 'visible' }); await questionsCard.getByText('21', { exact: true }).waitFor({ state: 'visible' })
    await page.getByRole('button', { name: /^Progress$/i }).click(); await page.getByText('Unknown Video').first().waitFor({ state: 'visible' }); assert.equal(await page.getByText('100.0%', { exact: true }).count(), 0)
    failProgressAggPage = false; failQuestionsAggPage = true; await page.reload(); await page.getByRole('heading', { name: 'Member0', exact: true }).first().waitFor({ state: 'visible' })
    await watchedCard.getByText('51', { exact: true }).waitFor({ state: 'visible' }); await questionsCard.getByText('Unavailable', { exact: true }).waitFor({ state: 'visible' })
    await page.getByRole('button', { name: /^Q&A$/i }).click(); await page.getByText('Question 21', { exact: true }).waitFor({ state: 'visible' })
    failQuestionsAggPage = false; await page.reload(); await page.getByRole('heading', { name: 'Member0', exact: true }).first().waitFor({ state: 'visible' })
    await watchedCard.getByText('51', { exact: true }).waitFor({ state: 'visible' }); await watchedCard.getByText('51 completed', { exact: true }).waitFor({ state: 'visible' })
    await questionsCard.getByText('21', { exact: true }).waitFor({ state: 'visible' }); await questionsCard.getByText('21 answered', { exact: true }).waitFor({ state: 'visible' })
    await page.getByRole('button', { name: /^Progress$/i }).click(); await page.getByText('99.0%', { exact: true }).waitFor({ state: 'visible' })
    console.log('PASS PROD-3128/3129/3130 Chromium + loopback Worker integration proof')
} finally { await browser?.close(); await mf.dispose() }
