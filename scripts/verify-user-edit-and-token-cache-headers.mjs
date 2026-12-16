import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { URL } from 'node:url'
import { chromium } from '@playwright/test'
import { createServerEntry } from '@tanstack/react-start/server'
import { adminProfileFixture as adminFix, regularUserFixture as memberFix, subscriptionFixture, FIXTURE_TS } from '../e2e/visual/fixtures.ts'

const { Bun, Request, Response, fetch } = globalThis, require = createRequire(import.meta.url)
const STREAM_ID = '0123456789abcdef0123456789abcdef', VIDEO_UUID = '550e8400-e29b-41d4-a716-446655440000'

async function checkHelpers() {
    Object.assign(process.env, { SUPABASE_URL: 'https://supabase.invalid', SUPABASE_ANON_KEY: 'standin' })
    const { toUserEditForm, validateUserProfileSave } = await import('../src/routes/users/$id.tsx')
    assert.deepEqual(toUserEditForm(memberFix), { full_name: memberFix.full_name, email: memberFix.email, badge_number: memberFix.badge_number, department: memberFix.department, rank: memberFix.rank, admin_role: null })
    assert.deepEqual(toUserEditForm(adminFix), { full_name: adminFix.full_name, email: adminFix.email, badge_number: '', department: '', rank: '', admin_role: 'super_admin' })
    assert.deepEqual(validateUserProfileSave({ ...toUserEditForm(memberFix), email: '   ' }, memberFix, adminFix.id), { ok: false, error: 'Email is required' })
    for (const role of [null, 'content_admin'])
        assert.deepEqual(validateUserProfileSave({ ...toUserEditForm(adminFix), admin_role: role }, adminFix, adminFix.id), { ok: false, error: 'You cannot remove your own Super Admin role' })
    assert.deepEqual(
        validateUserProfileSave({ ...toUserEditForm(memberFix), full_name: ' Jane Officer ', department: ' Tactical ', admin_role: 'support_admin' }, memberFix, adminFix.id),
        { ok: true, payload: { full_name: 'Jane Officer', email: memberFix.email, badge_number: memberFix.badge_number, department: 'Tactical', rank: memberFix.rank, admin_role: 'support_admin' } }
    )
}

function createTokenLoopback() {
    const state = { streamStatus: 200 }, user = { id: adminFix.id, role: 'authenticated' }
    const single = (req, row) => req.headers.get('accept')?.includes('vnd.pgrst.object') ? Response.json(row) : Response.json([row])
    const api = Bun.serve({
        hostname: '127.0.0.1', port: 0,
        fetch(req) {
            const { pathname } = new URL(req.url)
            if (pathname.startsWith('/client/v4/accounts/')) {
                if (state.streamStatus !== 200) return Response.json({ success: false, errors: [{ code: 10000, message: 'down' }] }, { status: state.streamStatus })
                const result = pathname.endsWith('/token') ? { token: 'signed-tok' } : { uid: STREAM_ID, requireSignedURLs: true, duration: 30, status: { state: 'ready' } }
                return Response.json({ success: true, errors: [], messages: [], result })
            }
            if (pathname === '/auth/v1/user') return Response.json(user)
            if (pathname === '/rest/v1/profiles') return single(req, { manual_tier: 'tier3' })
            if (pathname === '/rest/v1/subscriptions') return Response.json([])
            if (pathname === '/rest/v1/videos') return single(req, { id: VIDEO_UUID, tier_required: 'none', cloudflare_video_id: STREAM_ID, title: 'T', is_published: true })
            return Response.json({ error: 'unexpected' }, { status: 500 })
        },
    })
    return { api, state }
}

const callHandler = (handler, request) => createServerEntry({ fetch: (req) => handler({ request: req }) }).fetch(request)

