/* global Headers, Request, Response, URL, ReadableStream, TextEncoder, Buffer, fetch */
// Call the real route, built Worker, and Supabase client. Only the vendor transport and SQL dialect are local substitutes.
import assert from 'node:assert/strict'
import { createHmac, randomInt, randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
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
const nativeFetch = globalThis.fetch
let calls = 0, seq = 0, bypassDedupeLookup = false, failNextNotificationsPost = false
const videoPatchCounts = new Map()
const mockFetch = async (input, init) => {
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
            const uidParam = url.searchParams.get('cloudflare_video_id')?.slice(3)
            if (uidParam) videoPatchCounts.set(uidParam, (videoPatchCounts.get(uidParam) ?? 0) + 1)
            db.run(`update videos set ${Object.keys(patch).map(k => k + '=?')} where ${where}`, [...Object.values(patch), ...values])
        }
        const rows = db.query(`select ${fields} from videos where ${where}`).all(...values)
        return Response.json(request.headers.get('accept')?.includes('pgrst.object') ? rows[0] : rows)
    }
    if ((table === 'webhook_logs' || table === 'notifications') && request.method === 'GET') {
        const clauses = [], values = []
        for (const [k, v] of url.searchParams) {
            if (v.startsWith('eq.')) {
                const raw = v.slice(3), col = k.includes('->>') ? `json_extract(${k.split('->>')[0]}, '$.${k.split('->>')[1]}')` : k
                clauses.push(`${col}=?`); values.push(raw === 'true' ? 1 : raw === 'false' ? 0 : raw)
            } else if (v.startsWith('in.(') && v.endsWith(')')) {
                const items = v.slice(4, -1).split(',').filter(Boolean)
                clauses.push(`${k} in (${items.map(() => '?').join(',')})`); values.push(...items)
            }
        }
        const where = clauses.join(' and ')
        const order = url.searchParams.get('order') === 'created_at.desc' ? ' order by created_at desc, rowid desc' : ''
        const limit = Number(url.searchParams.get('limit') || 100)
        if (table === 'webhook_logs' && bypassDedupeLookup) {
            if (url.searchParams.has('delivery_key')) return Response.json([])
            bypassDedupeLookup = false
            return Response.json(db.query(`select ${fields} from webhook_logs${where ? ` where ${where}` : ''}${order} limit ${limit + 1}`).all(...values).slice(1, 1 + limit))
        }
        return Response.json(db.query(`select ${fields} from ${table}${where ? ` where ${where}` : ''}${order} limit ${limit}`).all(...values))
    }
    if (table === 'notifications' && request.method === 'POST' && failNextNotificationsPost) {
        failNextNotificationsPost = false
        return Response.json({ code: '53300', message: 'transient notifications failure' }, { status: 503 })
    }
    const data = await request.json()
    try {
        for (const rawItem of [data].flat()) {
            const item = table === 'webhook_logs' ? { id: randomUUID(), created_at: new Date(Date.now() + ++seq).toISOString(), ...rawItem } : rawItem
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
globalThis.fetch = mockFetch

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
// 0. Unconfigured CLOUDFLARE_STREAM_WEBHOOK_SECRET fails closed with 404 (not 5xx) before DB/body work
delete process.env.CLOUDFLARE_STREAM_WEBHOOK_SECRET
assert.equal((await post(ready)).status, 404)
process.env.CLOUDFLARE_STREAM_WEBHOOK_SECRET = '   '
assert.equal((await post(ready)).status, 404)
process.env.CLOUDFLARE_STREAM_WEBHOOK_SECRET = secret
assert.equal(calls, 0)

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

// 4. Built Worker + loopback stand-in Supabase server checks (PROD-3131)
const root = resolve(import.meta.dirname, '..'), dist = join(root, 'dist/server'), entry = join(dist, 'index.js')
assert(existsSync(entry), 'Built Worker missing at dist/server/index.js; run VITE_POSTHOG_KEY="" bun run build first')
const listFiles = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? listFiles(join(dir, e.name)) : [join(dir, e.name)])
const listenPrivate = async server => {
    for (let i = 0; i < 15; i++) {
        const port = randomInt(25000, 55000)
        try { await new Promise((res, rej) => { server.once('error', rej); server.listen(port, '127.0.0.1', () => { server.off('error', rej); res() }) }); return port }
        catch (err) { if (err?.code !== 'EADDRINUSE' || i === 14) throw err }
    }
}
const supabaseServer = createServer((req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', async () => {
        const headers = new Headers(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : (v ?? '')]))
        const init = { method: req.method, headers, ...(req.method !== 'GET' && req.method !== 'HEAD' ? { body: Buffer.concat(chunks) } : {}) }
        const r = await mockFetch(`${base}${req.url}`, init)
        res.writeHead(r.status, r.headers.get('content-type') ? { 'content-type': r.headers.get('content-type') } : {})
        res.end(await r.text())
    })
})
const require = createRequire(resolve(root, 'package.json'))
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets; delete workerOptions.modulesRules
const modules = [entry, ...listFiles(dist).filter(f => /\.m?js$/.test(f) && f !== entry).sort()].map(path => ({ type: 'ESModule', path }))
const workerLogs = []
const startWorker = (webhookSecret, supabaseOrigin) => new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: randomInt(25000, 55000),
    workers: [{
        ...workerOptions, name: 'app', modules, modulesRoot: dist,
        bindings: { ...workerOptions.bindings, SUPABASE_URL: supabaseOrigin, SUPABASE_ANON_KEY: 'fixture', SUPABASE_SERVICE_ROLE_KEY: 'fixture',
            CLOUDFLARE_ACCOUNT_ID: 'fixture', CLOUDFLARE_API_TOKEN: 'fixture', CLOUDFLARE_CUSTOMER_SUBDOMAIN: 'still.invalid', CLOUDFLARE_STREAM_WEBHOOK_SECRET: webhookSecret },
        async outboundService(request) {
            const url = new URL(request.url)
            if (url.host === 'api.cloudflare.com' || url.host === 'still.invalid') return mockFetch(request)
            if (url.pathname.startsWith('/rest/v1/') || url.pathname.startsWith('/storage/v1/')) {
                const init = { method: request.method, headers: request.headers, ...(request.method !== 'GET' && request.method !== 'HEAD' ? { body: await request.text() } : {}) }
                return nativeFetch(`${supabaseOrigin}${url.pathname}${url.search}`, init)
            }
            return new Response('refused by check-stream-webhook', { status: 599 })
        },
    }],
    handleRuntimeStdio(stdout, stderr) { stdout.on('data', c => workerLogs.push(String(c))); stderr.on('data', c => workerLogs.push(String(c))) },
}))
globalThis.fetch = async (input, init) => { const req = new Request(input, init); assert.equal(new URL(req.url).hostname, '127.0.0.1'); return nativeFetch(req) }

