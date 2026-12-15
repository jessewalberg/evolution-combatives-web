/* global Request, Response, URL, ReadableStream, TextEncoder */
// Call the real route and Supabase client. Only the vendor transport and SQL dialect are local substitutes.
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { Database } from 'bun:sqlite'

const db = new Database(':memory:')
const uid = 'a'.repeat(32)
const videoId = randomUUID()
const admin = randomUUID()
const secret = randomUUID()
const base = 'https://supabase.invalid'
Object.assign(process.env, {
    VITE_SUPABASE_URL: base, VITE_SUPABASE_ANON_KEY: 'fixture', SUPABASE_SERVICE_ROLE_KEY: 'fixture',
    CLOUDFLARE_STREAM_WEBHOOK_SECRET: secret, CLOUDFLARE_CUSTOMER_SUBDOMAIN: 'still.invalid',
    CLOUDFLARE_ACCOUNT_ID: 'fixture', CLOUDFLARE_API_TOKEN: 'fixture',
})
const { POST } = await import('../src/server/webhooks/cloudflare.ts')
const files = readdirSync('supabase/migrations').sort()
const tables = ['videos', 'profiles', 'notifications', 'system_logs', 'webhook_logs']
function loadSchema(file) {
    const sql = readFileSync('supabase/migrations/' + file, 'utf8').replaceAll('"', '')
    for (const [, table, definition] of sql.matchAll(/create table if not exists public\.(\w+) \(([\s\S]*?)\n\);/gi)) {
        if (!tables.includes(table)) continue
        const columns = [...definition.matchAll(/^\s*(\w+) (?:uuid|text|integer|boolean|timestamp\w*|jsonb)\b/gim)].map(m => m[1])
        db.run(`create table ${table} (${columns.join(',')})`)
    }
    for (const [, table, changes] of sql.matchAll(/alter table public\.(videos|profiles|webhook_logs)\s+(add column[^;]*);/gi)) {
        for (const [, column] of changes.matchAll(/add column if not exists (\w+)/gi)) {
            const exists = db.query(`pragma table_info(${table})`).all().some(col => col.name === column)
            if (!exists) db.run(`alter table ${table} add column ${column}`)
        }
    }
    for (const [stmt, table] of sql.matchAll(/create\s+(?:unique\s+)?index\s+if\s+not\s+exists\s+\w+\s+on\s+public\.(\w+)[\s\S]*?;/gi)) {
        if (['notifications', 'system_logs', 'webhook_logs'].includes(table)) db.run(stmt.replace(/\bpublic\./gi, ''))
    }
}
const migration = '20261215090000_stream_webhook_tables.sql'
const hardeningMigration = '20261215111500_stream_webhook_indexes_dedupe.sql'
files.filter(file => file < migration).forEach(loadSchema)
db.run('insert into videos(id,cloudflare_video_id,is_published) values(?,?,1)', [videoId, uid])
db.run("insert into profiles(id,admin_role) values(?, 'content_admin'), (?, null)", [admin, randomUUID()])
const row = table => db.query(`select * from ${table} order by rowid desc limit 1`).get()
const count = table => db.query(`select count(*) as n from ${table}`).get().n
let calls = 0
let bypassDedupeLookup = false
globalThis.fetch = async (input, init) => {
    calls++
    const request = new Request(input, init)
    const url = new URL(request.url)
    if (url.host === 'api.cloudflare.com') return Response.json({ success: true,
        result: url.pathname.endsWith('/token') ? { token: 'fixture' } : { requireSignedURLs: true } })
    if (url.host === 'still.invalid') return new Response('fixture', { headers: { 'content-type': 'image/jpeg' } })
    assert.equal(url.origin, base)
    if (url.pathname.startsWith('/storage/v1/object/')) return Response.json({ Id: videoId })
    const table = url.pathname.split('/').pop()
    assert(tables.includes(table))
    if (!db.query('select 1 from sqlite_master where name=?').get(table)) {
        return Response.json({ code: '42P01', message: 'Missing relation' }, { status: 404 })
    }
    const fields = url.searchParams.get('select') || '*'
    if (table === 'profiles') {
        assert.equal(url.searchParams.get('admin_role'), 'in.(super_admin,content_admin,content_support_admin)')
        return Response.json(db.query(`select ${fields} from profiles where admin_role = 'content_admin'`).all())
    }
    if (table === 'videos') {
        const filters = [...url.searchParams].filter(([, value]) => value.startsWith('eq.'))
        assert(filters.length)
        const where = filters.map(([key]) => key + '=?').join(' and ')
        const values = filters.map(([, value]) => value.slice(3))
        if (request.method === 'PATCH') {
            const patch = await request.json()
            db.run(`update videos set ${Object.keys(patch).map(k => k + '=?')} where ${where}`, [...Object.values(patch), ...values])
        }
        const rows = db.query(`select ${fields} from videos where ${where}`).all(...values)
        return Response.json(request.headers.get('accept')?.includes('pgrst.object') ? rows[0] : rows)
    }
    if (table === 'webhook_logs' && request.method === 'GET') {
        if (bypassDedupeLookup) {
            bypassDedupeLookup = false
            return Response.json([])
        }
        const filters = [...url.searchParams].filter(([, value]) => value.startsWith('eq.'))
        const where = filters.map(([key]) => key + '=?').join(' and ')
        const values = filters.map(([, value]) => {
            const raw = value.slice(3)
            return raw === 'true' ? 1 : raw === 'false' ? 0 : raw
        })
        const limit = Number(url.searchParams.get('limit') || 100)
        const sql = `select ${fields} from webhook_logs${where ? ` where ${where}` : ''} limit ${limit}`
        return Response.json(db.query(sql).all(...values))
    }
    const data = await request.json()
    try {
        for (const item of [data].flat()) {
            const values = Object.values(item).map(v => typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'object' && v !== null ? JSON.stringify(v) : v)
            db.run(`insert into ${table} (${Object.keys(item)}) values (${values.map(() => '?')})`, values)
        }
    } catch (err) {
        if (String(err?.message ?? err).includes('UNIQUE constraint failed')) {
            return Response.json({ code: '23505', message: 'duplicate key value violates unique constraint' }, { status: 409 })
        }
        throw err
    }
    return new Response(null, { status: 201 })
}