async function checkTokenCacheHeaders() {
    const { api, state } = createTokenLoopback(), realFetch = globalThis.fetch
    globalThis.fetch = (input, init) => {
        const url = new URL(typeof input === 'string' ? input : input.url ?? String(input))
        return realFetch(url.hostname === 'api.cloudflare.com' ? api.url.origin + url.pathname : input, init)
    }
    Object.assign(process.env, {
        VITE_SUPABASE_URL: api.url.origin, SUPABASE_URL: api.url.origin,
        VITE_SUPABASE_ANON_KEY: 'standin', SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin',
        CLOUDFLARE_ACCOUNT_ID: 'acct', CLOUDFLARE_API_TOKEN: 'standin', CLOUDFLARE_CUSTOMER_SUBDOMAIN: 'customer.example',
    })
    try {
        const { GET: getCsrf } = await import('../src/server/csrf-token.ts'), { POST: postWeb } = await import('../src/server/video/signed-url.ts'), { POST: postMobile } = await import('../src/server/mobile/video-signed-url.ts')
        const csrfOk = await callHandler(getCsrf, new Request('https://evolutioncombatives.com/api/csrf-token'))
        assert.deepEqual([csrfOk.status, csrfOk.headers.get('cache-control')], [200, 'no-store'])
        const csrfBody = await csrfOk.json()
        assert.deepEqual([csrfBody.success, csrfBody.csrfToken.length], [true, 64])
        const csrfErr = await getCsrf({ request: new Request('https://evolutioncombatives.com/api/csrf-token') })
        assert.deepEqual([csrfErr.status, csrfErr.headers.get('cache-control')], [500, 'no-store'])
        const auth = { 'content-type': 'application/json', authorization: 'Bearer standin', 'x-mobile-client': 'test' }
        for (const handler of [postWeb, postMobile]) {
            for (const [streamStatus, headers, body, expected] of [
                [200, auth, { videoId: STREAM_ID }, 200], [200, { 'content-type': 'application/json' }, { videoId: STREAM_ID }, 401],
                [200, auth, { videoId: 'bad!' }, 400], [503, auth, { videoId: STREAM_ID }, 503],
            ]) {
                state.streamStatus = streamStatus
                const res = await callHandler(handler, new Request('http://localhost/api/v', { method: 'POST', headers, body: JSON.stringify(body) }))
                assert.deepEqual([res.status, res.headers.get('cache-control')], [expected, 'no-store'])
            }
        }
    } finally { globalThis.fetch = realFetch; await api.stop(true) }
}

function createUiBackend() {
    const now = new Date().toISOString(), admin = { ...adminFix, last_login_at: now, last_activity_at: now }, member = { ...memberFix }, writes = []
    const row = { id: 'fixture', user_id: member.id, created_at: FIXTURE_TS }
    const tables = {
        profiles: [admin, member], subscriptions: [subscriptionFixture],
        questions: [{ ...row, title: 'Q', content: 'Body', status: 'answered', upvotes: 1 }],
        user_progress: [{ ...row, last_watched_at: FIXTURE_TS, completed: true, progress_percentage: 100 }],
        support_notes: [{ ...row, type: 'note', content: 'Note', admin_name: 'Admin' }],
        payment_records: [{ ...row, amount: 1, currency: 'usd', status: 'succeeded', payment_method: 'card' }],
    }
    const user = { id: admin.id, email: admin.email, role: 'authenticated', aud: 'authenticated' }
    const applyPatch = (pathname, idParam, body) => {
        const target = tables.profiles.find((p) => 'eq.' + p.id === idParam)
        if (pathname === '/rest/v1/profiles' && target && body) Object.assign(target, body)
    }
    const api = Bun.serve({
        hostname: '127.0.0.1', port: randomInt(25000, 35000),
        async fetch(req) {
            const { pathname, searchParams } = new URL(req.url)
            if (pathname === '/auth/v1/user') return Response.json(user)
            if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
                const body = await req.json().catch(() => null), idParam = searchParams.get('id')
                writes.push({ method: req.method, pathname, idParam, body }); applyPatch(pathname, idParam, body)
            }
            const rows = (tables[pathname.split('/').pop()] ?? []).filter((r) => [...searchParams].every(([k, v]) => !v.startsWith('eq.') || r[k] === v.slice(3)))
            return Response.json(req.headers.get('accept')?.includes('vnd.pgrst.object') ? rows[0] ?? null : rows)
        },
    })
    return { api, admin, member, user, writes }
}

