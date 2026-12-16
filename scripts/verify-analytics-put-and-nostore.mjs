import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { URL } from 'node:url'
import { json } from '../src/lib/http.ts'

const { Response, fetch } = globalThis
const require = createRequire(resolve('package.json'))
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { chromium } = require('@playwright/test')
const dist = resolve('dist/server')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules

function checkJsonHelper() {
    const def = json({ ok: true })
    assert.equal(def.headers.get('content-type'), 'application/json')
    assert.equal(def.headers.get('cache-control'), 'no-store')
    const custom = json({ ok: true }, { headers: { 'Cache-Control': 'private, max-age=60' } })
    assert.equal(custom.headers.get('cache-control'), 'private, max-age=60')
}

const uid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const USER = { id: uid(900), email: 'admin@standin.invalid', aud: 'authenticated', role: 'authenticated' }
const TARGET_ID = uid(50)
const DISC_ID = uid(51)
const nowIso = new Date().toISOString()
const videos = [
    { id: uid(31), title: 'Clinches & Retention', created_at: nowIso, processing_status: 'ready', view_count: 140, duration_seconds: 300 },
    { id: uid(32), title: 'Ground Control Basics', created_at: nowIso, processing_status: 'ready', view_count: 85, duration_seconds: 240 },
]
const writes = []

async function handleOutbound(urlStr, method, headers, bodyText) {
    const u = new URL(urlStr)
    if (u.hostname === 'api.cloudflare.com') {
        return Response.json({ success: true, errors: [], messages: [], result: { uid: '0123456789abcdef0123456789abcdef', uploadURL: 'https://upload.example.invalid/signed' } })
    }
    const single = (headers['accept'] || '').includes('vnd.pgrst.object')
    const reply = (rows) => single
        ? (rows[0] ? Response.json(rows[0]) : Response.json({ code: 'PGRST116' }, { status: 406 }))
        : new Response(method === 'HEAD' ? null : JSON.stringify(rows), { headers: { 'content-type': 'application/json', 'content-range': rows.length ? `0-${rows.length - 1}/${rows.length}` : '*/0' } })
    if (u.pathname === '/auth/v1/user') return (headers['authorization'] || '').includes('standin-access') ? Response.json(USER) : Response.json({ msg: 'unauth' }, { status: 401 })
    if (u.pathname === '/rest/v1/profiles') return reply([{ id: USER.id, email: USER.email, admin_role: 'super_admin', is_active: true, created_at: nowIso, last_login_at: nowIso }])
    if (method === 'PATCH' && (u.pathname === '/rest/v1/categories' || u.pathname === '/rest/v1/disciplines')) {
        const payload = JSON.parse(bodyText || '{}')
        writes.push({ path: u.pathname, payload })
        return reply([{ id: TARGET_ID, ...payload }])
    }
    if (u.pathname === '/rest/v1/videos') return reply(videos)
    if (u.pathname === '/rest/v1/user_progress') return reply([{ id: uid(41), user_id: USER.id, video_id: uid(31), progress_seconds: 180, completed: true, last_watched_at: nowIso }])
    return reply([])
}

async function checkPutAndHeaders(origin, cookie, csrf) {
    const authHeaders = { cookie, 'content-type': 'application/json', 'x-csrf-token': csrf }
    const badPayloads = [
        { name: '   ' }, { slug: '' }, { subscription_tier_required: 'beginner' },
        { sort_order: 'not-a-number' }, { is_active: 'yes' }, { description: 123 }, { color: 42 }, { icon: {} }, {},
    ]
    for (const resource of ['categories', 'disciplines']) {
        const url = `${origin}/api/content/${resource}/${TARGET_ID}`
        const cases = resource === 'categories' ? [...badPayloads, { discipline_id: 'not-a-uuid' }] : badPayloads
        for (const payload of cases) {
            const res = await fetch(url, { method: 'PUT', headers: authHeaders, body: JSON.stringify(payload) })
            assert.equal(res.status, 400, `${resource} PUT ${JSON.stringify(payload)}`)
            assert.equal(res.headers.get('cache-control'), 'no-store')
            if (Object.keys(payload).length === 0) assert.equal((await res.json()).error, 'No valid fields provided for update')
        }
        assert.equal(writes.length, 0, `${resource} rejected payloads must not write`)
        const okBody = { name: '  Ground Control  ', slug: '  ground-control  ', description: null, color: '#2563EB', icon: null, subscription_tier_required: 'tier2', sort_order: 2, is_active: true }
        if (resource === 'categories') okBody.discipline_id = DISC_ID
        const okRes = await fetch(url, { method: 'PUT', headers: authHeaders, body: JSON.stringify(okBody) })
        assert.equal(okRes.status, 200, `${resource} valid PUT`)
        assert.equal(okRes.headers.get('cache-control'), 'no-store')
        assert.equal(writes.length, 1)
        assert.equal(writes[0].payload.name, 'Ground Control')
        assert.equal(writes[0].payload.slug, 'ground-control')
        writes.length = 0
    }
    const uploadRes = await fetch(`${origin}/api/cloudflare/upload`, { method: 'POST', headers: authHeaders, body: JSON.stringify({ action: 'getUploadUrl' }) })
    assert.equal(uploadRes.status, 200)
    assert.equal(uploadRes.headers.get('cache-control'), 'no-store')
    const metricsRes = await fetch(`${origin}/api/dashboard/metrics`, { headers: { cookie } })
    assert.equal(metricsRes.status, 200)
    assert.equal(metricsRes.headers.get('cache-control'), 'no-store')
    const anonRes = await fetch(`${origin}/api/dashboard/metrics`)
    assert.equal(anonRes.status, 401)
    assert.equal(anonRes.headers.get('cache-control'), 'no-store')
}

