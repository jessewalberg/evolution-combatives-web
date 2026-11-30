/* global URL, Response, setTimeout */
// Workers Issues and request records check (README.md, "Errors and request records").
// 1. Config: every stage in wrangler.jsonc turns on Issues, keeps invocation logs off, names
//    itself in APP_ENV and binds REQUEST_RECORDS to its own dataset; Wrangler is 4.134.0+.
// 2. Runtime: the built Worker runs in Miniflare with every outbound fetch refused here and
//    REQUEST_RECORDS swapped for a printing sink. Each request must write exactly one record and
//    one data point, allowlisted keys and values only, while it carries an email, a query, a
//    cookie, a token and an address. A 5xx answer logs its record once with console.error.
// Build a non-production stage first:
//   CLOUDFLARE_ENV=preview VITE_SUPABASE_URL=https://supabase.invalid bunx vite build
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const dist = resolve(root, 'dist/server')
const require = createRequire(resolve(root, 'package.json'))
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const wrangler = require('wrangler')

const failures = []
const check = (name, ok, detail = '') => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
    if (!ok) failures.push(name)
}

// ---- 1. Config ----
const config = JSON.parse(readFileSync(resolve(root, 'wrangler.jsonc'), 'utf8').replace(/^\s*\/\/.*$/gm, ''))
const datasets = new Set()
for (const [stage, block] of Object.entries({ production: config, ...config.env })) {
    const o = block.observability ?? {}
    check(`${stage}: Workers Issues on`, o.enabled === true && o.issues?.enabled === true)
    check(`${stage}: invocation logs off`, o.logs?.invocation_logs === false)
    check(`${stage}: APP_ENV names the stage`, block.vars?.APP_ENV === stage, String(block.vars?.APP_ENV))
    const bound = (block.analytics_engine_datasets ?? []).filter((d) => d.binding === 'REQUEST_RECORDS')
    const dataset = bound[0]?.dataset
    check(`${stage}: REQUEST_RECORDS bound to its own dataset`, bound.length === 1 && dataset && !datasets.has(dataset), String(dataset))
    datasets.add(dataset)
}
const version = require('wrangler/package.json').version
const [major, minor] = version.split('.').map(Number)
check('Wrangler 4.134.0 or later (observability.issues)', major > 4 || (major === 4 && minor >= 134), version)
const built = JSON.parse(readFileSync(resolve(dist, 'wrangler.json'), 'utf8'))
check('built config keeps Issues and the dataset binding', built.observability?.issues?.enabled === true &&
    built.analytics_engine_datasets?.some((d) => d.binding === 'REQUEST_RECORDS'))

// ---- 2. Runtime ----
// A reserved name, and requests go straight to the Worker's fetcher: nothing can reach a real host.
const ORIGIN = 'https://evolutioncombatives.invalid'
const PLANTED = ['someone@example.com', 'example.com', 'sk_live_planted', 'planted-cookie', '203.0.113.9', 'q=planted']
const ALLOWED = {
    message: (v) => /^[a-z_]+ ([A-Za-z]+|\d{3})$/.test(v),
    timestamp: (v) => /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v),
    severity: (v) => v === 'INFO' || v === 'ERROR',
    app: (v) => v === 'evolution-combatives-admin',
    environment: (v) => ['production', 'staging', 'preview', 'local', 'unknown'].includes(v),
    release: (v) => v === 'unknown' || /^[a-f0-9]{40}$/.test(v),
    requestId: (v) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v),
    route: (v) => /^[a-z_]+$/.test(v),
    method: (v) => ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'OTHER'].includes(v),
    status: (v) => Number.isInteger(v) && v >= 100 && v <= 999,
    elapsedMs: (v) => Number.isInteger(v) && v >= 0,
    operation: (v) => v === 'request',
    errorTag: (v) => v === 'UnhandledError' || v === 'ServerError',
}

const outbound = []
// A check-only entry in front of the build swaps REQUEST_RECORDS for a sink that prints each
// point, synchronously like the real binding, so it lands in the log next to its record.
const CHECK_ENTRY = `
import { env, withEnv } from 'cloudflare:workers'
import app from './index.js'
const sink = { writeDataPoint(point) { console.log('AE_POINT ' + JSON.stringify(point)) } }
const checked = { ...env, REQUEST_RECORDS: sink }
export default { fetch: (request, e, ctx) => withEnv(checked, () => app.fetch(request, e, ctx)) }
`
const modules = [
    { type: 'ESModule', path: resolve(dist, 'check-records-entry.js'), contents: CHECK_ENTRY },
    ...readdirSync(dist, { recursive: true }).filter((f) => f.endsWith('.js')).sort()
        .map((f) => ({ type: 'ESModule', path: resolve(dist, f) })),
]

async function start(overrides = {}) {
    const { workerOptions } = wrangler.unstable_getMiniflareWorkerOptions(resolve(dist, 'wrangler.json'))
    delete workerOptions.analyticsEngineDatasets
    delete workerOptions.modulesRules
    const logs = []
    // Wrangler still returns Miniflare v4 options; this Miniflare converts them.
    const mf = new Miniflare(convertV4MiniflareOptions({
        workers: [{
            ...workerOptions,
            name: 'app',
            modules,
            modulesRoot: dist,
            bindings: { ...workerOptions.bindings, SUPABASE_URL: 'https://supabase.invalid', SUPABASE_ANON_KEY: 'standin', ...overrides },
            async outboundService(request) {
                outbound.push(new URL(request.url).host)
                return new Response('refused by check-records', { status: 599 })
            },
        }],
        handleStructuredLogs: (log) => logs.push(log),
    }))
    await mf.ready
    return { mf, logs, worker: await mf.getWorker('app') }
}

