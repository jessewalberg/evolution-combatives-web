/* global Headers, Response, URL, Buffer, setTimeout, clearTimeout */
// Proves PROD-3163 against the real built Worker and migration SQL on loopback with a stateful stand-in Supabase server.
import assert from 'node:assert/strict'
import { createHash, createHmac, randomInt, randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { Database } from 'bun:sqlite'

const root = resolve(import.meta.dirname, '..')
const migrationFile = 'supabase/migrations/20261215211500_notifications_delivery_key_unique.sql'
const migrationSql = readFileSync(join(root, migrationFile), 'utf8')
assert(/delete\s+from\s+public\.notifications/i.test(migrationSql), 'migration must deduplicate existing rows first')
const indexMatch = migrationSql.match(
    /create\s+unique\s+index\s+if\s+not\s+exists\s+notifications_user_id_delivery_key_idx[\s\S]*?;/i
)
assert(indexMatch, 'migration missing notifications_user_id_delivery_key_idx')
const normalizedIdx = indexMatch[0].replace(/\s+/g, ' ').toLowerCase()
assert(normalizedIdx.includes("on public.notifications (user_id, (metadata->>'delivery_key'))"), 'index key mismatch')
assert(normalizedIdx.includes("where metadata is not null and (metadata->>'delivery_key') is not null"), 'partial predicate mismatch')

const db = new Database(':memory:')
const tables = ['videos', 'profiles', 'notifications', 'system_logs', 'webhook_logs']
function loadSchema(file) {
    const sql = readFileSync(join(root, 'supabase/migrations', file), 'utf8').replaceAll('"', '')
    for (const [, table, def] of sql.matchAll(/create table if not exists public\.(\w+) \(([\s\S]*?)\n\);/gi)) {
        if (!tables.includes(table)) continue
        const cols = [...def.matchAll(/^\s*(\w+) (?:uuid|text|integer|boolean|timestamp\w*|jsonb)\b/gim)].map(m => m[1])
        db.run(`create table ${table} (${cols.join(',')})`)
    }
    for (const [, table, changes] of sql.matchAll(/alter table public\.(videos|profiles|webhook_logs)\s+(add column[^;]*);/gi)) {
        for (const [, col] of changes.matchAll(/add column if not exists (\w+)/gi)) {
            if (!db.query(`pragma table_info(${table})`).all().some(c => c.name === col)) db.run(`alter table ${table} add column ${col}`)
        }
    }
    for (const [stmt, table] of sql.matchAll(/create\s+(?:unique\s+)?index\s+if\s+not\s+exists\s+\w+\s+on\s+public\.(\w+)[\s\S]*?;/gi)) {
        if (['notifications', 'system_logs', 'webhook_logs'].includes(table)) db.run(stmt.replace(/\bpublic\./gi, ''))
    }
}
const migFiles = readdirSync(join(root, 'supabase/migrations')).sort()
migFiles.filter(f => f < '20261215090000_stream_webhook_tables.sql').forEach(loadSchema)
loadSchema('20261215090000_stream_webhook_tables.sql')
loadSchema('20261215111500_stream_webhook_indexes_dedupe.sql')
loadSchema('20261215211500_notifications_delivery_key_unique.sql')
loadSchema('20261215211500_notifications_delivery_key_unique.sql') // idempotency

// Verify partial unique index behavior directly in SQLite: non-delivery_key notices remain unconstrained
const admin1 = randomUUID(), admin2 = randomUUID(), member = randomUUID(), secret = randomUUID()
db.run("insert into profiles(id,admin_role) values(?, 'super_admin'), (?, 'content_admin'), (?, null)", [admin1, admin2, member])
db.run("insert into notifications(id,user_id,title,message,type,category,metadata) values(?,?, 't','m','info','general','{}')", [randomUUID(), admin1])
db.run("insert into notifications(id,user_id,title,message,type,category,metadata) values(?,?, 't','m','info','general','{}')", [randomUUID(), admin1])

const dist = join(root, 'dist/server'), entry = join(dist, 'index.js')
assert(existsSync(entry), 'Built Worker missing at dist/server/index.js; run VITE_POSTHOG_KEY="" bun run build first')
const listFiles = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? listFiles(join(dir, e.name)) : [join(dir, e.name)])
const listenPrivate = async server => {
    for (let i = 0; i < 15; i++) {
        const port = randomInt(25000, 55000)
        try { await new Promise((res, rej) => { server.once('error', rej); server.listen(port, '127.0.0.1', () => { server.off('error', rej); res() }) }); return port }
        catch (err) { if (err?.code !== 'EADDRINUSE' || i === 14) throw err }
    }
}