async function checkAnalyticsChart(origin, cookieNames, sessionVal) {
    const browser = await chromium.launch()
    try {
        const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } })
        await ctx.addCookies(cookieNames.map((name) => ({ name, value: sessionVal, url: origin })))
        await ctx.route('**/*', async (route) => {
            const req = route.request(), u = new URL(req.url())
            if (u.origin === origin) return route.continue()
            if (u.host !== 'supabase.invalid' && !u.host.endsWith('.supabase.co')) return route.abort()
            const res = await handleOutbound(req.url(), req.method(), req.headers(), req.postData())
            return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) })
        })
        const page = await ctx.newPage()
        await page.goto(`${origin}/analytics`)
        const card = page.locator('div', { has: page.getByText('Top Video Performance', { exact: true }) }).filter({ has: page.locator('.recharts-wrapper') }).last()
        await card.locator('.recharts-bar-rectangle').first().waitFor({ state: 'visible', timeout: 15000 })
        const bars = card.locator('.recharts-bar-rectangle')
        assert.equal(await bars.count(), 2, 'Top Video Performance should render 2 horizontal bars')
        for (let i = 0; i < 2; i++) {
            const box = await bars.nth(i).boundingBox()
            assert.ok(box && box.width > 0 && box.height > 0, `Bar ${i} should have positive dimensions`)
        }
        const yTicks = (await card.locator('.recharts-yAxis-tick-labels tspan').allTextContents()).join(' ')
        const hasTitle = yTicks.includes('Clinches & Retention') && yTicks.includes('Ground Control Basics')
        assert.equal(hasTitle, true, `Y-axis should render video titles, got: ${yTicks}`)
    } finally {
        await browser.close()
    }
}

checkJsonHelper()
const chunks = readdirSync(dist, { recursive: true }).filter((f) => /\.m?js$/.test(f) && f !== 'index.js')
const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: 0, handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist,
        modules: ['index.js', ...chunks].map((f) => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: {
            ...workerOptions.bindings, SUPABASE_URL: 'https://supabase.invalid', SUPABASE_ANON_KEY: 'standin',
            SUPABASE_SERVICE_ROLE_KEY: 'standin', CLOUDFLARE_ACCOUNT_ID: 'acct-standin',
            CLOUDFLARE_API_TOKEN: 'token-standin', CLOUDFLARE_CUSTOMER_SUBDOMAIN: 'customer.example',
        },
        outboundService: async (req) => handleOutbound(req.url, req.method, Object.fromEntries(req.headers), req.method === 'PATCH' ? await req.text() : null),
    }],
}))
try {
    const { origin } = await mf.ready
    const sessionVal = `base64-${Buffer.from(JSON.stringify({ access_token: 'standin-access', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, refresh_token: 'standin-refresh', user: USER })).toString('base64url')}`
    const clientRef = new URL(workerOptions.bindings?.VITE_SUPABASE_URL || 'https://supabase.invalid').hostname.split('.')[0]
    const cookieNames = [...new Set(['sb-supabase-auth-token', `sb-${clientRef}-auth-token`])]
    const csrf = randomBytes(32).toString('hex')
    const cookie = [...cookieNames.map((n) => `${n}=${sessionVal}`), `csrf-token=${csrf}`].join('; ')
    await checkPutAndHeaders(origin, cookie, csrf)
    await checkAnalyticsChart(origin, cookieNames, sessionVal)
    console.log('PASS PROD-3487/3488/3489 json no-store + Worker PUT validation + Top Video Performance chart')
} finally {
    await mf.dispose()
}