let unconfiguredWorker, configuredWorker
try {
    const supabaseOrigin = `http://127.0.0.1:${await listenPrivate(supabaseServer)}`
    unconfiguredWorker = startWorker('', supabaseOrigin)
    assert.equal((await fetch(`${(await unconfiguredWorker.ready).origin}/api/webhooks/cloudflare`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ready),
    })).status, 404)
    await unconfiguredWorker.dispose(); unconfiguredWorker = undefined
    assert(!workerLogs.join('').includes('"errorTag":"ServerError"'), 'unconfigured webhook logged ServerError')

    configuredWorker = startWorker(secret, supabaseOrigin)
    const workerOrigin = (await configuredWorker.ready).origin
    const sendSigned = (obj, time) => {
        const body = JSON.stringify(obj)
        return fetch(`${workerOrigin}/api/webhooks/cloudflare`, { method: 'POST', headers: { 'content-type': 'application/json', 'Webhook-Signature': sign(body, time) }, body })
    }
    const noticesFor = id => db.query("select count(*) as n from notifications where json_extract(metadata, '$.video_uid')=?").get(id).n
    const nowSec = Math.floor(Date.now() / 1000)

    // Genuine progression (inprogress -> ready), re-signed ready retry (NEW time), then error + re-signed error retry
    const uid2 = 'b'.repeat(32)
    db.run("insert into videos(id,cloudflare_video_id,processing_status,is_published) values(?,?,'uploading',0)", [randomUUID(), uid2])
    assert.equal((await sendSigned({ uid: uid2, readyToStream: false, status: { state: 'inprogress', pctComplete: '50' } }, nowSec - 30)).status, 200)
    assert.equal(noticesFor(uid2), 0)
    const ready2 = { uid: uid2, readyToStream: true, status: { state: 'ready' }, duration: 15, input: { width: 1280, height: 720 } }
    const r1 = await sendSigned(ready2, nowSec - 20)
    assert.equal(r1.status, 200); assert.equal((await r1.json()).updated, true); assert.equal(noticesFor(uid2), 1)
    const patchesBeforeResigned = videoPatchCounts.get(uid2) ?? 0
    const r2 = await sendSigned(ready2, nowSec - 5) // NEW time + fresh HMAC
    assert.equal(r2.status, 200); assert.equal((await r2.json()).deduplicated, true)
    assert.equal(noticesFor(uid2), 1, 're-signed ready retry must not insert duplicate notifications')
    assert.equal(videoPatchCounts.get(uid2) ?? 0, patchesBeforeResigned)
    const err2 = { uid: uid2, readyToStream: false, status: { state: 'error', errReasonCode: 'ERR_NON_VIDEO' } }
    assert.equal((await sendSigned(err2, nowSec - 4)).status, 200); assert.equal(noticesFor(uid2), 2)
    const e2 = await sendSigned(err2, nowSec - 1) // NEW time + fresh HMAC
    assert.equal(e2.status, 200); assert.equal((await e2.json()).deduplicated, true)
    assert.equal(noticesFor(uid2), 2, 're-signed error retry must not insert duplicate notifications')

    // Transient 503 on POST /rest/v1/notifications on delivery 1 -> delivery 2 recovers once -> delivery 3 deduplicates
    const uid3 = 'c'.repeat(32)
    db.run("insert into videos(id,cloudflare_video_id,processing_status,is_published) values(?,?,'processing',0)", [randomUUID(), uid3])
    const ready3 = { uid: uid3, readyToStream: true, status: { state: 'ready' }, duration: 22, input: { width: 1280, height: 720 } }
    failNextNotificationsPost = true
    assert.equal((await sendSigned(ready3, nowSec - 25)).status, 503)
    assert.equal(noticesFor(uid3), 0)
    const patchesAfterD1 = videoPatchCounts.get(uid3) ?? 0
    assert.equal(patchesAfterD1, 1)
    assert.equal(db.query('select success from webhook_logs where cloudflare_video_id=? order by rowid desc limit 1').get(uid3).success, 0)
    const d2 = await sendSigned(ready3, nowSec - 10)
    assert.equal(d2.status, 200); assert.equal((await d2.json()).updated, false)
    assert.equal(videoPatchCounts.get(uid3) ?? 0, patchesAfterD1)
    assert.equal(noticesFor(uid3), 1, 'retry must deliver the missing notifications row once')
    assert.equal(db.query('select success from webhook_logs where cloudflare_video_id=? order by rowid desc limit 1').get(uid3).success, 1)
    const d3 = await sendSigned(ready3, nowSec - 2)
    assert.equal(d3.status, 200); assert.equal((await d3.json()).deduplicated, true)
    assert.equal(noticesFor(uid3), 1, 'delivery 3 must not duplicate notifications')
} finally {
    if (unconfiguredWorker) await unconfiguredWorker.dispose()
    if (configuredWorker) await configuredWorker.dispose()
    await new Promise(res => supabaseServer.close(() => res()))
}

console.log('PASS signed ready/error, unconfigured 404, 256 KiB cap, exact & re-signed retry dedupe, transient 503 notification recovery, indexes, thumbnails, notices, and signature rejection')