let seq = 0, barrier = null, barrierHits = 0, notification23505Count = 0
let failNextNotificationInsert = null, injectBeforeBatchInsert = null

function createBarrier(parties) {
    let arrived = 0, release
    const gate = new Promise(res => { release = res })
    const timer = setTimeout(() => { barrier = null; release() }, 5000)
    return async () => {
        barrierHits++
        if (++arrived >= parties) { clearTimeout(timer); barrier = null; release() }
        await gate
    }
}

async function handleSupabase(reqUrl, method, headers, bodyText) {
    const url = new URL(reqUrl, 'http://127.0.0.1')
    if (url.pathname.startsWith('/storage/v1/object/')) return Response.json({ Id: 'stored' })
    const table = url.pathname.split('/').pop()
    assert(tables.includes(table), `unexpected table ${table}`)
    const fields = url.searchParams.get('select') || '*'
    if (table === 'profiles') return Response.json(db.query(`select ${fields} from profiles where admin_role is not null`).all())
    if (table === 'videos') {
        const filters = [...url.searchParams].filter(([, v]) => v.startsWith('eq.'))
        const where = filters.map(([k]) => `${k}=?`).join(' and '), vals = filters.map(([, v]) => v.slice(3))
        if (method === 'PATCH') {
            const patch = JSON.parse(bodyText)
            db.run(`update videos set ${Object.keys(patch).map(k => `${k}=?`)} where ${where}`, [...Object.values(patch), ...vals])
        }
        const rows = db.query(`select ${fields} from videos where ${where}`).all(...vals)
        return Response.json(headers.get('accept')?.includes('pgrst.object') ? rows[0] : rows)
    }
    if ((table === 'webhook_logs' || table === 'notifications') && method === 'GET') {
        if (table === 'notifications' && barrier) await barrier()
        const clauses = [], vals = []
        for (const [k, v] of url.searchParams) {
            if (v.startsWith('eq.')) {
                const raw = v.slice(3), col = k.includes('->>') ? `json_extract(${k.split('->>')[0]}, '$.${k.split('->>')[1]}')` : k
                clauses.push(`${col}=?`); vals.push(raw === 'true' ? 1 : raw === 'false' ? 0 : raw)
            } else if (v.startsWith('in.(') && v.endsWith(')')) {
                const items = v.slice(4, -1).split(',').filter(Boolean)
                clauses.push(`${k} in (${items.map(() => '?').join(',')})`); vals.push(...items)
            }
        }
        const where = clauses.length ? ` where ${clauses.join(' and ')}` : ''
        const order = url.searchParams.get('order') === 'created_at.desc' ? ' order by created_at desc, rowid desc' : ''
        const limit = Number(url.searchParams.get('limit') || 100)
        return Response.json(db.query(`select ${fields} from ${table}${where}${order} limit ${limit}`).all(...vals))
    }
    if (table === 'notifications' && method === 'POST' && failNextNotificationInsert) {
        const err = failNextNotificationInsert; failNextNotificationInsert = null
        return Response.json({ code: err.code, message: err.message }, { status: err.status })
    }
    const items = [JSON.parse(bodyText)].flat()
    if (table === 'notifications' && method === 'POST' && injectBeforeBatchInsert && items.length > 1) {
        const inject = injectBeforeBatchInsert; injectBeforeBatchInsert = null
        inject()
    }
    db.run('begin')
    try {
        for (const rawItem of items) {
            const item = { id: randomUUID(), created_at: new Date(Date.now() + ++seq).toISOString(), ...rawItem }
            const vals = Object.values(item).map(v => typeof v === 'boolean' ? (v ? 1 : 0) : typeof v === 'object' && v !== null ? JSON.stringify(v) : v)
            db.run(`insert into ${table} (${Object.keys(item)}) values (${vals.map(() => '?')})`, vals)
        }
        db.run('commit')
        return new Response(null, { status: 201 })
    } catch (err) {
        db.run('rollback')
        if (String(err?.message ?? err).includes('UNIQUE constraint failed')) {
            if (table === 'notifications') notification23505Count++
            return Response.json({ code: '23505', message: 'duplicate key value violates unique constraint' }, { status: 409 })
        }
        throw err
    }
}

