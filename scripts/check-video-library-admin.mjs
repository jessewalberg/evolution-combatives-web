/* global URL, Response, Buffer, fetch */
// Built Worker + Chromium integration proof for PROD-3077, PROD-3078, PROD-3079, PROD-3080.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const dist = resolve('dist/server'), require = createRequire(resolve('package.json'))
const { Miniflare, convertV4MiniflareOptions } = require('miniflare'), { chromium } = require('@playwright/test')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets; delete workerOptions.modulesRules
const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, USER = { id: uid(900), email: 'admin@standin.invalid', aud: 'authenticated', role: 'authenticated' }
let currentRole = 'super_admin', directProgressDeletes = 0
const disciplines = [{ id: uid(801), name: 'Combatives', sort_order: 1 }, { id: uid(802), name: 'Firearms', sort_order: 2 }]
const categories = [{ id: uid(701), name: 'Striking', discipline_id: uid(801), sort_order: 1 }, { id: uid(702), name: 'Retention', discipline_id: uid(802), sort_order: 2 }]
const videos = Array.from({ length: 105 }, (_, i) => ({
    id: uid(i + 1), title: i + 1 === 103 ? 'Row 103 Legacy Drill' : `Row ${String(i + 1).padStart(3, '0')}`, description: `Clip ${i + 1}`,
    category_id: i + 1 === 103 ? uid(702) : uid(701), cloudflare_video_id: `cf${i + 1}`, duration_seconds: 90, tier_required: i + 1 === 103 ? 'tier3' : 'tier1',
    processing_status: i + 1 === 103 ? 'error' : i + 1 === 3 ? 'processing' : 'ready', is_published: i === 0, view_count: i + 1, sort_order: i + 1,
    created_at: new Date(Date.UTC(2026, 0, 1, 0, 0, 1000 - i)).toISOString(), updated_at: '2026-01-01T00:00:00.000Z',
}))
let progress = [1, 2, 4, 5, 8, 9].map((n) => ({ id: uid(500 + n), user_id: uid(901), video_id: uid(n), progress_percentage: 80, completed: false }))
const failDeleteIds = new Set([uid(4), uid(8)])
const matchExpr = (v, e) => e.startsWith('eq.') ? String(v) === e.slice(3) : e.startsWith('in.(') ? e.slice(4, -1).split(',').map((s) => s.replace(/^"|"$/g, '')).includes(String(v))
    : e.startsWith('ilike.') ? String(v ?? '').toLowerCase().includes(e.slice(6).replace(/^"|"$/g, '').replace(/\\(["\\])/g, '$1').replace(/^%|%$/g, '').replace(/\\%/g, '%').replace(/\\_/g, '_').toLowerCase()) : true
const filterRows = (list, sp) => list.filter((row) => [...sp].every(([k, v]) => ['select', 'order', 'offset', 'limit', 'columns'].includes(k) ? true
    : k === 'or' ? (v.match(/[a-z_]+\.ilike\."(?:\\.|[^"])*"/g) || []).some((p) => matchExpr(row[p.slice(0, p.indexOf('.'))], p.slice(p.indexOf('.') + 1))) : matchExpr(row[k], v)))
async function handleSupabase(urlStr, method, headers, bodyText) {
    const u = new URL(urlStr), sp = u.searchParams, single = (headers['accept'] || '').includes('vnd.pgrst.object')
    const reply = (rows, total = rows.length, from = 0) => single ? (rows[0] ? Response.json(rows[0]) : Response.json({ code: 'PGRST116' }, { status: 406 }))
        : new Response(method === 'HEAD' ? null : JSON.stringify(rows), { headers: { 'content-type': 'application/json', 'content-range': rows.length ? `${from}-${from + rows.length - 1}/${total}` : `*/${total}` } })
    if (u.pathname === '/auth/v1/user') return (headers['authorization'] || '').includes('standin-access') ? Response.json(USER) : Response.json({ msg: 'unauth' }, { status: 401 })
    if (u.pathname === '/rest/v1/profiles') return reply([{ id: USER.id, email: USER.email, admin_role: currentRole, last_login_at: new Date().toISOString() }])
    if (u.pathname === '/rest/v1/disciplines') return reply(disciplines)
    if (u.pathname === '/rest/v1/categories') return reply(filterRows(categories, sp).map((c) => ({ ...c, disciplines: disciplines.find((d) => d.id === c.discipline_id) })))
    if (u.pathname === '/rest/v1/user_progress' && method === 'DELETE') { directProgressDeletes++; return reply([]) }
    if (u.pathname !== '/rest/v1/videos') return new Response('[]', { headers: { 'content-type': 'application/json' } })
    const matched = filterRows(videos, sp)
    if (method === 'PATCH') { const patch = JSON.parse(bodyText || '{}'); matched.forEach((r) => Object.assign(r, patch)); return reply(matched) }
    if (method === 'DELETE') {
        if (matched.some((r) => failDeleteIds.has(r.id))) return Response.json({ code: 'XX000', message: 'db failure' }, { status: 500 })
        const ids = new Set(matched.map((r) => r.id)); for (let i = videos.length - 1; i >= 0; i--) if (ids.has(videos[i].id)) videos.splice(i, 1)
        progress = progress.filter((p) => !ids.has(p.video_id)); return reply(matched)
    }
    const orders = (sp.get('order') || 'created_at.desc').split(',').map((o) => o.split('.'))
    const sorted = [...matched].sort((a, b) => { for (const [c, d] of orders) if (a[c] !== b[c]) return (a[c] < b[c] ? -1 : 1) * (d === 'asc' ? 1 : -1); return 0 })
    const off = Number(sp.get('offset') || 0), [from, to] = headers['range'] ? headers['range'].replace('bytes=', '').split('-').map(Number) : [off, off + Number(sp.get('limit') || sorted.length) - 1]
    return reply(sorted.slice(from, to + 1).map((v) => { const cat = categories.find((c) => c.id === v.category_id); return { ...v, categories: cat && { ...cat, disciplines: disciplines.find((d) => d.id === cat.discipline_id) } } }), sorted.length, from)
}
const chunks = readdirSync(dist, { recursive: true }).filter((f) => /\.m?js$/.test(f) && f !== 'index.js')
const mf = new Miniflare(convertV4MiniflareOptions({ host: '127.0.0.1', port: 0, handleStructuredLogs: () => {}, workers: [{ ...workerOptions, name: 'app', modulesRoot: dist, modules: ['index.js', ...chunks].map((f) => ({ type: 'ESModule', path: join(dist, f) })), bindings: { ...workerOptions.bindings, SUPABASE_URL: 'https://supabase.invalid', SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin', STRIPE_SECRET_KEY: 'sk_test_standin', STRIPE_WEBHOOK_SECRET: 'whsec_standin' }, async outboundService(req) { return handleSupabase(req.url, req.method, Object.fromEntries(req.headers), req.method === 'PATCH' ? await req.text() : '') } }] }))
let browser
try {
    const { origin } = await mf.ready, authCookie = `sb-supabase-auth-token=base64-${Buffer.from(JSON.stringify({ access_token: 'standin-access', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'standin-refresh', user: USER })).toString('base64url')}`
    const csrfRes = await fetch(`${origin}/api/csrf-token`, { headers: { cookie: authCookie } }), csrfCookie = (csrfRes.headers.get('set-cookie') || '').split(';')[0], { csrfToken } = await csrfRes.json()
    const api = async (m, p, b, authed = true, csrf = true) => { const res = await fetch(`${origin}${p}`, { method: m, headers: { ...(authed ? { cookie: `${authCookie}; ${csrfCookie}` } : {}), ...(b ? { 'content-type': 'application/json' } : {}), ...(csrf && m !== 'GET' ? { 'x-csrf-token': csrfToken } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { status: res.status, body: await res.json() } }
    assert.equal((await api('GET', '/api/content/videos', null, false)).status, 401); assert.equal((await api('POST', '/api/admin/content', { action: 'fetchContentStats' }, true, false)).status, 403)
    currentRole = 'support_admin'; assert.equal((await api('POST', '/api/admin/content', { action: 'bulkDeleteVideos', videoIds: [uid(1)] })).status, 403); currentRole = 'super_admin'
    const [p1, p2, p6] = await Promise.all([1, 2, 6].map(async (p) => (await api('GET', `/api/content/videos?page=${p}&pageSize=20`)).body.data))
    assert.equal(p1.count, 105); assert.equal(p1.totalPages, 6); assert.equal(new Set([...p1.data, ...p2.data, ...p6.data].map((v) => v.id)).size, 45); assert.ok(p6.data.some((v) => v.id === uid(103)))
    for (const q of ['processingStatus=error', `disciplineId=${uid(802)}`, 'requiredTier=tier3', 'searchQuery=Row+103+Legacy']) assert.equal((await api('GET', `/api/content/videos?${q}`)).body.data.data[0]?.id, uid(103), q)
    assert.equal((await api('GET', `/api/content/videos?search=${encodeURIComponent(`Legacy%,id.eq.${uid(1)}`)}`)).body.data.count, 0)
    const pubReady = await api('POST', '/api/admin/content', { action: 'bulkUpdateVideoStatus', videoIds: [uid(2)], updates: { is_published: true, tier_required: 'tier3' } })
    assert.equal(pubReady.status, 200); assert.equal(videos.find((v) => v.id === uid(2)).is_published, true); assert.equal(videos.find((v) => v.id === uid(2)).tier_required, 'tier1')
    const pubUnready = await api('POST', '/api/admin/content', { action: 'bulkUpdateVideoStatus', videoIds: [uid(3)], updates: { is_published: true } })
    assert.equal(pubUnready.status, 422); assert.deepEqual(pubUnready.body.data.failedIds, [uid(3)]); assert.equal(videos.find((v) => v.id === uid(3)).is_published, false); assert.equal((await api('POST', '/api/admin/content', { action: 'updateVideo', videoId: uid(3), updates: { is_published: true } })).status, 400)
    assert.equal((await api('POST', '/api/admin/content', { action: 'bulkUpdateVideoStatus', videoIds: [uid(1)], updates: { is_published: false } })).status, 200); assert.equal(videos.find((v) => v.id === uid(1)).is_published, false); assert.equal(videos.find((v) => v.id === uid(1)).processing_status, 'ready')
    assert.equal((await api('POST', '/api/admin/content', { action: 'deleteVideo', videoId: uid(4) })).status, 500); assert.ok(progress.some((p) => p.video_id === uid(4))); assert.equal((await api('POST', '/api/admin/content', { action: 'bulkDeleteVideos', videoIds: [uid(4)] })).status, 422)
    const delMix = await api('POST', '/api/admin/content', { action: 'bulkDeleteVideos', videoIds: [uid(5), uid(4)] })
    assert.equal(delMix.status, 207); assert.deepEqual(delMix.body.data.failedIds, [uid(4)]); assert.ok(!progress.some((p) => p.video_id === uid(5)) && progress.some((p) => p.video_id === uid(4)))
    failDeleteIds.delete(uid(4)); assert.equal((await api('POST', '/api/admin/content', { action: 'bulkDeleteVideos', videoIds: [uid(4)] })).status, 200); assert.ok(!progress.some((p) => p.video_id === uid(4)) && directProgressDeletes === 0)
    browser = await chromium.launch(); const ctx = await browser.newContext({ acceptDownloads: true }); await ctx.addCookies([{ name: 'sb-supabase-auth-token', value: authCookie.split('=')[1], url: origin }])
    await ctx.route('**/*', async (r) => { const req = r.request(), u = new URL(req.url()); if (u.origin === origin) return r.continue(); if (u.host !== 'supabase.invalid') return r.abort(); const res = await handleSupabase(req.url(), req.method(), req.headers(), req.postData() || ''); return r.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) }) })
    const page = await ctx.newPage(); page.on('dialog', (d) => d.accept()); await page.goto(`${origin}/dashboard/content/videos`); await page.getByText('Row 001').waitFor({ state: 'visible' })
    await page.getByRole('button', { name: 'Next', exact: true }).click(); await page.getByText('Row 023').waitFor({ state: 'visible' }); await page.locator('select').nth(2).selectOption('error'); await page.getByText('Row 103 Legacy Drill').waitFor({ state: 'visible' })
    await page.getByRole('button', { name: 'Clear All' }).click(); await page.getByText('Row 001').waitFor({ state: 'visible' })
    const [dl] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /^export$/i }).click()]); assert.equal(readFileSync(await dl.path(), 'utf8').trim().split('\n').length, 104)
    await page.locator('tr', { hasText: 'Row 007' }).locator('button').last().click(); await page.getByRole('menuitem', { name: 'Publish Video' }).click(); await page.getByText('Videos updated successfully').waitFor({ state: 'visible' }); assert.equal(videos.find((v) => v.id === uid(7)).is_published, true)
    await page.locator('tr', { hasText: 'Row 003' }).locator('input[type="checkbox"]').check(); await page.getByRole('button', { name: 'Publish Selected' }).click(); await page.getByText('Failed to update videos').waitFor({ state: 'visible' }); assert.equal(await page.locator('tr', { hasText: 'Row 003' }).locator('input[type="checkbox"]').isChecked(), true)
    await page.locator('tr', { hasText: 'Row 006' }).locator('input[type="checkbox"]').check(); await page.getByRole('button', { name: 'Publish Selected' }).click(); await page.getByText('1 updated, 1 failed').waitFor({ state: 'visible' })
    assert.equal(await page.locator('tr', { hasText: 'Row 003' }).locator('input[type="checkbox"]').isChecked(), true); assert.equal(await page.locator('tr', { hasText: 'Row 006' }).locator('input[type="checkbox"]').isChecked(), false)
    await page.locator('tr', { hasText: 'Row 003' }).locator('input[type="checkbox"]').uncheck(); await page.locator('tr', { hasText: 'Row 008' }).locator('input[type="checkbox"]').check(); await page.locator('tr', { hasText: 'Row 009' }).locator('input[type="checkbox"]').check()
    await page.getByRole('button', { name: 'Delete Selected' }).click(); await page.getByText('1 deleted, 1 failed').waitFor({ state: 'visible' }); assert.equal(await page.locator('tr', { hasText: 'Row 008' }).locator('input[type="checkbox"]').isChecked(), true); assert.ok(progress.some((p) => p.video_id === uid(8)) && !progress.some((p) => p.video_id === uid(9)))
    console.log('PASS PROD-3077/3078/3079/3080 Worker API + Chromium UI integration proof')
} finally { await browser?.close(); await mf.dispose() }