async function checkUserEditUi() {
    const dist = resolve('dist/server'), { Miniflare, convertV4MiniflareOptions } = require('miniflare')
    const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
    delete workerOptions.analyticsEngineDatasets; delete workerOptions.modulesRules
    const sbOrigins = new Set([workerOptions.bindings?.SUPABASE_URL, 'https://supabase.invalid'].filter(Boolean))
    const primarySb = workerOptions.bindings?.SUPABASE_URL || 'https://supabase.invalid'
    const { api, admin, member, user, writes } = createUiBackend()
    const chunks = readdirSync(dist, { recursive: true }).filter((f) => /\.m?js$/.test(f) && f !== 'index.js')
    const mf = new Miniflare(convertV4MiniflareOptions({
        host: '127.0.0.1', port: randomInt(35000, 55000), handleStructuredLogs: () => {},
        workers: [{
            ...workerOptions, name: 'app', modulesRoot: dist, modules: ['index.js', ...chunks].map((f) => ({ type: 'ESModule', path: join(dist, f) })),
            bindings: { ...workerOptions.bindings, SUPABASE_URL: primarySb, SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin' },
            outboundService: (req) => sbOrigins.has(new URL(req.url).origin) ? fetch(api.url.origin + new URL(req.url).pathname + new URL(req.url).search, req) : new Response(null, { status: 599 }),
        }],
    }))
    const browser = await chromium.launch()
    try {
        const { origin } = await mf.ready
        const session = { user, access_token: 'standin', refresh_token: 'standin', token_type: 'bearer', expires_at: Date.now() / 1000 + 3600 }
        const cookieVal = 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url')
        const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' }); page.setDefaultTimeout(8000)
        await page.context().addCookies([...sbOrigins].map((o) => ({ name: `sb-${new URL(o).hostname.split('.')[0]}-auth-token`, url: origin, value: cookieVal })))
        await page.routeWebSocket('**/*', (socket) => socket.close())
        await page.route('**/*', async (route) => {
            const url = new URL(route.request().url())
            if (url.origin === origin) return route.continue()
            if (!sbOrigins.has(url.origin)) return route.abort()
            await route.fulfill({ response: await route.fetch({ url: api.url.origin + url.pathname + url.search }) })
        })
        await page.goto(origin + '/users/' + member.id)
        await page.getByRole('button', { name: 'Edit personal information', exact: true }).click()
        const vals = await Promise.all(['Full Name', 'Email', 'Badge Number', 'Department', 'Rank', 'Admin role'].map((l) => page.getByLabel(l).inputValue()))
        assert.deepEqual(vals, [memberFix.full_name, memberFix.email, memberFix.badge_number, memberFix.department, memberFix.rank, ''])
        await page.getByLabel('Department').fill('  Tactical Unit  ')
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
        await page.getByText('Tactical Unit', { exact: true }).waitFor()
        assert.deepEqual(writes, [{ method: 'PATCH', pathname: '/rest/v1/profiles', idParam: 'eq.' + member.id, body: { full_name: memberFix.full_name, email: memberFix.email, badge_number: memberFix.badge_number, department: 'Tactical Unit', rank: memberFix.rank, admin_role: null } }])
        writes.length = 0
        await page.goto(origin + '/users/' + admin.id)
        await page.getByRole('button', { name: 'Edit personal information', exact: true }).click()
        assert.deepEqual([await page.getByLabel('Email').inputValue(), await page.getByLabel('Admin role').inputValue()], [adminFix.email, 'super_admin'])
        await page.getByLabel('Admin role').selectOption('')
        await page.getByRole('button', { name: 'Save Changes', exact: true }).click()
        await page.getByText('You cannot remove your own Super Admin role').waitFor()
        assert.deepEqual(writes, []); await page.close()
    } finally { await browser.close(); api.stop(true); await mf.dispose() }
}

await checkHelpers(); await checkTokenCacheHeaders(); await checkUserEditUi()
console.log('User profile edit seeding/guards and token Cache-Control: no-store verified')
