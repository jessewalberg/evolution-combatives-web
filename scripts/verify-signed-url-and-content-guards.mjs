// PROD-3421/3422/3423: the real handlers and services against loopback Supabase, PostgREST and Stream servers.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { URL } from 'node:url'
import { createServerEntry } from '@tanstack/react-start/server'

const { Bun, Request, Response } = globalThis
const ID = '0123456789abcdef0123456789abcdef'
const UUID = '550e8400-e29b-41d4-a716-446655440000'
const user = { id: '550e8400-e29b-41d4-a716-446655440002', role: 'authenticated' }
const session = { user, access_token: 'standin', refresh_token: 'standin', expires_at: Date.now() / 1000 + 3600 }
const cookie = 'sb-127-auth-token=base64-' + Buffer.from(JSON.stringify(session)).toString('base64url')
const state = { private: true, details: 200, detailsMsg: 'x', emptyDetails: false, settingsStatus: 200, tokenStatus: 200, failSubs: false, failCount: false, calls: [], tokenBodies: [], writes: 0 }

const single = (request, row) => request.headers.get('accept')?.includes('vnd.pgrst.object') ? Response.json(row) : Response.json(row ? [row] : [])

function stream(request, path) {
    const route = request.method + ' /stream' + path.replace(ID, '{id}')
    state.calls.push(route)
    const ok = (result) => Response.json({ success: true, errors: [], messages: [], result })
    if (route === 'GET /stream/{id}') {
        if (state.details !== 200) {
            if (state.emptyDetails) return new Response(null, { status: state.details })
            return Response.json({ success: false, errors: [{ code: state.details === 404 ? 10003 : 10000, message: state.detailsMsg }] }, { status: state.details })
        }
        return ok({ uid: ID, requireSignedURLs: state.private, duration: 42, status: { state: 'ready' } })
    }
    if (route === 'POST /stream/{id}') {
        if (state.settingsStatus !== 200) return Response.json({ success: false, errors: [{ code: 10000, message: 's' }] }, { status: state.settingsStatus })
        return ok({ uid: ID, requireSignedURLs: true })
    }
    if (state.tokenStatus !== 200) return Response.json({ success: false, errors: [{ code: 10000, message: 't' }] }, { status: state.tokenStatus })
    return request.json().then((body) => { state.tokenBodies.push(body); return ok({ token: 'token' + state.tokenBodies.length }) })
}

async function server(request) {
    const { pathname, searchParams } = new URL(request.url)
    if (pathname.startsWith('/client/v4/accounts/')) return stream(request, pathname.replace(/^.*\/stream/, ''))
    if (pathname === '/auth/v1/user') return Response.json(user)
    if (request.method === 'HEAD' && pathname.startsWith('/rest/v1/')) {
        const fail = state.failCount && searchParams.get('processing_status') === 'eq.processing'
        return new Response(null, { status: fail ? 503 : 200, headers: { 'content-range': '*/7' } })
    }
    if (request.method === 'GET' && pathname === '/rest/v1/profiles') {
        return searchParams.get('select') === 'manual_tier' ? single(request, { manual_tier: 'tier3' }) : Response.json({ admin_role: 'content_admin' })
    }
    if (request.method === 'GET' && pathname === '/rest/v1/subscriptions') {
        return state.failSubs ? new Response('not json', { status: 400 }) : Response.json([])
    }
    if (request.method === 'GET' && pathname === '/rest/v1/videos') {
        return single(request, { id: UUID, tier_required: 'none', cloudflare_video_id: ID, title: 'T', is_published: true, processing_status: 'processing' })
    }
    state.writes++
    return Response.json({ message: 'unexpected write' }, { status: 500 })
}

function reset(overrides = {}) {
    Object.assign(state, { private: true, details: 200, detailsMsg: 'x', emptyDetails: false, settingsStatus: 200, tokenStatus: 200, failSubs: false, failCount: false, calls: [], tokenBodies: [], writes: 0 }, overrides)
}

