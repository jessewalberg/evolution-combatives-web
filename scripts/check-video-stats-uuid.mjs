/* global URL, Response, Buffer, fetch */
// PROD-3101, PROD-3140. Exercise the built Worker and the real table against local Supabase responses.
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { chromium } from '@playwright/test'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { unstable_getMiniflareWorkerOptions } from 'wrangler'

const dist = resolve('dist/server')
const { workerOptions } = unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const user = { id: id(900), email: 'admin@example.invalid', aud: 'authenticated', role: 'authenticated' }
const videos = Array.from({ length: 25 }, (_, i) => ({
    id: id(i + 1), title: `Clip ${i + 1}`, tier_required: 'tier1', duration_seconds: 30,
    is_published: i < 18, processing_status: i < 18 ? 'ready' : i < 22 ? 'processing' : 'error',
    view_count: 120, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
}))
let adminRole = 'super_admin'
let dataCalls = 0
let writes = 0
function standin(url, method, headers) {
    const { pathname, searchParams: params } = new URL(url)
    if (pathname === '/auth/v1/user') return Response.json(user)
    if (pathname === '/rest/v1/profiles') {
        const profile = { ...user, admin_role: adminRole, last_login_at: new Date().toISOString() }
        return Response.json(headers.accept?.includes('vnd.pgrst.object') ? profile : [profile])
    }
    // User and profile lookups are expected before validation. Count everything else.
    dataCalls++
    if (pathname !== '/rest/v1/videos') return Response.json([])
    if (method === 'GET' && params.has('id')) {
        const row = videos.find(video => params.get('id') === `eq.${video.id}`)
        return row ? Response.json(row) : Response.json({ code: 'PGRST116' }, { status: 406 })
    }
    const rows = videos.filter(row => ['is_published', 'processing_status'].every(key =>
        !params.has(key) || params.get(key) === `eq.${row[key]}`))
    if (method === 'PATCH') {
        writes++
        const ids = params.get('id').slice(4, -1).split(',')
        return Response.json(rows.filter(row => ids.includes(row.id)))
    }
    const start = Number(params.get('offset') || 0)
    const page = rows.slice(start, start + Number(params.get('limit') || rows.length))
    return new Response(method === 'HEAD' ? null : JSON.stringify(page), { headers: {
        'content-type': 'application/json', 'content-range': `${start}-${start + page.length - 1}/${rows.length}`,
    } })
}

const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: randomInt(25000, 55001), handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist,
        modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: {
            ...workerOptions.bindings, SUPABASE_URL: 'https://supabase.invalid',
            SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin',
            STRIPE_SECRET_KEY: 'sk_test_standin', STRIPE_WEBHOOK_SECRET: 'whsec_standin',
        },
        outboundService: async req => standin(req.url, req.method, Object.fromEntries(req.headers)),
    }],
}))
let browser
try {
    const { origin } = await mf.ready
    const session = { access_token: 'standin-access', refresh_token: 'standin-refresh', user,
        token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 }
    const name = 'sb-supabase-auth-token', value = 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url')
    const csrf = await fetch(origin + '/api/csrf-token')
    const csrfCookie = csrf.headers.get('set-cookie').split(';')[0]
    const cookie = `${name}=${value}; ${csrfCookie}`
    const { csrfToken } = await csrf.json()
    const get = (suffix, sessionCookie = cookie) => fetch(origin + '/api/content/videos' + suffix, {
        headers: { cookie: sessionCookie },
    })
    const post = (body, sessionCookie = cookie) => fetch(origin + '/api/admin/content', {
        method: 'POST', headers: { cookie: sessionCookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json' },
        body: JSON.stringify(body),
    })
    const malformed = [
        '?categoryId=not-a-uuid', '?disciplineId=bad', '?instructorId=bad', '?categoryId=',
        `?categoryId=${id(1)}&categoryId=bad`, '/not-a-uuid',
        { action: 'deleteVideo', videoId: 'bad' }, { action: 'getVideoAnalytics', videoId: [id(1)] },
        { action: 'updateVideo', videoId: id(1) + 'a' }, { action: 'bulkDeleteVideos', videoIds: [id(1), null] },
        { action: 'bulkUpdateVideoStatus', videoIds: [id(1), 'bad'], updates: { is_published: true } },
    ]
    for (const [role, sessionCookie, expected] of [
        [null, csrfCookie, 401], [null, cookie, 403], ['support_admin', cookie, 403], ['super_admin', cookie, 400],
    ]) {
        adminRole = role
        for (const input of malformed) {
            const res = typeof input === 'string' ? await get(input, sessionCookie) : await post(input, sessionCookie)
            assert.equal(res.status, expected, `${role ?? 'no admin role'}: ${JSON.stringify(input)}`)
            assert.equal((await res.json()).success, false)
            assert.equal(dataCalls, 0, 'malformed request reached a data endpoint beyond auth/profile')
        }
    }
    const detail = await get('/' + id(1))
    assert.equal(detail.status, 200)
    assert.equal((await detail.json()).data.id, id(1))
    assert.equal((await get('/' + id(99))).status, 404)
    assert.equal(dataCalls, 2)
    console.log('PASS auth 401/403 before UUID 400, no video queries on rejection, valid detail 200/404')

    const mixed = await post({ action: 'bulkUpdateVideoStatus', videoIds: [id(1), id(2), id(19)], updates: { is_published: true } })
    assert.equal(mixed.status, 207)
    assert.deepEqual((await mixed.json()).data.failedIds, [id(19)])
    assert.equal(writes, 1)
    console.log('PASS one readiness-guarded batch write')

    browser = await chromium.launch()
    const page = await browser.newPage()
    await page.context().addCookies([{ name, value, url: origin }])
    await page.route('**/*', async route => {
        const req = route.request(), url = new URL(req.url())
        if (url.origin === origin) return route.continue()
        if (url.host !== 'supabase.invalid') return route.abort()
        const res = standin(req.url(), req.method(), req.headers())
        return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() })
    })
    async function cards(first, size, expected) {
        await page.getByText(first, { exact: true }).waitFor()
        assert.equal(await page.locator('tbody tr').count(), size)
        for (const [title, count] of Object.entries(expected)) {
            const heading = page.getByRole('heading', { name: title, exact: true })
            await heading.locator('../../..').getByText(String(count), { exact: true }).waitFor()
        }
    }
    const totals = { 'Total Videos': 25, Published: 18, Processing: 4, Errors: 3 }
    await page.goto(origin + '/dashboard/content/videos')
    await cards('Clip 1', 20, totals)
    await page.getByRole('button', { name: 'Next', exact: true }).click()
    await cards('Clip 21', 5, totals)
    await page.locator('select').nth(2).selectOption('error')
    await cards('Clip 23', 3, totals)
    videos.splice(1)
    await page.reload()
    await cards('Clip 1', 1, { 'Total Videos': 1, Published: 1, Processing: 0, 'Total Views': 120 })
    console.log('PASS Chromium cards 25/18/4/3 on both pages and filtered results, single-page Total Views preserved')
} finally {
    await browser?.close()
    await mf.dispose()
}