function sign(body, time = Math.floor(Date.now() / 1000)) {
    const digest = createHmac('sha256', secret).update(`${time}.${body}`).digest('hex')
    return `time=${time},sig1=${digest}`
}

async function post(payload, age = 0, signature = 'signed') {
    const time = Math.floor(Date.now() / 1000) - age
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload)
    const headers = signature ? { 'Webhook-Signature': signature === 'signed' ? sign(body, time) : signature } : {}
    return POST({ request: new Request('https://app.invalid/api/webhooks/cloudflare', { method: 'POST', headers, body }) })
}
const ready = { uid, readyToStream: true, status: { state: 'ready' }, input: { width: 640, height: 360 }, duration: 9.8,
    playback: { hls: 'fixture.m3u8', dash: 'fixture.mpd' }, thumbnail: 'https://still.invalid/unused.jpg' }
const error = { uid, readyToStream: false, status: { state: 'error', errReasonCode: 'ERR_NON_VIDEO', errReasonText: 'private fixture' } }
for (const [age, sig] of [[0, ''], [0, 'time=' + Math.floor(Date.now() / 1000) + ',sig1=' + '0'.repeat(64)], [301, 'signed'], [-301, 'signed']]) assert.equal((await post(ready, age, sig)).status, 401)

// 1. 256 KiB payload cap (Content-Length + chunked/unlabeled body) before HMAC/DB work
assert.equal((await POST({ request: new Request('https://app.invalid/api/webhooks/cloudflare', {
    method: 'POST', headers: { 'Webhook-Signature': sign('{}'), 'Content-Length': String(256 * 1024 + 1) }, body: '{}',
}) })).status, 413)
let chunksPulled = 0
const chunkedOverCap = new ReadableStream({
    pull(controller) {
        if (++chunksPulled > 12) return controller.close()
        controller.enqueue(new TextEncoder().encode('x'.repeat(64 * 1024)))
    },
})
assert.equal((await POST({ request: new Request('https://app.invalid/api/webhooks/cloudflare', {
    method: 'POST', headers: { 'Webhook-Signature': sign('{}') }, body: chunkedOverCap, duplex: 'half',
}) })).status, 413)
assert(chunksPulled <= 6, `expected early stream cancel, pulled ${chunksPulled} chunks`)
assert.equal(calls, 0)