async function exercise(app, name, path, init, expect) {
    const seen = app.logs.length
    const res = await app.worker.fetch(`${ORIGIN}${path}`, {
        redirect: 'manual',
        ...init,
        headers: { 'cf-connecting-ip': '203.0.113.9', cookie: 'sb-access-token=planted-cookie', authorization: 'Bearer sk_live_planted', ...init?.headers },
    })
    await res.arrayBuffer()
    if (!res.headers.get('x-request-id')) {
        // Fail closed: this answer did not come from the local build.
        console.log(`FAIL ${name}: the answer did not come from the local Worker (status ${res.status}); stopping`)
        await app.mf.dispose()
        process.exit(1)
    }
    await new Promise((r) => setTimeout(r, 300)) // logs arrive over a pipe
    const logs = app.logs.slice(seen)
    const found = logs.filter((l) => l.message.startsWith('{') && l.message.includes('"operation":"request"'))
    const points = logs.filter((l) => l.message.startsWith('AE_POINT ')).map((l) => JSON.parse(l.message.slice(9)))
    const record = found[0] ? JSON.parse(found[0].message) : {}
    const point = points[0] ?? {}
    check(`${name}: one record, one data point`, found.length === 1 && points.length === 1, `${found.length} records, ${points.length} points`)
    const extra = Object.keys(record).filter((k) => !(k in ALLOWED))
    const bad = Object.keys(record).filter((k) => k in ALLOWED && !ALLOWED[k](record[k]))
    check(`${name}: only allowlisted fields`, extra.length + bad.length === 0, [...extra.map((k) => `extra ${k}`), ...bad.map((k) => `bad ${k}`)].join(', '))
    const text = JSON.stringify(found) + JSON.stringify(points)
    const leaked = PLANTED.filter((s) => text.includes(s))
    check(`${name}: no URL, query, address, cookie, token or email`, leaked.length === 0 && !text.includes('://') && !text.includes('@'), leaked.join(', '))
    check(`${name}: route ${expect.route}, status ${expect.status}`, record.route === expect.route && record.status === res.status && res.status === expect.status, `${record.route} ${res.status}`)
    check(`${name}: X-Request-ID matches the record`, res.headers.get('x-request-id') === record.requestId)
    check(`${name}: data point carries the same record`, point.indexes?.[0] === record.route &&
        JSON.stringify(point.blobs) === JSON.stringify([record.environment, record.release, record.route, record.method, record.errorTag ?? '', record.severity, record.requestId]) &&
        JSON.stringify(point.doubles) === JSON.stringify([record.status, record.elapsedMs, 0, 0, 0]))
    const error = res.status >= 500
    const errorLines = found.filter((l) => l.level === 'error').length
    check(`${name}: ${error ? 'one' : 'no'} console.error record`, errorLines === (error ? 1 : 0) && (!error || record.errorTag), `${errorLines}`)
}

const app = await start()
try {
    await exercise(app, 'health', '/api/health?email=someone@example.com&q=planted', {}, { route: 'health', status: 200 })
    await exercise(app, 'login page', '/login?redirectTo=%2Fusers%2Fsomeone%40example.com', {}, { route: 'page_auth', status: 200 })
    await exercise(app, 'guarded page', '/users/someone@example.com?q=planted', {}, { route: 'page_users', status: 302 })
    await exercise(app, 'api without a session', '/api/content/videos?q=planted', {}, { route: 'api_content', status: 401 })
    await exercise(app, 'unknown path', '/someone@example.com/planted', {}, { route: 'other', status: 302 })
    await exercise(app, 'mobile token check', '/api/mobile/video/signed-url',
        { method: 'POST', body: '{"videoId":"someone@example.com"}', headers: { 'content-type': 'application/json' } },
        { route: 'api_mobile', status: 401 })
    check('interception active (the token check reached supabase.invalid, refused here)', outbound.includes('supabase.invalid'), outbound.join(', '))
} finally {
    await app.mf.dispose()
}

// A 5xx answer: an unset Stripe price makes the outermost middleware answer 500.
const broken = await start({ STRIPE_BEGINNER_PRICE_ID: '' })
try {
    await exercise(broken, 'server error', '/api/health?email=someone@example.com', {}, { route: 'health', status: 500 })
} finally {
    await broken.mf.dispose()
}

// No console line of either run, from the app or its libraries, may carry a planted value.
const everyLine = [...app.logs, ...broken.logs].map((l) => l.message).join('\n')
const leakedAnywhere = PLANTED.filter((s) => everyLine.includes(s))
check('no console line carries a planted value', leakedAnywhere.length === 0, leakedAnywhere.join(', '))

console.log(failures.length === 0 ? 'check-records: all passed' : `check-records: ${failures.length} failed`)
process.exit(failures.length === 0 ? 0 : 1)