async function post(handler, body, headers) {
    const entry = createServerEntry({ fetch: (request) => handler({ request }) })
    const request = new Request('http://localhost/api/x', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
    const response = await entry.fetch(request)
    return { status: response.status, body: await response.json() }
}

async function checkSignedUrls() {
    const mobile = (await import('../src/server/mobile/video-signed-url.ts')).POST
    const web = (await import('../src/server/video/signed-url.ts')).POST
    const headers = { authorization: 'Bearer standin', 'x-mobile-client': 'test' }
    for (const handler of [mobile, web]) {
        reset()
        let res = await post(handler, { videoId: ID }, headers)
        assert.equal(res.status, 200)
        assert.deepEqual(state.calls, ['GET /stream/{id}', 'POST /stream/{id}/token'], 'private HLS makes two Stream calls')
        assert.equal(res.body.data.signed_url, 'https://customer.example/token1/manifest/video.m3u8')
        assert.equal(res.body.data.thumbnail_url, 'https://customer.example/token1/thumbnails/thumbnail.jpg')
        assert.equal(res.body.data.duration, 42)
        assert.equal(state.tokenBodies[0].downloadable, false)

        reset({ private: false })
        res = await post(handler, { videoId: ID }, headers)
        assert.equal(res.status, 200)
        assert.deepEqual(state.calls, ['GET /stream/{id}', 'POST /stream/{id}', 'POST /stream/{id}/token'], 'a public video is made private once')

        reset()
        res = await post(handler, { videoId: ID, format: 'mp4' }, headers)
        assert.deepEqual(state.tokenBodies.map((b) => b.downloadable), [true, false], 'the mp4 thumbnail keeps its own token')
        assert.match(res.body.data.signed_url, /token1\/downloads/)
        assert.match(res.body.data.thumbnail_url, /token2\/thumbnails/)

        for (const [overrides, status] of [
            [{ details: 503 }, 503], [{ details: 500 }, 503], [{ details: 429 }, 503],
            [{ details: 404 }, 404], [{ details: 404, emptyDetails: true }, 404],
            [{ details: 401 }, 500], [{ details: 403, detailsMsg: 'Account Not Found' }, 500],
            [{ private: false, settingsStatus: 429 }, 503], [{ private: false, settingsStatus: 502 }, 503], [{ private: false, settingsStatus: 404 }, 404],
            [{ tokenStatus: 429 }, 503], [{ tokenStatus: 502 }, 503], [{ tokenStatus: 404 }, 404],
            [{ failSubs: true }, 500],
        ]) {
            reset(overrides)
            res = await post(handler, { videoId: ID }, headers)
            assert.equal(res.status, status, `Stream ${JSON.stringify(overrides)} answers ${status}`)
        }
    }
}

async function checkContentGuards() {
    const { POST: videos } = await import('../src/server/content/videos.ts')
    const { POST: admin } = await import('../src/server/admin/content.ts')
    const { contentMutations, contentQueries } = await import('../src/services/content.ts')
    const unready = 'Cannot publish a video until processing is ready'
    const withCookie = { cookie }
    reset()
    const cases = [
        [videos, { action: 'create', videoData: null }, 'Invalid videoData payload'],
        [videos, { action: 'create', videoData: [] }, 'Invalid videoData payload'],
        [videos, { action: 'update', id: UUID, updateData: null }, 'Invalid updateData payload'],
        [videos, { action: 'create', videoData: { id: ID, title: 't', slug: 's', categoryId: UUID, isPublished: true } }, unready],
        [admin, { action: 'createVideo', videoData: null }, 'Invalid videoData payload'],
        [admin, { action: 'createVideo', videoData: { title: 't', is_published: true } }, unready],
        [admin, { action: 'updateVideo', videoId: UUID, updates: null }, 'Invalid updates payload'],
    ]
    for (const [handler, body, error] of cases) {
        const res = await post(handler, body, withCookie)
        assert.deepEqual([res.status, res.body.success, res.body.error], [400, false, error], JSON.stringify(body))
    }
    await assert.rejects(contentMutations.createVideo(null), /Invalid videoData payload/)
    await assert.rejects(contentMutations.updateVideo(UUID, null), /Invalid updateData payload/)
    await assert.rejects(contentMutations.createVideo({ id: ID, isPublished: true }), /until processing is ready/)
    assert.equal(state.writes, 0, 'no rejected payload reached PostgREST')

    assert.equal((await contentQueries.fetchContentStats()).totalVideos, 7)
    let res = await post(admin, { action: 'fetchContentStats' }, withCookie)
    assert.deepEqual([res.status, res.body.data.totalVideos], [200, 7])
    reset({ failCount: true })
    await assert.rejects(contentQueries.fetchContentStats())
    res = await post(admin, { action: 'fetchContentStats' }, withCookie)
    assert.deepEqual([res.status, res.body.success], [500, false])
}

const loopback = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: server })
const realFetch = globalThis.fetch
globalThis.fetch = (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url ?? String(input))
    return realFetch(url.hostname === 'api.cloudflare.com' ? loopback.url.origin + url.pathname : input, init)
}
try {
    Object.assign(process.env, {
        VITE_SUPABASE_URL: loopback.url.origin, SUPABASE_URL: loopback.url.origin,
        VITE_SUPABASE_ANON_KEY: 'standin', SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin',
        CLOUDFLARE_ACCOUNT_ID: 'acct', CLOUDFLARE_API_TOKEN: 'standin', CLOUDFLARE_CUSTOMER_SUBDOMAIN: 'customer.example',
    })
    await checkSignedUrls()
    await checkContentGuards()
    console.log('Signed URL and content guards passed against loopback Supabase, PostgREST and Stream')
} finally {
    await loopback.stop(true)
}