const supabaseServer = createServer((req, res) => {
    const chunks = []
    req.on('data', c => chunks.push(c))
    req.on('end', async () => {
        const headers = new Headers(Object.entries(req.headers).map(([k, v]) => [k, Array.isArray(v) ? v.join(',') : (v ?? '')]))
        const r = await handleSupabase(req.url ?? '/', req.method ?? 'GET', headers, Buffer.concat(chunks).toString('utf8'))
        res.writeHead(r.status, r.headers.get('content-type') ? { 'content-type': r.headers.get('content-type') } : {})
        res.end(await r.text())
    })
})

const require = createRequire(resolve(root, 'package.json'))
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets; delete workerOptions.modulesRules
const modules = [entry, ...listFiles(dist).filter(f => /\.m?js$/.test(f) && f !== entry).sort()].map(path => ({ type: 'ESModule', path }))
const nativeFetch = globalThis.fetch
const sign = (body, time) => `time=${time},sig1=${createHmac('sha256', secret).update(`${time}.${body}`).digest('hex')}`
const noticesFor = (uid, userId) => userId
    ? db.query("select count(*) as n from notifications where user_id=? and json_extract(metadata, '$.video_uid')=?").get(userId, uid).n
    : db.query("select count(*) as n from notifications where json_extract(metadata, '$.video_uid')=?").get(uid).n
const successLogsFor = uid => db.query('select count(*) as n from webhook_logs where cloudflare_video_id=? and success=1').get(uid).n
const sysLogsFor = uid => db.query("select count(*) as n from system_logs where json_extract(metadata, '$.video_uid')=?").get(uid).n
const terminalKey = uid => `terminal:${createHash('sha256').update(`stream:v1:${uid}:ready::initial`).digest('hex')}`