for (const [payload, migrated] of [[error, false], [ready, true], [error, true]]) {
    const published = payload === ready ? 0 : 1
    db.run('update videos set is_published=?', [published])
    if (payload === ready) {
        loadSchema(migration)
        loadSchema(hardeningMigration)
        loadSchema(hardeningMigration)
    }
    const reply = await post(payload)
    assert.equal(reply.status, 200)
    const { updated, persistence } = await reply.json()
    assert.equal(updated, true)
    const expected = migrated ? 'stored' : 'unavailable'
    assert.deepEqual(persistence, { notifications: expected, system_logs: expected, webhook_logs: expected })
    assert.equal(row('videos').is_published, published)
    assert.equal(row('videos').processing_status, payload.status.state)
    if (!migrated) continue
    const event = row('webhook_logs')
    assert.equal(event.event_type, payload.status.state)
    assert.equal(event.cloudflare_video_id, uid)
    assert.equal(row('notifications').user_id, admin)
    assert.equal(row('notifications').type, payload === ready ? 'success' : 'error')
    assert.equal(row('system_logs').level, payload === ready ? 'info' : 'error')
    if (payload === ready) {
        assert.equal(row('videos').duration_seconds, 10)
        assert.equal(row('videos').thumbnail_url, base + '/storage/v1/object/public/video-thumbnails/' + videoId + '.jpg')
        assert.equal(event.resolution, '640x360')
    } else {
        assert.equal(event.error_code, 'ERR_NON_VIDEO')
        assert.equal(event.error_message, 'Stream could not process this video')
        assert(!JSON.stringify(tables.map(row)).includes('private fixture'))
    }
}

// 2. Verify composite indexes and partial unique dedupe index from 20261215111500_stream_webhook_indexes_dedupe.sql
const indexes = Object.fromEntries(
    db.query("select name, sql from sqlite_master where type='index' and sql is not null").all().map(r => [r.name, r.sql.toLowerCase()])
)
assert(indexes.notifications_user_id_created_at_idx?.includes('(user_id, created_at desc)'), 'missing notifications composite index')
assert(indexes.webhook_logs_cloudflare_video_id_created_at_idx?.includes('(cloudflare_video_id, created_at desc)'), 'missing webhook_logs composite index')
assert(indexes.webhook_logs_delivery_key_success_idx?.includes('unique index') && indexes.webhook_logs_delivery_key_success_idx.includes('delivery_key'), 'missing partial unique delivery_key index')

// 3. In-window replay deduplication (sequential + concurrent unique-index race)
const replayBody = JSON.stringify({ ...ready, duration: 12 })
const replayHeader = sign(replayBody, Math.floor(Date.now() / 1000))
const sendReplay = () => POST({ request: new Request('https://app.invalid/api/webhooks/cloudflare', {
    method: 'POST', headers: { 'Webhook-Signature': replayHeader }, body: replayBody,
}) })
const first = await sendReplay()
assert.equal(first.status, 200)
assert.equal((await first.json()).updated, true)
const countsAfterFirst = { logs: count('webhook_logs'), notices: count('notifications'), sys: count('system_logs') }
for (const race of [false, true]) {
    bypassDedupeLookup = race
    const dup = await sendReplay()
    assert.equal(dup.status, 200)
    const body = await dup.json()
    assert.equal(body.updated, false)
    assert.equal(body.deduplicated, true)
    assert.deepEqual({ logs: count('webhook_logs'), notices: count('notifications'), sys: count('system_logs') }, countsAfterFirst)
}

console.log('PASS signed ready/error, 256 KiB cap (header+stream), replay dedupe (sequential+race), indexes, thumbnails, notices, and signature rejection')
