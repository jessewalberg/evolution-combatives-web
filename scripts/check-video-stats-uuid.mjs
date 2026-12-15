/* global URL, Response, Buffer, fetch */
// PROD-3101, PROD-3140, PROD-3165. Exercise the built Worker and the real table against local Supabase responses.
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
const instructorA = id(801), instructorB = id(802), instructorDirectOnly = id(803)
const videoInstructors = [
    { video_id: id(3), instructor_id: instructorA },
    { video_id: id(4), instructor_id: instructorA },
    { video_id: id(3), instructor_id: instructorA },
]
const instructorIdFor = i => (i < 2 ? instructorA : i < 5 ? instructorB : i === 5 ? instructorDirectOnly : null)
const descriptionFor = i => ([0, 2, 4].includes(i) ? 'Guard fundamentals' : 'Mount drill')
const videos = Array.from({ length: 25 }, (_, i) => ({
    id: id(i + 1), title: `Clip ${i + 1}`, description: descriptionFor(i),
    instructor_id: instructorIdFor(i), tier_required: 'tier1', duration_seconds: 30,
    is_published: i < 18, processing_status: i < 18 ? 'ready' : i < 22 ? 'processing' : 'error',
    view_count: 120, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
}))
let adminRole = 'super_admin'
let dataCalls = 0
let writes = 0
const videoGetUrls = []
function splitTopLevel(expr) {
    const parts = []
    let depth = 0, quoted = false, start = 0
    for (let i = 0; i < expr.length; i++) {
        const ch = expr[i]
        if (ch === '"' && expr[i - 1] !== '\\') quoted = !quoted
        else if (!quoted && ch === '(') depth++
        else if (!quoted && ch === ')') depth--
        else if (!quoted && depth === 0 && ch === ',') {
            parts.push(expr.slice(start, i))
            start = i + 1
        }
    }
    parts.push(expr.slice(start))
    return parts
}
function matchesOrGroup(row, raw) {
    const inner = raw.startsWith('(') && raw.endsWith(')') ? raw.slice(1, -1) : raw
    return splitTopLevel(inner).some(clause => {
        let m
        if ((m = /^instructor_id\.eq\.(.+)$/.exec(clause))) return row.instructor_id === m[1]
        if ((m = /^id\.in\.\((.*)\)$/.exec(clause))) return m[1].split(',').filter(Boolean).includes(row.id)
        if ((m = /^(title|description)\.ilike\."%(.*)%"$/.exec(clause))) {
            return String(row[m[1]] ?? '').toLowerCase().includes(m[2].toLowerCase())
        }
        return false
    })
}
function standin(url, method, headers) {
    const parsed = new URL(url)
    const { pathname, searchParams: params } = parsed
    if (pathname === '/auth/v1/user') return Response.json(user)
    if (pathname === '/rest/v1/profiles') {
        const profile = { ...user, admin_role: adminRole, last_login_at: new Date().toISOString() }
        return Response.json(headers.accept?.includes('vnd.pgrst.object') ? profile : [profile])
    }
    // User and profile lookups are expected before validation. Count everything else.
    dataCalls++
    if (pathname === '/rest/v1/video_instructors') {
        const rows = videoInstructors.filter(row => !params.has('instructor_id') || params.get('instructor_id') === `eq.${row.instructor_id}`)
        return Response.json(rows)
    }
    if (pathname !== '/rest/v1/videos') return Response.json([])
    if (method === 'GET' && params.has('id')) {
        const row = videos.find(video => params.get('id') === `eq.${video.id}`)
        return row ? Response.json(row) : Response.json({ code: 'PGRST116' }, { status: 406 })
    }
    if (method === 'GET') videoGetUrls.push(parsed)
    const rows = videos.filter(row =>
        ['is_published', 'processing_status', 'instructor_id'].every(key => !params.has(key) || params.get(key) === `eq.${row[key]}`) &&
        params.getAll('or').every(orParam => matchesOrGroup(row, orParam)))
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
        '?categoryId=not-a-uuid', '?disciplineId=bad', '?instructorId=bad', '?instructorId=not-a-uuid', '?categoryId=',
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

    const expectedSummary = { total: 25, published: 18, processing: 4, error: 3 }
    videoGetUrls.length = 0
    const byInstructor = await get(`?instructorId=${instructorA}`)
    assert.equal(byInstructor.status, 200)
    const byInstructorBody = await byInstructor.json()
    assert.equal(byInstructorBody.success, true)
    assert.deepEqual(byInstructorBody.data.data.map(v => v.id), [id(1), id(2), id(3), id(4)])
    assert.equal(byInstructorBody.data.totalCount, 4)
    assert.deepEqual(byInstructorBody.data.summary, expectedSummary)
    assert.equal(videoGetUrls.length, 1)
    assert.deepEqual(videoGetUrls[0].searchParams.getAll('or'), [`(instructor_id.eq.${instructorA},id.in.(${id(3)},${id(4)}))`])

    videoGetUrls.length = 0
    const directOnly = await get(`?instructorId=${instructorDirectOnly}`)
    assert.equal(directOnly.status, 200)
    const directOnlyBody = await directOnly.json()
    assert.deepEqual(directOnlyBody.data.data.map(v => v.id), [id(6)])
    assert.equal(directOnlyBody.data.totalCount, 1)
    assert.deepEqual(directOnlyBody.data.summary, expectedSummary)
    assert.equal(videoGetUrls.length, 1)
    assert.equal(videoGetUrls[0].searchParams.get('instructor_id'), `eq.${instructorDirectOnly}`)
    assert.deepEqual(videoGetUrls[0].searchParams.getAll('or'), [])

    videoGetUrls.length = 0
    const combined = await get(`?instructorId=${instructorA}&search=guard`)
    assert.equal(combined.status, 200)
    const combinedBody = await combined.json()
    assert.equal(combinedBody.success, true)
    assert.deepEqual(combinedBody.data.data.map(v => v.id), [id(1), id(3)])
    assert.equal(combinedBody.data.totalCount, 2)
    assert.deepEqual(combinedBody.data.summary, expectedSummary)
    assert.equal(videoGetUrls.length, 1)
    assert.deepEqual(videoGetUrls[0].searchParams.getAll('or'), [
        '(title.ilike."%guard%",description.ilike."%guard%")',
        `(instructor_id.eq.${instructorA},id.in.(${id(3)},${id(4)}))`,
    ])
    console.log('PASS instructorId filter (direct + video_instructors, direct-only fallback, unfiltered summary, combined with search)')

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