let worker
try {
    const supabaseOrigin = `http://127.0.0.1:${await listenPrivate(supabaseServer)}`
    worker = new Miniflare(convertV4MiniflareOptions({
        host: '127.0.0.1', port: randomInt(25000, 55000),
        workers: [{
            ...workerOptions, name: 'app', modules, modulesRoot: dist,
            bindings: { ...workerOptions.bindings, SUPABASE_URL: supabaseOrigin, SUPABASE_ANON_KEY: 'fixture',
                SUPABASE_SERVICE_ROLE_KEY: 'fixture', CLOUDFLARE_ACCOUNT_ID: 'fixture', CLOUDFLARE_API_TOKEN: 'fixture',
                CLOUDFLARE_CUSTOMER_SUBDOMAIN: 'still.invalid', CLOUDFLARE_STREAM_WEBHOOK_SECRET: secret },
            async outboundService(request) {
                const url = new URL(request.url)
                if (url.host === 'api.cloudflare.com') return Response.json({ success: true, result: url.pathname.endsWith('/token') ? { token: 'fixture' } : { requireSignedURLs: true } })
                if (url.host === 'still.invalid') return new Response('fixture', { headers: { 'content-type': 'image/jpeg' } })
                if (url.pathname.startsWith('/rest/v1/') || url.pathname.startsWith('/storage/v1/')) {
                    const init = { method: request.method, headers: request.headers, ...(request.method !== 'GET' && request.method !== 'HEAD' ? { body: await request.text() } : {}) }
                    return nativeFetch(`${supabaseOrigin}${url.pathname}${url.search}`, init)
                }
                return new Response('refused', { status: 599 })
            },
        }],
    }))
    const workerOrigin = (await worker.ready).origin
    const sendSigned = (obj, time) => {
        const body = JSON.stringify(obj)
        return nativeFetch(`${workerOrigin}/api/webhooks/cloudflare`, {
            method: 'POST', headers: { 'content-type': 'application/json', 'Webhook-Signature': sign(body, time) }, body,
        })
    }
    const nowSec = Math.floor(Date.now() / 1000)

    // 1. Barrier-synchronized concurrent identical deliveries across 2 admins
    const uidRace = '1'.repeat(32)
    db.run("insert into videos(id,cloudflare_video_id,processing_status,is_published) values(?,?,'processing',0)", [randomUUID(), uidRace])
    const racePayload = { uid: uidRace, readyToStream: true, status: { state: 'ready' }, duration: 18, input: { width: 1280, height: 720 } }
    barrier = createBarrier(2)
    const [r1, r2] = await Promise.all([sendSigned(racePayload, nowSec - 10), sendSigned(racePayload, nowSec - 10)])
    barrier = null
    assert.equal(barrierHits, 2, 'both concurrent requests must pass notifications SELECT together')
    assert(notification23505Count >= 1, 'expected unique index 23505 on concurrent notifications insert')
    assert.equal(r1.status, 200, `race request 1 returned ${r1.status}`)
    assert.equal(r2.status, 200, `race request 2 returned ${r2.status}`)
    assert.equal(noticesFor(uidRace, admin1), 1)
    assert.equal(noticesFor(uidRace, admin2), 1)
    assert.equal(noticesFor(uidRace), 2)
    assert.equal(sysLogsFor(uidRace), 1)
    assert.equal(successLogsFor(uidRace), 1)

    // 2a. Partial pre-existing state: admin1 notified earlier, admin2 missing
    const uidPartial = '2'.repeat(32)
    db.run("insert into videos(id,cloudflare_video_id,processing_status,is_published) values(?,?,'ready',0)", [randomUUID(), uidPartial])
    db.run("insert into notifications(id,user_id,title,message,type,category,metadata) values(?,?, 't','m','success','video_processing',?)",
        [randomUUID(), admin1, JSON.stringify({ video_uid: uidPartial, state: 'ready', delivery_key: terminalKey(uidPartial) })])
    const pRes = await sendSigned({ uid: uidPartial, readyToStream: true, status: { state: 'ready' }, duration: 12 }, nowSec - 8)
    assert.equal(pRes.status, 200)
    assert.equal(noticesFor(uidPartial, admin1), 1)
    assert.equal(noticesFor(uidPartial, admin2), 1)
    assert.equal(successLogsFor(uidPartial), 1)

    // 2b. Partial concurrent race: admin1 inserted after SELECT, before batch INSERT [admin1, admin2]
    const uidPartialRace = '3'.repeat(32)
    db.run("insert into videos(id,cloudflare_video_id,processing_status,is_published) values(?,?,'processing',0)", [randomUUID(), uidPartialRace])
    injectBeforeBatchInsert = () => db.run(
        "insert into notifications(id,user_id,title,message,type,category,metadata) values(?,?, 't','m','success','video_processing',?)",
        [randomUUID(), admin1, JSON.stringify({ video_uid: uidPartialRace, state: 'ready', delivery_key: terminalKey(uidPartialRace) })]
    )
    const prRes = await sendSigned({ uid: uidPartialRace, readyToStream: true, status: { state: 'ready' }, duration: 14 }, nowSec - 6)
    assert.equal(prRes.status, 200)
    assert.equal(noticesFor(uidPartialRace, admin1), 1)
    assert.equal(noticesFor(uidPartialRace, admin2), 1)
    assert.equal(successLogsFor(uidPartialRace), 1)

    // 3. Non-23505 failures (PostgREST 500 & 42501) still fail closed (503) without webhook_logs.success = true, then retry succeeds
    const uidFail = '4'.repeat(32)
    db.run("insert into videos(id,cloudflare_video_id,processing_status,is_published) values(?,?,'processing',0)", [randomUUID(), uidFail])
    const failPayload = { uid: uidFail, readyToStream: true, status: { state: 'ready' }, duration: 20 }
    for (const err of [{ status: 500, code: 'XX000', message: 'internal error' }, { status: 403, code: '42501', message: 'permission denied' }]) {
        failNextNotificationInsert = err
        const res = await sendSigned(failPayload, nowSec - 4)
        assert.equal(res.status, 503, `expected fail-closed 503 for ${err.code}, got ${res.status}`)
        assert.equal(noticesFor(uidFail), 0)
        assert.equal(successLogsFor(uidFail), 0)
    }
    const retryRes = await sendSigned(failPayload, nowSec - 1)
    assert.equal(retryRes.status, 200)
    assert.equal(noticesFor(uidFail, admin1), 1)
    assert.equal(noticesFor(uidFail, admin2), 1)
    assert.equal(successLogsFor(uidFail), 1)
} finally {
    if (worker) await worker.dispose()
    await new Promise(res => supabaseServer.close(() => res()))
}

console.log('PASS PROD-3163 migration index, barrier-synchronized concurrent 23505 race, partial pre-existing/concurrent recovery, and fail-closed non-23505 retry')
