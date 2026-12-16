import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { URL } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import { createServerEntry } from '@tanstack/react-start/server'

const { Bun, Request, Response } = globalThis
const target = '550e8400-e29b-41d4-a716-446655440000'
const source = '550e8400-e29b-41d4-a716-446655440001'
const user = { id: '550e8400-e29b-41d4-a716-446655440002', role: 'authenticated' }
const session = { user, access_token: 'standin', refresh_token: 'standin', expires_at: Date.now() / 1000 + 3600 }
const cookie = 'sb-127-auth-token=base64-' + Buffer.from(JSON.stringify(session)).toString('base64url')
const writes = []
const reads = []

async function postgrest(request) {
    const { pathname, searchParams } = new URL(request.url)
    const { method } = request
    if (method === 'GET' && pathname === '/auth/v1/user') return Response.json(user)
    if (method === 'GET' && pathname === '/rest/v1/profiles') return Response.json({ admin_role: 'content_admin' })
    if (method === 'GET' && pathname === '/rest/v1/categories') return Response.json([{ id: source }])
    if (method === 'HEAD' && pathname === '/rest/v1/videos') return new Response(null, { headers: { 'content-range': '*/1' } })
    if (method === 'GET' && pathname === '/rest/v1/videos') {
        if (searchParams.get('select') !== 'processing_status') {
            reads.push(searchParams)
            return Response.json([{ id: target }], { headers: { 'content-range': '0-0/1' } })
        }
        reads.push(searchParams.get('id'))
        return Response.json({ processing_status: 'processing' })
    }
    const body = method === 'PATCH' ? await request.json() : null
    writes.push({ method, pathname, searchParams, body })
    if (method === 'PATCH' && pathname === '/rest/v1/categories' && body.sort_order === 9) {
        return Response.json({ code: '23505', message: 'duplicate key value violates unique constraint' }, { status: 409 })
    }
    return new Response(null, { status: 204 })
}

async function checkPost(handler, path, payload, status, error) {
    const entry = createServerEntry({ fetch: request => handler({ request }) })
    const response = await entry.fetch(new Request('http://localhost/api/' + path, {
        method: 'POST', headers: { cookie, 'content-type': 'application/json' },
        body: typeof payload === 'string' ? payload : JSON.stringify(payload),
    }))
    const body = await response.json()
    assert.equal(response.status, status, path + ' returned ' + response.status)
    assert.equal(body.success, status === 200)
    assert.equal(body.error, error)
}

async function checkReorder(origin) {
    const { POST } = await import('../src/server/content/categories-reorder.ts')
    const client = createClient(origin, 'standin', { auth: { persistSession: false, autoRefreshToken: false } })
    const conflict = await client.from('categories').update({ sort_order: 9 }).eq('id', source)
    assert.equal(conflict.error?.code, '23505')
    writes.length = 0
    const reorderData = [{ id: target, sort_order: 1 }, { id: source, sort_order: 9 }]
    await checkPost(POST, 'content/categories/reorder', { reorderData }, 500, 'Failed to reorder content')
    assert.deepEqual(writes.map(w => w.body.sort_order).sort(), [1, 9])
    writes.length = 0
    reorderData[1].sort_order = 2
    await checkPost(POST, 'content/categories/reorder', { reorderData }, 200)
    assert.deepEqual(writes.map(w => w.searchParams.get('id')).sort(), ['eq.' + target, 'eq.' + source])
    writes.length = 0
}

async function checkMerge() {
    const { POST } = await import('../src/server/content/categories-merge.ts')
    const { contentMutations } = await import('../src/services/content.ts')
    const path = 'content/categories/merge'
    const targetId = target.toUpperCase()
    await checkPost(POST, path, { targetId, sourceIds: [target] }, 400, 'Target category cannot be in source list')
    await assert.rejects(contentMutations.mergeCategories(targetId, [source, target]), /Target category cannot be in source list/)
    await assert.rejects(contentMutations.mergeCategories(target, []), /At least one source category is required/)
    assert.deepEqual(writes, [])
    const sourceIds = [source, ' ' + source.toUpperCase() + ' ']
    await checkPost(POST, path, { targetId, sourceIds }, 200)
    checkMergeWrites()
    await contentMutations.mergeCategories(targetId, sourceIds)
    checkMergeWrites()
}

function checkMergeWrites() {
    assert.deepEqual(writes.map(w => [w.method, w.pathname]), [['PATCH', '/rest/v1/videos'], ['DELETE', '/rest/v1/categories']])
    assert.equal(writes[0].body.category_id, target)
    assert.equal(writes[0].searchParams.get('category_id'), 'eq.' + source)
    assert.equal(writes[1].searchParams.get('id'), 'in.(' + source + ')')
    writes.length = 0
}

async function checkVideos() {
    const { POST: admin } = await import('../src/server/admin/content.ts')
    const { POST: videos } = await import('../src/server/content/videos.ts')
    for (const invalid of ['{bad', 'null', '[]', 'true', '42', '"string"']) {
        await checkPost(admin, 'admin/content', invalid, 400, 'Invalid JSON body')
        await checkPost(videos, 'content/videos', invalid, 400, 'Invalid JSON body')
    }
    const error = 'Cannot publish a video until processing is ready'
    const updates = { is_published: true }
    await checkPost(videos, 'content/videos', { action: 'update', id: target, updateData: updates }, 400, error)
    await checkPost(admin, 'admin/content', { action: 'updateVideo', videoId: target, updates }, 400, error)
    assert.deepEqual(reads, ['eq.' + target, 'eq.' + target])
    assert.deepEqual(writes, [])
}

async function checkVideoFilters() {
    const { GET } = await import('../src/server/content/videos.ts')
    const entry = createServerEntry({ fetch: request => GET({ request }) })
    const url = 'http://localhost/api/content/videos?status=published&pageSize=5&orderBy=title&disciplineId=' + target
    const response = await entry.fetch(new Request(url, { headers: { cookie } }))
    assert.equal(response.status, 200)
    assert.deepEqual((await response.json()).data.data, [{ id: target }])
    const query = reads.at(-1)
    assert.equal(query.get('category_id'), 'in.(' + source + ')')
    assert.equal(query.get('is_published'), 'eq.true')
    assert.equal(query.get('limit'), '5')
    assert.equal(query.get('order'), 'title.desc,id.desc')
    assert.deepEqual(writes, [])
}

const db = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: postgrest })
try {
    Object.assign(process.env, {
        VITE_SUPABASE_URL: db.url.origin, SUPABASE_URL: db.url.origin,
        VITE_SUPABASE_ANON_KEY: 'standin', SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin',
    })
    const { getSupabaseConfig } = await import('../src/lib/supabase.ts')
    assert.equal(getSupabaseConfig().url, db.url.origin)
    await checkReorder(db.url.origin)
    await checkMerge()
    await checkVideos()
    await checkVideoFilters()
    console.log('Content mutation guards passed against loopback PostgREST')
} finally {
    await db.stop(true)
}
