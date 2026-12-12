/* global URL, Response, setTimeout, Buffer, performance */
// Workers Issues and request records check (README.md, "Errors and request records").
// 1. Config: every stage in wrangler.jsonc turns on Issues, keeps invocation logs and traces off, names
//    itself in APP_ENV and binds REQUEST_RECORDS to its own dataset; Wrangler is 4.134.0+.
// 2. Runtime: the built Worker runs in Miniflare with every outbound fetch refused here and
//    REQUEST_RECORDS swapped for a printing sink. Each request must write exactly one record and
//    one data point, allowlisted keys and values only, while it carries an email, a query, a
//    cookie, a token and an address. A 5xx answer logs its record once with console.warn, its console copy
//    saying severity WARN and its data point ERROR.
// 3. Planted faults in a copy of the build: a logged error keeps classes and code locations, never text.
//    Every fault runs twice: Miniflare's file:// module names, and Cloudflare's bare bundle paths.
// 4. The app's own log lines: Supabase Auth's refusals (answered inside the check), a throw in the Stripe
//    price check and a planted user agent leave no planted text in any console line or record.
// 5. Signed-in paths against in-process Supabase and Stream stand-ins: Stream's errorReasonText (mobile and
//    admin video) and a checkout's request-body tiers reach no line.
// 6. The hourly fill: only missing values, within its caps and budgets (slow vendors too), one record a run;
//    Sync Status refuses a caller without a session (docs/video-processing.md).
// Build a non-production stage first:
//   CLOUDFLARE_ENV=preview VITE_SUPABASE_URL=https://supabase.invalid bunx vite build
// Paired base and head runs (the failing record's console copy at WARN, README.md):
//   CHECK_PAIR_OUT=<file> writes every request's answer, records, data points and line heads, with per-run
//     values (time, request ID, release, durations) blanked.
//   CHECK_RECORD_SEVERITY=ERROR expects a failing record's console copy to say ERROR, as before the change;
//     only for a base run on an older commit.
//   CHECK_PAIR_BASE=<file> requires this run to equal a base run's file in everything but a failing record's
//     console copy severity: ERROR there, WARN here.
import { cpSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'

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
    // A trace records each subrequest's URL and query and the request's user agent (README.md).
    check(`${stage}: traces off`, o.traces?.enabled === false, JSON.stringify(o.traces))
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
check('built config keeps traces off', built.observability?.traces?.enabled === false, JSON.stringify(built.observability?.traces))
// The hourly fill (docs/video-processing.md): production only, once an hour at a fixed minute that is not :00.
// `triggers` inherits into env blocks, so staging and preview must say so with an empty list.
const crons = (block) => block?.triggers?.crons
check('production: one hourly schedule at a fixed minute, not :00', crons(config)?.length === 1 &&
    /^([1-9]|[1-5]\d) \* \* \* \*$/.test(crons(config)[0]), JSON.stringify(crons(config)))
for (const stage of ['staging', 'preview']) {
    check(`${stage}: no schedule (an explicit empty list)`, Array.isArray(crons(config.env?.[stage])) && crons(config.env[stage]).length === 0,
        JSON.stringify(crons(config.env?.[stage])))
}
check('built config (not production): no schedule', built.vars?.APP_ENV !== 'production' && Array.isArray(crons(built)) && crons(built).length === 0,
    `${built.vars?.APP_ENV} ${JSON.stringify(crons(built))}`)

// ---- 2. Runtime ----
// A reserved name, and requests go straight to the Worker's fetcher: nothing can reach a real host.
const ORIGIN = 'https://evolutioncombatives.invalid'
// A failing record's console copy says WARN (Cloudflare reads a JSON line's severity as its level);
// its data point keeps ERROR in blob 6.
const RECORD_SEVERITY = process.env.CHECK_RECORD_SEVERITY ?? 'WARN'
const isRecord = (l) => l.message.startsWith('{') && l.message.includes('"operation":"request"')
// Every request's observable result, per-run values blanked, for a paired base and head run.
const pairs = []
// Per-run values: the release, ISO times (health's timestamp, a rate-limit reset), a page's dehydrated
// fetch times (`u:<epoch ms>`) and Supabase's random PKCE code verifier cookie.
const blank = (text, requestId) => (requestId ? text.replaceAll(requestId, '<requestId>') : text)
    .replace(/\b[0-9a-f]{40}\b/g, '<sha>')
    .replace(/\b\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z\b/g, '<time>')
    .replace(/\bu:\d{13}\b/g, 'u:<ms>')
    .replace(/(code-verifier=base64-)[A-Za-z0-9+/=_-]+/g, '$1<random>')
function pair(name, res, body, lines) {
    const requestId = res.headers.get('x-request-id') ?? ''
    const headers = Object.fromEntries([...res.headers].filter(([k]) => k !== 'x-request-id'))
    pairs.push({
        name,
        status: res.status,
        body: blank(body, requestId),
        headers: JSON.parse(blank(JSON.stringify(headers), requestId)),
        records: lines.filter(isRecord).map((l) => {
            const { timestamp: _t, requestId: _r, elapsedMs: _e, release: _s, ...rest } = JSON.parse(l.message)
            return { level: l.level, ...rest }
        }),
        points: lines.filter((l) => l.message.startsWith('AE_POINT ')).map((l) => {
            const point = JSON.parse(l.message.slice(9))
            return { ...point, blobs: point.blobs.map((b, i) => (i === 1 ? '<release>' : i === 6 ? '<requestId>' : b)),
                doubles: point.doubles.map((d, i) => (i === 1 ? '<ms>' : d)) }
        }),
        // Other lines by level and first line only: frames carry line and column numbers, which move with the bundle.
        heads: lines.filter((l) => !isRecord(l) && !l.message.startsWith('AE_POINT '))
            .map((l) => `${l.level} ${blank(l.message.split('\n')[0], requestId)}`),
    })
}
const PLANTED =['someone@example.com', 'example.com', 'sk_live_planted', 'planted-cookie', '203.0.113.9', 'q=planted']
const ALLOWED = {
    message: (v) => /^[a-z_]+ ([A-Za-z]+|\d{3})$/.test(v),
    timestamp: (v) => /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v),
    severity: (v) => v === 'INFO' || v === RECORD_SEVERITY,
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
// A check-only console inspector loads before the app, so the app's wrapper hands it what the
// console finally receives; it reports each Error's level, name and message on a log-level line.
const CHECK_CONSOLE = `
for (const level of ['error', 'warn']) {
    const real = console[level].bind(console)
    console[level] = (...args) => {
        for (const a of args) if (a instanceof Error) console.log('CHECK_ERROR ' + JSON.stringify({ level, name: a.name, message: a.message }))
        real(...args)
    }
}
`
const CHECK_ENTRY = `
import { env, withEnv } from 'cloudflare:workers'
import './check-records-console.js'
import app from './index.js'
const sink = { writeDataPoint(point) { console.log('AE_POINT ' + JSON.stringify(point)) } }
const checked = { ...env, REQUEST_RECORDS: sink }
export default {
    fetch: (request, e, ctx) => withEnv(checked, () => app.fetch(request, e, ctx)),
    scheduled: (controller, e, ctx) => withEnv(checked, () => app.scheduled?.(controller, e, ctx)),
}
`
// Module naming: Miniflare names each module by a file:// URL. With `bare`, each module carries
// `//# sourceURL=<bundle path>`, so every call site names its module as Cloudflare does
// (`assets/x.js`; life domains/projects/tools/2026-11-30-callsite-probe). Miniflare keeps a sourceURL
// a module already has.
const named = (path, contents, bare) => bare ? `${contents}\n//# sourceURL=${path}\n` : contents
const modulesOf = (from, bare = false) => [
    { type: 'ESModule', path: resolve(from, 'check-records-entry.js'), contents: named('check-records-entry.js', CHECK_ENTRY, bare) },
    { type: 'ESModule', path: resolve(from, 'check-records-console.js'), contents: named('check-records-console.js', CHECK_CONSOLE, bare) },
    ...readdirSync(from, { recursive: true }).filter((f) => f.endsWith('.js') || f.endsWith('.mjs')).sort()
        .map((f) => ({ type: 'ESModule', path: resolve(from, f), contents: named(f.split('\\').join('/'), readFileSync(resolve(from, f), 'utf8'), bare) })),
]

// `answer` may stand in for a vendor: it answers an intercepted request inside this process (nothing is sent).
async function start(overrides = {}, from = dist, answer = () => undefined, bare = false) {
    const { workerOptions } = wrangler.unstable_getMiniflareWorkerOptions(resolve(from, 'wrangler.json'))
    delete workerOptions.analyticsEngineDatasets
    delete workerOptions.modulesRules
    const logs = []
    // Wrangler still returns Miniflare v4 options; this Miniflare converts them.
    const mf = new Miniflare(convertV4MiniflareOptions({
        workers: [{
            ...workerOptions,
            name: 'app',
            modules: modulesOf(from, bare),
            modulesRoot: from,
            bindings: { ...workerOptions.bindings, SUPABASE_URL: 'https://supabase.invalid', SUPABASE_ANON_KEY: 'standin', ...overrides },
            async outboundService(request) {
                outbound.push(new URL(request.url).host)
                return (await answer(request)) ?? new Response('refused by check-records', { status: 599 })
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
    const body = await res.text()
    if (!res.headers.get('x-request-id')) {
        // Fail closed: this answer did not come from the local build.
        console.log(`FAIL ${name}: the answer did not come from the local Worker (status ${res.status}); stopping`)
        await app.mf.dispose()
        process.exit(1)
    }
    await new Promise((r) => setTimeout(r, 300)) // logs arrive over a pipe
    const logs = app.logs.slice(seen)
    pair(name, res, body, logs)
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
    const error = res.status >= 500
    // The data point keeps ERROR for a failure, whatever its console copy says.
    check(`${name}: data point carries the same record, severity ${error ? 'ERROR' : 'INFO'} in blob 6`, point.indexes?.[0] === record.route &&
        JSON.stringify(point.blobs) === JSON.stringify([record.environment, record.release, record.route, record.method, record.errorTag ?? '', error ? 'ERROR' : 'INFO', record.requestId]) &&
        JSON.stringify(point.doubles) === JSON.stringify([record.status, record.elapsedMs, 0, 0, 0]), JSON.stringify(point.blobs?.[5]))
    // A failure's record is a warn-level line saying WARN; its error-level line is the sanitized Error.
    const level = found[0]?.level
    check(`${name}: record at ${error ? 'warn' : 'info'} level, its console copy saying ${error ? RECORD_SEVERITY : 'INFO'}`,
        level === (error ? 'warn' : 'info') && record.severity === (error ? RECORD_SEVERITY : 'INFO') && (!error || record.errorTag),
        `${level}, ${record.severity}`)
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

// ---- 3. Logged errors keep classes and code locations, never message text ----
// A copy of the build gets faults planted in its health handler and its Worker entry; each
// message (and each cause's) carries an email, a URL with a query and a 40-character token.
const faultDist = resolve(root, 'dist/check-faults')
rmSync(faultDist, { recursive: true, force: true })
cpSync(dist, faultDist, { recursive: true })
const TOKEN = 'tok_' + 'Q7'.repeat(18)
const TEXT = `planted someone@example.com https://evolutioncombatives.invalid/a?token=${TOKEN}`
// Text that reads as build-owned frames under either naming; it must never print as one.
const FAKE_FRAMES = [
    '    at visitor (assets/visitor-token.js:1:2)',
    `    at visitor (file://${faultDist}/assets/visitor-token.js:1:2)`,
    '    at assets/visitor-token.js:3:4',
    `    at file://${faultDist}/assets/visitor-token.js:3:4`,
]
const FAULTS = `
    const __q = new URL(arguments[0].request.url).searchParams
    if (__q.has('faultA')) throw new TypeError(${JSON.stringify(TEXT)})
    if (__q.has('faultB')) throw new RangeError(${JSON.stringify(TEXT)})
    if (__q.has('faultCause')) throw new Error(${JSON.stringify(TEXT)}, { cause: new SyntaxError(${JSON.stringify(TEXT)}) })
    if (__q.has('faultName')) { const e = new Error(${JSON.stringify(TEXT)}); e.name = 'Bad name someone@example.com'; throw e }
    if (__q.has('faultLoop')) { const a = new TypeError(${JSON.stringify(TEXT)}); a.cause = new RangeError(${JSON.stringify(TEXT)}, { cause: a }); throw a }
    if (__q.has('faultGetter')) { const e = new Error(${JSON.stringify(TEXT)}); Object.defineProperty(e, 'name', { get() { throw new Error(${JSON.stringify(TEXT)}) } }); throw e }
    if (__q.has('faultComputedName')) { const v = 'visitor@example.invalid'; const C = { [v]: class extends Error {} }[v]; throw new C(${JSON.stringify(TEXT)}) }
    if (__q.has('faultEval')) await (await import('./check-records-eval.js')).run()
    if (__q.has('faultMjs')) await (await import('./check-records-legit.mjs')).run()
    if (__q.has('faultStackText')) {
        // A stack replaced with text before it was read: every line looks like a frame in both namings.
        const e = new TypeError(${JSON.stringify(TEXT)})
        e.stack = ['TypeError: ' + ${JSON.stringify(TEXT)},
            ...${JSON.stringify(FAKE_FRAMES)},
            '    at eval (https://example.invalid/reset?token=${TOKEN}:1:7)',
            '    at up (assets/../../etc/token.js:1:2)',
            '    at mail (assets/someone@example.js:1:2)',
            '    at anon (<anonymous>)'].join('\\n')
        throw e
    }
    if (__q.has('faultReassigned')) {
        // A message reassigned after the error was made: its stack header then reads like frames.
        const e = new Error(${JSON.stringify(TEXT)})
        e.message = 'Error\\n' + ${JSON.stringify(FAKE_FRAMES.join('\n'))}
        throw e
    }
    if (__q.has('faultRestore')) {
        // Other code sets its own hook and puts the previous one back (React DOM's server renderer does).
        const previous = Error.prepareStackTrace
        Error.prepareStackTrace = () => 'other hook'
        void new Error('probe').stack
        Error.prepareStackTrace = previous
        throw new TypeError(${JSON.stringify(TEXT)})
    }
    if (__q.has('faultStream')) {
        // Two errors logged after the answer started, from a streamed body.
        return new Response(new ReadableStream({ async pull(c) {
            await new Promise((r) => setTimeout(r, 20))
            console.error(new TypeError(${JSON.stringify(TEXT)}))
            console.error(new RangeError(${JSON.stringify(TEXT)}))
            c.enqueue(new TextEncoder().encode('ok')); c.close()
        } }), { status: 200 })
    }
    if (__q.has('faultDomException')) throw new DOMException(${JSON.stringify(TEXT)}, 'AbortError')
    if (__q.has('faultDeep')) { let e = new URIError(${JSON.stringify(TEXT)}); for (let i = 0; i < 6; i++) e = new Error(${JSON.stringify(TEXT)}, { cause: e }); throw e }
    if (__q.has('faultDeeper')) {
        // Each error made 12 calls deep, so every link has V8's 10 call sites: more than 100 in all.
        const deepen = (n, make) => (n ? deepen(n - 1, make) : make())
        let e = deepen(12, () => new URIError(${JSON.stringify(TEXT)}))
        for (let i = 0; i < 20; i++) { const cause = e; e = deepen(12, () => new Error(${JSON.stringify(TEXT)}, { cause })) }
        throw e
    }
    if (__q.has('faultStringCause')) throw new Error(${JSON.stringify(TEXT)}, { cause: ${JSON.stringify(TEXT)} })
`
const routerFile = readdirSync(resolve(faultDist, 'assets')).map((f) => resolve(faultDist, 'assets', f))
    .find((f) => f.endsWith('.js') && readFileSync(f, 'utf8').includes('"x-commit-sha"'))
let routerSource = routerFile ? readFileSync(routerFile, 'utf8') : ''
const handlerAt = routerSource.lastIndexOf('async function ', routerSource.indexOf('"x-commit-sha"'))
const bodyAt = routerSource.indexOf('{', routerSource.indexOf(')', handlerAt)) + 1
// The Worker entry's boundary call: in index.js or, with newer Vite, an assets/worker-entry chunk.
const ENTRY_CALL = /return serve\(request, async \(\) => ([\w$]+\.fetch\(request, opts\))\)/
const indexFile = readdirSync(faultDist, { recursive: true }).filter((f) => f.endsWith('.js'))
    .map((f) => resolve(faultDist, f)).find((f) => ENTRY_CALL.test(readFileSync(f, 'utf8'))) ?? resolve(faultDist, 'index.js')
const indexSource = readFileSync(indexFile, 'utf8')
const entryFault = indexSource.replace(ENTRY_CALL,
    (_, call) => `return serve(request, async () => { const q = new URL(request.url).searchParams
        if (q.has('faultEntry')) throw new TypeError(${JSON.stringify(TEXT)}, { cause: new RangeError(${JSON.stringify(TEXT)}) })
        if (q.has('faultEntryGetter')) { const e = new Error(${JSON.stringify(TEXT)}); Object.defineProperty(e, 'name', { get() { throw new Error(${JSON.stringify(TEXT)}) } }); throw e }
        return ${call} })`)
// The Stripe price check's catch in the request middleware (src/start.ts): a throw there carrying the text.
const STRIPE_CALL = 'assertStripePriceIdsConfigured(new URL(request.url).hostname);'
const startFile = readdirSync(resolve(faultDist, 'assets')).map((f) => resolve(faultDist, 'assets', f))
    .find((f) => f.endsWith('.js') && readFileSync(f, 'utf8').includes(STRIPE_CALL))
const startSource = startFile ? readFileSync(startFile, 'utf8') : ''
const stripeFault = startSource.replace(STRIPE_CALL,
    `if (new URL(request.url).searchParams.has('faultStripe')) throw new Error(${JSON.stringify(TEXT)}); ${STRIPE_CALL}`)
const placed = routerFile && handlerAt > 0 && bodyAt > handlerAt && entryFault !== indexSource &&
    startFile && startFile !== routerFile && startFile !== indexFile && stripeFault !== startSource
check('faults planted in a copy of the build (health handler, Worker entry, Stripe price check)', placed)
if (placed) {
    writeFileSync(startFile, stripeFault)
    routerSource = routerSource.slice(0, bodyAt) + FAULTS + routerSource.slice(bodyAt)
    writeFileSync(routerFile, routerSource)
    // In its own module: workerd names a module holding a direct eval by a relative path, which would hide
    // the router's file:// frames (the real build holds no eval).
    writeFileSync(resolve(dirname(routerFile), 'check-records-eval.js'),
        `export function run() { eval('throw new TypeError(' + ${JSON.stringify(JSON.stringify(TEXT))} + ')\\n//# sourceURL=https://example.invalid/reset?token=${TOKEN}') }\n`)
    // An .mjs module inside the bundle folder: only .js files are code locations.
    writeFileSync(resolve(dirname(routerFile), 'check-records-legit.mjs'),
        `export function run() { throw new TypeError(${JSON.stringify(TEXT)}) }\n`)
    writeFileSync(indexFile, entryFault)
}

// The instance and module naming of the fault suite now running (runFaults below runs it twice).
let faulty = null
let naming = 'file'
const faultLogs = []
const leaksIn = (text) => [TOKEN, 'someone@', 'token=', 'planted', 'Bad name'].filter((s) => text.includes(s))
// A leaking line as printed on failure: planted values masked, lines joined, at most 400 characters.
const masked = (text) => text.split('\n').map((l) => l.trim()).join(' ').replaceAll(TOKEN, '<token>')
    .replaceAll('someone@example.com', '<email>').replace(/https:\/\/evolutioncombatives\.invalid\/a\?token=<token>/g, '<url?token>')
    .slice(0, 400)
// workerd prints a logged Error as its stack: each class alone on a line, then its frames. Two display
// forms are undone first: a stack with no frame prints in brackets (`[Error\nTypeError]`), and a
// one-class stack prints its first line as `Error [TypeError]`.
const unwrap = (logged) => {
    // Only a multi-line stack: the string `[Error]` (a reduction that failed) prints as written.
    const text = /^\[[^\n]*\n[\s\S]*\]$/.test(logged) && !/\n\s*at /.test(logged) ? logged.slice(1, -1) : logged
    // A one-class stack with no frame prints on one line in both forms at once: `[Error [TypeError]]`.
    return text.replace(/^\[Error \[([A-Za-z]+)\]\]$/, '$1').replace(/^Error \[([A-Za-z]+)\](?=\n|$)/, '$1')
}
const chainOf = (logged) => unwrap(logged).split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('at ')).join(' <- ')
const FILE = /^[A-Za-z0-9_][A-Za-z0-9_./-]*\.js$/
// A build-owned frame under the current naming: `at <root><file>:<line>:<column>`, the root empty when bare.
function ownFrame(frame) {
    const match = /^at (.+):([1-9]\d*):([1-9]\d*)$/.exec(frame)
    if (!match) return false
    const root = naming === 'bare' ? '' : `file://${faultDist}/`
    if (!match[1].startsWith(root)) return false
    const file = match[1].slice(root.length)
    return FILE.test(file) && !file.includes('..')
}
// The first code location under the root cause's line (the last class line) of a logged error's stack.
const rootLocation = (logged) => {
    const lines = logged.split('\n').map((l) => l.trim())
    const last = lines.findLastIndex((l) => l && !l.startsWith('at '))
    return last >= 0 ? (lines.slice(last + 1).find((l) => l.startsWith('at ')) ?? '') : ''
}
async function fault(baseName, query, expect) {
    const name = `[${naming}] ${baseName}`
    const seen = faulty.logs.length
    const res = await faulty.worker.fetch(`${ORIGIN}/api/health?${query}`, { headers: { 'cf-connecting-ip': '203.0.113.9' } })
    const body = await res.text()
    await new Promise((r) => setTimeout(r, 300))
    const lines = faulty.logs.slice(seen)
    pair(name, res, body, lines)
    const atError = lines.filter((l) => l.level === 'error')
    const records = lines.filter((l) => l.message.startsWith('{') && l.message.includes('"operation":"request"'))
    const record = records[0] ? JSON.parse(records[0].message) : {}
    const fieldsOk = Object.keys(record).every((k) => k in ALLOWED && ALLOWED[k](record[k]))
    check(`${name}: answers 500; its record is at warn level saying ${RECORD_SEVERITY}, fields as before`, res.status === 500 && records.length === 1 &&
        records[0].level === 'warn' && fieldsOk && record.severity === RECORD_SEVERITY && record.route === 'health' && record.errorTag === expect.tag,
    `${res.status}, ${records.length} records, ${records[0]?.level}, ${record.severity}, ${record.errorTag}`)
    const points = lines.filter((l) => l.message.startsWith('AE_POINT ')).map((l) => JSON.parse(l.message.slice(9)))
    check(`${name}: one data point, severity ERROR in blob 6`, points.length === 1 && points[0].blobs?.[5] === 'ERROR' &&
        points[0].blobs?.[4] === expect.tag, `${points.length} points, ${JSON.stringify(points[0]?.blobs?.[5])}`)
    const logged = atError.length === 1 ? unwrap(atError[0].message) : ''
    check(`${name}: exactly one error-level line, the sanitized Error ${expect.chain}`, atError.length === 1 && chainOf(logged) === expect.chain,
        `${atError.length}: ${atError.map((l) => masked(chainOf(l.message))).join(' | ')}`)
    const frames = logged.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('at '))
    const foreign = frames.filter((f) => !ownFrame(f))
    check(`${name}: every frame is a build-owned location`, foreign.length === 0, foreign.join(' | '))
    check(`${name}: no frame comes from planted text or an .mjs module`, !/visitor-token|\.mjs|token\.js|example\.js/.test(frames.join('\n')),
        frames.filter((f) => /visitor-token|\.mjs|token\.js|example\.js/.test(f)).join(' | '))
    if (expect.rootFrame) {
        // The root cause was thrown in the build's own code: its code line must print, under either naming.
        check(`${name}: the root cause keeps a code location`, ownFrame(rootLocation(logged)), rootLocation(logged) || 'none')
    }
    const errors = lines.filter((l) => l.message.startsWith('CHECK_ERROR ')).map((l) => JSON.parse(l.message.slice(12))).filter((e) => e.level === 'error')
    if (expect.message) {
        check(`${name}: the Error is named ${expect.name}, message "${expect.message}"`,
            errors.length === 1 && errors[0].name === expect.name && errors[0].message === expect.message, JSON.stringify(errors))
    }
    const leaked = leaksIn(lines.map((l) => l.message).join('\n') + body)
    check(`${name}: no planted text in any console line, record or answer`, leaked.length === 0, leaked.join(', '))
    for (const l of lines.filter((l) => leaksIn(l.message).length)) console.log(`  leaked at ${l.level}: ${masked(l.message)}`)
    return logged
}
// The first code location under a class's own line in a logged error's stack.
const locationOf = (logged, cls) => {
    const lines = logged.split('\n')
    const at = lines.findIndex((l) => l.trim() === cls)
    return at >= 0 ? (lines.slice(at + 1).find((l) => l.trim().startsWith('at '))?.trim() ?? '') : ''
}
// workerd refuses code generation from strings, so eval throws its own EvalError before the sourceURL frame exists.
const expectEval = 'EvalError'
// Errors logged from a streamed body after the answer started: one error-level line per request, ever.
async function streamFault() {
    const name = `[${naming}] two errors from a streamed body`
    const seen = faulty.logs.length
    const res = await faulty.worker.fetch(`${ORIGIN}/api/health?faultStream`, { headers: { 'cf-connecting-ip': '203.0.113.9' } })
    const body = await res.text()
    await new Promise((r) => setTimeout(r, 300))
    pair(name, res, body, faulty.logs.slice(seen))
    const lines = faulty.logs.slice(seen).filter((l) => !l.message.startsWith('CHECK_ERROR ') && !l.message.startsWith('AE_POINT '))
    const own = lines.filter((l) => !(l.message.startsWith('{') && l.message.includes('"operation":"request"')))
    check(`${name}: answers 200; the first logged Error at error level, the second at warn`,
        res.status === 200 && own.length === 2 && own[0].level === 'error' && own[1].level === 'warn' &&
        chainOf(own[0].message) === 'TypeError' && chainOf(own[1].message) === 'RangeError',
        `${res.status}, ${own.map((l) => `${l.level} ${masked(chainOf(l.message))}`).join(' | ')}`)
    const leaked = leaksIn(lines.map((l) => l.message).join('\n') + body)
    check(`${name}: no planted text in any console line, record or answer`, leaked.length === 0, leaked.join(', '))
}
const ROOT = { rootFrame: true }
const deepest = Array(16).fill('Error').join(' <- ')
async function runFaults(bare) {
    naming = bare ? 'bare' : 'file'
    faulty = await start({}, faultDist, () => undefined, bare)
    try {
        // A server-rendered page first: React DOM's renderer may set and restore Error.prepareStackTrace.
        const page = await faulty.worker.fetch(`${ORIGIN}/login`)
        await page.arrayBuffer()
        const a = await fault('fault A', 'faultA', { ...ROOT, chain: 'TypeError', tag: 'ServerError', name: 'TypeError', message: 'TypeError' })
        const b = await fault('fault B', 'faultB', { ...ROOT, chain: 'RangeError', tag: 'ServerError', name: 'RangeError', message: 'RangeError' })
        const whereA = locationOf(a, 'TypeError')
        const whereB = locationOf(b, 'RangeError')
        check(`[${naming}] faults A and B keep different classes and code locations`, ownFrame(whereA) && ownFrame(whereB) && whereA !== whereB, `${whereA || 'none'} / ${whereB || 'none'}`)
        await fault('cause chain', 'faultCause', { ...ROOT, chain: 'Error <- SyntaxError', tag: 'ServerError', name: 'SyntaxError', message: 'Error <- SyntaxError' })
        await fault('name with a space and an email', 'faultName', { ...ROOT, chain: 'Error', tag: 'ServerError', name: 'Error', message: 'Error' })
        await fault('cause loop', 'faultLoop', { ...ROOT, chain: 'TypeError <- RangeError', tag: 'ServerError', name: 'RangeError', message: 'TypeError <- RangeError' })
        // TanStack Start 1.169+ logs the route's error itself (no h3 HTTPError reading its name first): the console
        // wrapper's reduction fails on the getter and prints `[Error]`, and the answer is Start's own 500.
        await fault('throwing name getter in a route', 'faultGetter', { chain: '[Error]', tag: 'ServerError' })
        await fault('throwing name getter at the entry', 'faultEntryGetter', { chain: '[Error]', tag: 'UnhandledError' })
        await fault('class name computed from an email', 'faultComputedName', { ...ROOT, chain: 'Error', tag: 'ServerError', name: 'Error', message: 'Error' })
        await fault('eval with a sourceURL holding a token', 'faultEval', { chain: expectEval, tag: 'ServerError' })
        const text = await fault('a stack replaced with text', 'faultStackText',
            { chain: 'TypeError', tag: 'ServerError', name: 'TypeError', message: 'TypeError' })
        const textFrames = text.split('\n').slice(text.split('\n').findIndex((l) => l.trim() === 'TypeError') + 1).map((l) => l.trim()).filter(Boolean)
        check(`[${naming}] a stack replaced with text: no frame is read from it`, textFrames.length === 0, textFrames.join(' | '))
        await fault('a message reassigned to look like frames', 'faultReassigned', { ...ROOT, chain: 'Error', tag: 'ServerError', name: 'Error', message: 'Error' })
        await fault('a throw from an .mjs module', 'faultMjs', { chain: 'TypeError', tag: 'ServerError', name: 'TypeError', message: 'TypeError' })
        await fault('a hook set and restored by other code', 'faultRestore', { ...ROOT, chain: 'TypeError', tag: 'ServerError', name: 'TypeError', message: 'TypeError' })
        await fault('DOMException AbortError', 'faultDomException', { chain: 'AbortError', tag: 'ServerError', name: 'AbortError', message: 'AbortError' })
        await fault('a cause chain of 8 links', 'faultDeep', { ...ROOT, chain: 'Error <- Error <- Error <- Error <- Error <- Error <- URIError', tag: 'ServerError', name: 'URIError',
            message: 'Error <- Error <- Error <- Error <- Error <- Error <- URIError' })
        const deep = await fault('a cause chain of 22 links', 'faultDeeper', { chain: deepest, tag: 'ServerError', name: 'Error', message: `${deepest} <- …` })
        const perLink = deep.split('\n').reduce((counts, l) => (l.trim().startsWith('at ') ? (counts[counts.length - 1] += 1) : counts.push(0), counts), [])
        const total = perLink.reduce((s, n) => s + n, 0)
        // The 16 Errors printed have 10 call sites each, so the 100 cap binds and the root cause (the last link
        // printed) keeps its frames.
        check(`[${naming}] a cause chain of 22 links: 16 links, at most 20 frames a link, 100 in all, the root cause's kept`,
            perLink.length === 16 && Math.max(...perLink) <= 20 && total === 100 && perLink[15] > 0,
            `${perLink.length} links, ${total} frames, max ${Math.max(...perLink)}, root ${perLink[15]}`)
        await fault('cause that is not an Error', 'faultStringCause', { chain: 'Error <- [string]', tag: 'ServerError', name: 'Error', message: 'Error <- [string]' })
        const entry = await fault('throw in the Worker entry', 'faultEntry', { ...ROOT, chain: 'TypeError <- RangeError', tag: 'UnhandledError', name: 'RangeError', message: 'health UnhandledError: TypeError <- RangeError' })
        const whereEntry = locationOf(entry, 'TypeError')
        check(`[${naming}] throw in the Worker entry: code location kept`,
            ownFrame(whereEntry) && whereEntry.includes(`${indexFile.split('/').pop()}:`), whereEntry || 'none')
        // src/start.ts logged this error's message as a string; now the Error itself, after fixed text.
        await fault('throw in the Stripe price check', 'faultStripe',
            { ...ROOT, chain: 'Stripe price configuration is invalid: Error', tag: 'ServerError', name: 'Error', message: 'Error' })
        await streamFault()
    } finally {
        faultLogs.push(...faulty.logs)
        await faulty.mf.dispose()
    }
}
if (placed) {
    // Every fault runs as Miniflare names modules (file:// URLs) and as Cloudflare does (bare bundle paths).
    await runFaults(false)
    await runFaults(true)
}

// ---- 4. The app's own log lines carry no vendor or visitor text ----
// Supabase Auth refuses a login and a sign-up with a message carrying the planted text: answered here, inside
// this process, for supabase.invalid only (nothing is sent). A mobile request carries it in its user agent.
const vendorAnswers = []
const vendor = await start({}, dist, (request) => {
    const url = new URL(request.url)
    if (url.host !== 'supabase.invalid' || !['/auth/v1/token', '/auth/v1/signup'].includes(url.pathname)) return undefined
    vendorAnswers.push(url.pathname)
    const code = url.pathname === '/auth/v1/token' ? 'invalid_credentials' : 'validation_failed'
    return new Response(JSON.stringify({ code: 400, error_code: code, msg: TEXT }),
        { status: 400, headers: { 'content-type': 'application/json' } })
})
const CSRF = 'c5'.repeat(32)
async function visit(name, path, init, expect) {
    const seen = vendor.logs.length
    const answered = vendorAnswers.length
    const res = await vendor.worker.fetch(`${ORIGIN}${path}`, { redirect: 'manual', ...init })
    const body = await res.text()
    if (!res.headers.get('x-request-id')) {
        console.log(`FAIL ${name}: the answer did not come from the local Worker (status ${res.status}); stopping`)
        await vendor.mf.dispose()
        process.exit(1)
    }
    await new Promise((r) => setTimeout(r, 300))
    const lines = vendor.logs.slice(seen)
    pair(name, res, body, lines)
    const records = lines.filter((l) => l.message.startsWith('{') && l.message.includes('"operation":"request"'))
    const others = lines.filter((l) => !records.includes(l) && !l.message.startsWith('AE_POINT ') && !l.message.startsWith('CHECK_ERROR '))
    if (expect.vendor) check(`${name}: Supabase Auth's planted refusal was served inside the check`, vendorAnswers.length === answered + 1, `${vendorAnswers.length - answered}`)
    check(`${name}: answers ${expect.status}, body as before`, res.status === expect.status && body === expect.body, `${res.status} ${body.slice(0, 200)}`)
    check(`${name}: one record, route ${expect.route}, at ${expect.status >= 500 ? 'warn' : 'info'} level`, records.length === 1 &&
        JSON.parse(records[0].message).route === expect.route && records[0].level === (expect.status >= 500 ? 'warn' : 'info'))
    const atError = others.filter((l) => l.level === 'error')
    check(`${name}: ${expect.errorLines} error-level line(s) of the app's own`, atError.length === expect.errorLines,
        atError.map((l) => leaksIn(l.message).length ? '[planted text]' : l.message.split('\n')[0]).join(' | '))
    if (expect.line) {
        const found = others.filter((l) => l.message.includes(expect.line.text))
        check(`${name}: "${expect.line.text}" logged once at ${expect.line.level} level`, found.length === 1 && found[0].level === expect.line.level,
            found.map((l) => l.level).join(', '))
    }
    const leaked = leaksIn(lines.map((l) => l.message).join('\n'))
    check(`${name}: no planted text in any console line or record`, leaked.length === 0, leaked.join(', '))
    for (const l of lines.filter((l) => leaksIn(l.message).length)) console.log(`  leaked at ${l.level}: ${masked(l.message)}`)
    if (!expect.answerRepeats) check(`${name}: no planted text in the answer`, leaksIn(body).length === 0, leaksIn(body).join(', '))
}
const postJson = (data, headers = {}) => ({
    method: 'POST',
    body: JSON.stringify(data),
    headers: { 'content-type': 'application/json', 'x-csrf-token': CSRF, cookie: `__Host-csrf-token=${CSRF}`, 'cf-connecting-ip': '203.0.113.9', ...headers },
})
try {
    await visit('login refused by Supabase Auth', '/api/auth/login',
        postJson({ email: 'someone@example.com', password: 'planted-Password-1' }),
        {
            vendor: true, status: 401, route: 'api_auth', errorLines: 0,
            body: JSON.stringify({ success: false, error: 'Authentication failed', message: 'Authentication failed. Please try again.' }),
        })
    // The sign-up answer is fixed text for Supabase's error code, never its message (docs/visitor-errors.md);
    // validation_failed has no text of its own, so it gets the one fixed sentence.
    await visit('sign-up refused by Supabase Auth', '/api/auth/sign-up',
        postJson({ fullName: 'Planted Person', email: 'someone@example.com', password: 'planted-Password-1' }),
        {
            vendor: true, status: 400, route: 'api_auth', errorLines: 0,
            body: JSON.stringify({ success: false, error: 'Registration failed', message: 'Unable to create account. Please try again.' }),
        })
    // Not the mobile app's user agent: a warning without the agent. The token check that follows is refused
    // here, so Supabase's error (sanitized) is that request's one error-level line.
    await visit('mobile request with a planted user agent', '/api/mobile/video/signed-url',
        { method: 'POST', body: '{"videoId":"0123456789abcdef0123456789abcdef"}',
            headers: { 'content-type': 'application/json', authorization: 'Bearer sk_live_planted', 'user-agent': `planted-agent ${TEXT}` } },
        {
            status: 401, route: 'api_mobile', errorLines: 1, line: { text: 'Non-mobile client accessing mobile endpoint', level: 'warn' },
            body: JSON.stringify({ success: false, error: 'Invalid authentication token' }),
        })
} finally {
    await vendor.mf.dispose()
}

// ---- 5. Authenticated paths: Stream's vendor text and a checkout's request-body tiers ----
// A copy of the build whose Stream API host is stream.invalid, with Supabase and Stream answered here,
// inside this process: a signed-in caller, a published video, an entitled member, and a Stream answer
// whose status carries errorReasonText with the planted text (README.md, "The app's own log lines").
const streamDist = resolve(root, 'dist/check-stream')
rmSync(streamDist, { recursive: true, force: true })
cpSync(dist, streamDist, { recursive: true })
let streamHostReplaced = 0
for (const f of readdirSync(streamDist, { recursive: true }).filter((f) => f.endsWith('.js'))) {
    const path = resolve(streamDist, f)
    const source = readFileSync(path, 'utf8')
    if (!source.includes('https://api.cloudflare.com')) continue
    writeFileSync(path, source.replaceAll('https://api.cloudflare.com', 'https://stream.invalid'))
    streamHostReplaced += 1
}
check('Stream API host replaced by stream.invalid in a copy of the build', streamHostReplaced > 0, `${streamHostReplaced} files`)
const STREAM_ID = 'a'.repeat(32)
const served = { auth: 0, stream: 0 }
const stand = await start({
    SUPABASE_SERVICE_ROLE_KEY: 'standin', CLOUDFLARE_ACCOUNT_ID: 'standin', CLOUDFLARE_API_TOKEN: 'standin', CLOUDFLARE_CUSTOMER_SUBDOMAIN: 'standin',
}, streamDist, (request) => {
    const url = new URL(request.url)
    if (url.host === 'supabase.invalid') {
        if (url.pathname === '/auth/v1/user') {
            served.auth += 1
            return Response.json({ id: '00000000-0000-4000-8000-000000000001', email: 'someone@example.com', aud: 'authenticated', role: 'authenticated' })
        }
        if (url.pathname === '/rest/v1/profiles') {
            return Response.json({ id: '00000000-0000-4000-8000-000000000001', manual_tier: 'tier3', subscription_tier: 'tier3', admin_role: 'super_admin' })
        }
        if (url.pathname === '/rest/v1/subscriptions') return Response.json([])
        if (url.pathname === '/rest/v1/videos') {
            return Response.json({ id: '00000000-0000-4000-8000-000000000002', tier_required: 'none', is_published: true, cloudflare_video_id: STREAM_ID, title: 'Planted title' })
        }
    }
    if (url.host === 'stream.invalid') {
        served.stream += 1
        return Response.json({ success: true, result: { uid: STREAM_ID, readyToStream: false, duration: 5,
            status: { state: 'error', pctComplete: '0', errorReasonCode: 'ERR_PLANTED', errorReasonText: TEXT } } })
    }
    return undefined
})
const TIERS = ['tier1', 'tier2']
async function vendorPath(name, path, init, expect) {
    const seen = stand.logs.length
    const before = { ...served }
    const res = await stand.worker.fetch(`${ORIGIN}${path}`, { redirect: 'manual', ...init })
    const body = await res.text()
    if (!res.headers.get('x-request-id')) {
        console.log(`FAIL ${name}: the answer did not come from the local Worker (status ${res.status}); stopping`)
        await stand.mf.dispose()
        process.exit(1)
    }
    await new Promise((r) => setTimeout(r, 300))
    const lines = stand.logs.slice(seen)
    pair(name, res, body, lines)
    const own = lines.filter((l) => !(l.message.startsWith('{') && l.message.includes('"operation":"request"')) &&
        !l.message.startsWith('AE_POINT ') && !l.message.startsWith('CHECK_ERROR '))
    check(`${name}: the signed-in caller reached the stand-ins`, served.auth > before.auth && (!expect.stream || served.stream > before.stream),
        `auth ${served.auth - before.auth}, stream ${served.stream - before.stream}, status ${res.status}`)
    const leaked = leaksIn(lines.map((l) => l.message).join('\n'))
    check(`${name}: no planted text in any console line or record`, leaked.length === 0, leaked.join(', '))
    for (const l of lines.filter((l) => leaksIn(l.message).length)) console.log(`  leaked at ${l.level}: ${masked(l.message)}`)
    if (expect.noTier) {
        const tiered = own.filter((l) => TIERS.some((t) => l.message.includes(t)))
        check(`${name}: no tier value in any line`, tiered.length === 0, tiered.map((l) => `${l.level}: ${masked(l.message)}`).join(' | '))
    }
    if (expect.state) {
        const stated = own.filter((l) => l.message.includes('Video exists in Cloudflare Stream'))
        check(`${name}: Stream's state is logged as a word from its fixed list`, stated.length === 1 &&
            /Video exists in Cloudflare Stream.* error$/.test(stated[0].message.trim()), stated.map((l) => masked(l.message)).join(' | '))
    }
    return { res, body }
}
try {
    await vendorPath('mobile video with Stream errorReasonText', '/api/mobile/video/signed-url', {
        method: 'POST', body: JSON.stringify({ videoId: STREAM_ID }),
        headers: { 'content-type': 'application/json', authorization: 'Bearer standin', 'x-mobile-client': '1', 'user-agent': 'EvolutionCombatives-Mobile' },
    }, { stream: true, state: true })
    await vendorPath('admin video with Stream errorReasonText', '/api/video/signed-url', {
        method: 'POST', body: JSON.stringify({ videoId: STREAM_ID }),
        headers: { 'content-type': 'application/json', authorization: 'Bearer standin', 'x-csrf-token': CSRF, cookie: `__Host-csrf-token=${CSRF}` },
    }, { stream: true, state: true })
    await vendorPath('mobile checkout with tier1 and upgradeFromTier tier2', '/api/mobile/subscriptions/create-checkout', {
        method: 'POST', body: JSON.stringify({ tier: 'tier1', upgradeFromTier: 'tier2' }),
        headers: { 'content-type': 'application/json', authorization: 'Bearer standin', 'x-mobile-client': '1', 'user-agent': 'EvolutionCombatives-Mobile' },
    }, { noTier: true })
} finally {
    await stand.mf.dispose()
}

// ---- 6. The hourly fill (docs/video-processing.md) ----
// The build's scheduled handler against stand-ins answered here: a small PostgREST over in-memory rows (its filters
// decide what a write reaches), Storage, the Stream API and a stills host. More rows lack a value than one run may
// fill; rows with values, a processing row and an unpublished row must keep theirs; one row's length lookup and
// another's still fail. Then Sync Status: refused without a session, and its answer's fields with one.
// No other HTTP way starts it: only Sync Status, after its content.write check, and the scheduled handler call it.
const fillCallers = readdirSync(resolve(root, 'src'), { recursive: true }).filter((f) => /\.tsx?$/.test(f))
    .filter((f) => /\bsyncVideos\b/.test(readFileSync(resolve(root, 'src', f), 'utf8'))).map((f) => f.split('\\').join('/')).sort()
const pressSource = readFileSync(resolve(root, 'src/server/video-processing/sync-all.ts'), 'utf8').split('export async function POST')[1] ?? ''
check('the fill starts only from the scheduled handler and Sync Status, after its content.write check',
    JSON.stringify(fillCallers) === JSON.stringify(['server.ts', 'server/video-processing/sync-all.ts']) &&
    /^[^]*?validateApiAuthWithSession\('content\.write'\)\s+if \('error' in authResult\) \{\s+return authResult\.error\s+\}[^]*?syncVideos\(/.test(pressSource),
    fillCallers.join(', '))
const rowId = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const sid = (n) => n.toString(16).padStart(32, 'b')
const seedRows = () => Array.from({ length: 36 }, (_, i) => {
    const n = i + 1
    const kept = n <= 4
    return {
        id: rowId(n), cloudflare_video_id: sid(n), title: `Row ${n} ${TEXT}`, created_at: `2026-11-${String(n % 28 + 1).padStart(2, '0')}T00:00:00Z`,
        processing_status: n === 35 ? 'processing' : 'ready', is_published: n !== 35 && n !== 36,
        duration_seconds: kept ? 120 : n % 2 ? null : 0, thumbnail_url: kept ? 'https://kept.invalid/still.jpg' : n % 2 ? '' : null,
    }
})
let rows = seedRows()
// Row 37 (added in hourly run 5): an upload Stream finished, published from the edit page while still processing.
const finishedRow = () => ({ id: rowId(37), cloudflare_video_id: sid(37), title: `Row 37 ${TEXT}`, created_at: '2026-12-11T00:00:00Z',
    processing_status: 'processing', is_published: true, duration_seconds: null, thumbnail_url: null })
const finished = new Set([sid(37)])
// Rows 38, 39 and 40 (hourly runs 7, 8 and 9): processing rows whose Stream lookup answers 404 with code 10003 (Stream
// has no such video), 503 with planted text, or 503 carrying code 10003 (a failure, not a missing video).
const processingRow = (n) => ({ ...finishedRow(), id: rowId(n), cloudflare_video_id: sid(n), title: `Row ${n} ${TEXT}`, created_at: `2026-12-${n - 26}T00:00:00Z` })
const lookupFails = { [sid(38)]: [404, { success: false, errors: [{ code: 10003, message: 'Not Found' }] }],
    [sid(39)]: [503, { success: false, errors: [{ code: 10000, message: TEXT }] }],
    [sid(40)]: [503, { success: false, errors: [{ code: 10003, message: 'Not Found' }] }] }
// A failing still's step: its signed image answers 500 (`still`), or Storage refuses its upload with planted text (`store`).
const failing = { duration: sid(6), still: sid(7), store: '' }
// Rows 1-4 have both values and come first in id order, where a fill that ignored them would reach them at once.
const keepIds = new Set([1, 2, 3, 4, 35].map(rowId))
const fillSeen = { writes: [], uploads: [], stream: [] }
// Slow vendors (end of this section): a stalled call answers after 31 s, past either phase's budget.
// `status`: every processing row's Stream lookup stalls (the hourly status check).
const stall = { bucket: false, upload: '', token: '', lookup: '', status: false }
const stalled = (on) => on && new Promise((r) => setTimeout(r, 31_000))
const test = (row, col, expr) => {
    const [op, ...rest] = expr.split('.')
    const value = rest.join('.')
    const v = row[col]
    if (op === 'not') return !test(row, col, value)
    if (op === 'is' && value === 'null') return v === null
    if (op === 'eq') return v !== null && String(v) === value
    if (op === 'gt') return v !== null && String(v) > value
    if (op === 'match') return v !== null && new RegExp(value).test(String(v))
    throw new Error(`stand-in: unknown filter ${col}=${expr}`)
}
const matching = (params) => rows.filter((row) => [...params].every(([key, expr]) => {
    if (['select', 'order', 'limit'].includes(key)) return true
    if (key === 'or') return expr.slice(1, -1).split(',').some((part) => test(row, part.split('.')[0], part.split('.').slice(1).join('.')))
    return test(row, key, expr)
}))
const project = (list, select) => list.map((row) => (select && select !== '*' ? Object.fromEntries(select.split(',').map((c) => [c, row[c]])) : row))
async function fillVendor(request) {
    const url = new URL(request.url)
    const p = url.searchParams
    if (url.host === 'supabase.invalid') {
        if (url.pathname === '/auth/v1/user') {
            return request.headers.get('authorization') === 'Bearer standin-access'
                ? Response.json({ id: '00000000-0000-4000-8000-000000000001', email: 'someone@example.com', aud: 'authenticated', role: 'authenticated' })
                : Response.json({ code: 401, msg: 'invalid token' }, { status: 401 })
        }
        if (url.pathname === '/rest/v1/profiles') return Response.json({ admin_role: 'super_admin', last_login_at: null })
        if (url.pathname === '/rest/v1/videos') {
            const found = matching(p)
            if (request.method === 'PATCH') {
                const fields = await request.json()
                for (const row of found) Object.assign(row, fields)
                fillSeen.writes.push(...found.map((row) => ({ id: row.id, fields: Object.keys(fields).sort().join(',') })))
                return Response.json(project(found, p.get('select')))
            }
            const [col, dir] = (p.get('order') ?? 'id.asc').split('.')
            const sorted = [...found].sort((a, b) => (String(a[col]) < String(b[col]) ? -1 : 1) * (dir === 'desc' ? -1 : 1))
            const page = sorted.slice(0, p.has('limit') ? Number(p.get('limit')) : undefined)
            const range = page.length ? `0-${page.length - 1}/${found.length}` : `*/${found.length}`
            return new Response(request.method === 'HEAD' ? null : JSON.stringify(project(page, p.get('select'))),
                { headers: { 'content-type': 'application/json', 'content-range': range } })
        }
        if (url.pathname === '/storage/v1/bucket/video-thumbnails') return await stalled(stall.bucket) || Response.json({ id: 'video-thumbnails', name: 'video-thumbnails', public: true })
        if (url.pathname.startsWith('/storage/v1/object/video-thumbnails/') && request.method === 'POST') {
            if (stall.bucket) return Response.json({ statusCode: '404', error: 'Bucket not found', message: 'Bucket not found' }, { status: 400 })
            if (failing.store && url.pathname.endsWith(failing.store)) return Response.json({ statusCode: '403', error: TEXT, message: TEXT }, { status: 403 })
            await stalled(stall.upload && url.pathname.endsWith(stall.upload))
            fillSeen.uploads.push(url.pathname.split('/').pop())
            return Response.json({ Key: `video-thumbnails/${url.pathname.split('/').pop()}`, Id: 'standin' })
        }
    }
    if (url.host === 'stream.invalid') {
        const [, streamId, sub] = url.pathname.match(/^\/client\/v4\/accounts\/standin\/stream\/([a-f0-9]{32})(?:\/(token))?$/) ?? []
        if (!streamId) return undefined
        fillSeen.stream.push({ streamId, call: sub ?? request.method })
        if (sub === 'token') return await stalled(streamId === stall.token) || Response.json({ success: true, result: { token: `tok-${streamId}` } })
        if (request.method === 'POST') return Response.json({ success: true, result: { uid: streamId, requireSignedURLs: true } })
        const processing = rows.find((row) => row.cloudflare_video_id === streamId)?.processing_status === 'processing'
        if (request.method === 'GET') await stalled(streamId === stall.lookup || (stall.status && processing))
        if (request.method === 'GET' && lookupFails[streamId]) return Response.json(lookupFails[streamId][1], { status: lookupFails[streamId][0] })
        if (streamId === failing.duration) return Response.json({ success: false, errors: [{ code: 10000, message: TEXT }] }, { status: 500 })
        const state = processing && !finished.has(streamId) ? 'inprogress' : 'ready'
        return Response.json({ success: true, result: { uid: streamId, duration: 93.4, status: { state, pctComplete: '100' } } })
    }
    if (url.host === 'stills.invalid') {
        if (url.pathname === `/tok-${failing.still}/thumbnails/thumbnail.jpg`) return new Response(TEXT, { status: 500 })
        return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { 'content-type': 'image/jpeg' } })
    }
    return undefined
}
const fill = await start({
    SUPABASE_SERVICE_ROLE_KEY: 'standin', CLOUDFLARE_ACCOUNT_ID: 'standin', CLOUDFLARE_API_TOKEN: 'standin',
    // No Stream signing key, as in production: tokens come from Stream's /token endpoint (docs/GO-LIVE.md section 4).
    CLOUDFLARE_CUSTOMER_SUBDOMAIN: 'stills.invalid',
}, streamDist, fillVendor)
const before = new Map(seedRows().map((row) => [row.id, row]))
const rowIds = new Set([...seedRows(), finishedRow(), processingRow(38), processingRow(39), processingRow(40)].map((row) => row.id))
const streamIds = new Set([...seedRows(), finishedRow(), processingRow(38), processingRow(39), processingRow(40)].map((row) => row.cloudflare_video_id))
// A row id may appear only in the fill's fixed warn lines (docs/video-processing.md, How to see it ran).
const rowIdLine = new RegExp('^(Still not made for video [0-9a-f-]{36} (Stream still could not be fetched|Stream still has the wrong size|' +
    'Still could not be stored|Thumbnail bucket could not be created|thumbnail_url could not be saved|Still could not be made)|' +
    'Status not checked for video [0-9a-f-]{36}|Status set to error for video [0-9a-f-]{36} Stream has no such video)$')
const fillLines = []
async function scheduledRun(name, expect) {
    const seen = fill.logs.length
    const was = { writes: fillSeen.writes.length, stream: fillSeen.stream.length }
    await fill.worker.scheduled({ cron: '17 * * * *', scheduledTime: new Date() })
    await new Promise((r) => setTimeout(r, 300))
    const lines = fill.logs.slice(seen)
    fillLines.push(...lines)
    const records = lines.filter(isRecord).map((l) => ({ level: l.level, ...JSON.parse(l.message) }))
    const points = lines.filter((l) => l.message.startsWith('AE_POINT ')).map((l) => JSON.parse(l.message.slice(9)))
    check(`${name}: one record, scheduled_fill OTHER ${expect.status}`, records.length === 1 && records[0].route === 'scheduled_fill' &&
        records[0].method === 'OTHER' && records[0].status === expect.status && (expect.status === 200 ? !records[0].errorTag : records[0].errorTag === 'ServerError') &&
        Object.entries(records[0]).every(([k, v]) => k === 'level' || ALLOWED[k]?.(v)), JSON.stringify(records))
    check(`${name}: one data point, index scheduled_fill`, points.length === 1 && points[0].indexes[0] === 'scheduled_fill' &&
        points[0].doubles[0] === expect.status, JSON.stringify(points))
    const errorLevel = lines.filter((l) => l.level === 'error')
    const reported = lines.filter((l) => l.message.startsWith('CHECK_ERROR ')).map((l) => JSON.parse(l.message.slice(12))).filter((e) => e.level === 'error')
    check(`${name}: ${expect.status === 200 ? 'no error-level line' : 'one error-level line, the sanitized Error led by scheduled_fill ServerError'}`,
        expect.status === 200 ? errorLevel.length === 0 : errorLevel.length === 1 && reported.length === 1 &&
            reported[0].message === 'scheduled_fill ServerError: Error', errorLevel.map((l) => masked(l.message).slice(0, 120)).join(' | '))
    const named = lines.filter((l) => [...streamIds].some((id) => l.message.includes(id)) || leaksIn(l.message).length ||
        ([...rowIds].some((id) => l.message.includes(id)) && !(l.level === 'warn' && rowIdLine.test(l.message))))
    check(`${name}: no line carries a Stream id, a title or a vendor's text, and a row id only in a fixed warn line`, named.length === 0,
        named.map((l) => `${l.level} ${masked(l.message).slice(0, 120)}`).join(' | '))
    // Each failed still says why, once, at warn: its row id and the fixed text of the step that failed.
    const stillLines = lines.filter((l) => l.message.includes('Still not made')).map((l) => `${l.level} ${masked(l.message)}`)
    const wantStill = expect.stillLine ? [`warn Still not made for video ${expect.stillLine[0]} ${expect.stillLine[1]}`] : []
    check(`${name}: ${wantStill.length ? `one warn line for the failed still, "${expect.stillLine[1]}"` : 'no failed-still line'}`,
        JSON.stringify(stillLines) === JSON.stringify(wantStill), stillLines.join(' | '))
    // A phase cut short by its budget says so once.
    const cutLines = lines.filter((l) => l.message.includes('cut short')).map((l) => l.message)
    const wantCut = expect.cut ? [`Video ${expect.cut} cut short by their budget`] : []
    check(`${name}: ${wantCut.length ? `says once that its ${expect.cut} phase was cut short` : 'no phase says it was cut short'}`,
        JSON.stringify(cutLines) === JSON.stringify(wantCut), cutLines.join(' | '))
    const writes = fillSeen.writes.slice(was.writes)
    const calls = fillSeen.stream.slice(was.stream)
    check(`${name}: no row that has its values, and not the processing row, written`, !writes.some((w) => keepIds.has(w.id)),
        writes.filter((w) => keepIds.has(w.id)).map((w) => `${w.id.slice(-2)} ${w.fields}`).join(', '))
    // Status lookups and length lookups share 20 a run, so the run stays at 70 Stream API calls.
    check(`${name}: at most 25 stills and 20 lengths written, 70 Stream API calls`, writes.filter((w) => w.fields === 'thumbnail_url').length <= 25 &&
        writes.filter((w) => w.fields.includes('duration_seconds')).length <= 20 && calls.length <= 70,
    `${writes.filter((w) => w.fields === 'thumbnail_url').length} stills, ${writes.filter((w) => w.fields.includes('duration_seconds')).length} lengths, ${calls.length} calls`)
    const aboutProcessing = calls.filter((c) => c.streamId === sid(35))
    check(`${name}: two Stream API calls per still; the processing row gets at most its one status lookup`, (expect.slow || calls.filter((c) => c.call !== 'GET').length ===
        2 * writes.filter((w) => w.fields === 'thumbnail_url').length + (expect.stillLine ? 2 : 0)) && aboutProcessing.length <= 1 &&
        aboutProcessing.every((c) => c.call === 'GET'),
    `${calls.filter((c) => c.call !== 'GET').length} still calls, ${aboutProcessing.map((c) => c.call).join(',')} about the processing row`)
    return { writes, calls, lines }
}
const filled = (key) => rows.filter((row) => key === 'duration_seconds' ? row.duration_seconds === 93 : row.thumbnail_url?.startsWith('https://supabase.invalid/'))
const untouched = () => rows.filter((row) => keepIds.has(row.id)).every((row) => JSON.stringify(row) === JSON.stringify(before.get(row.id)))
try {
    // Sync Status first, on the seeded rows, so a paired base run (CHECK_PRESS_OUT) sees the same state.
    const press = (headers) => fill.worker.fetch(`${ORIGIN}/api/video-processing/sync-all`, { method: 'POST', body: '{}', headers: {
        'content-type': 'application/json', 'x-csrf-token': CSRF, cookie: `__Host-csrf-token=${CSRF}`, ...headers } })
    const refused = await press({})
    check('Sync Status without a session: refused, nothing written, no Stream call', refused.status === 401 && fillSeen.writes.length === 0 &&
        fillSeen.stream.length === 0, `${refused.status} ${await refused.text()}`)
    const session = { access_token: 'standin-access', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
        refresh_token: 'standin-refresh', user: { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated' } }
    const answer = await press({ cookie: `__Host-csrf-token=${CSRF}; sb-supabase-auth-token=base64-${Buffer.from(JSON.stringify(session)).toString('base64url')}` })
    const body = await answer.json()
    check('Sync Status signed in: 200 with the same fields as before', answer.status === 200 && body.success === true &&
        JSON.stringify(Object.keys(body.results)) === JSON.stringify(['checked', 'updated', 'errors', 'durationsFilled', 'durationsUnknown',
            'durationsRemaining', 'durationCursor', 'durationsPaused', 'thumbnailsFilled', 'thumbnailsFailed', 'thumbnailsRemaining', 'details']),
    `${answer.status} ${JSON.stringify({ ...body.results, details: body.results?.details?.length })}`)
    if (process.env.CHECK_PRESS_OUT) {
        body.results.details.sort((a, b) => JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)
        writeFileSync(process.env.CHECK_PRESS_OUT, `${JSON.stringify({ status: answer.status, body, writes: fillSeen.writes.length, stream: fillSeen.stream.length }, null, 2)}\n`)
    }

    // The hourly run, on fresh rows: 31 rows lack a length, 30 published rows lack a still (25 a run). The processing
    // row's status lookup (Stream: still in progress) takes one of the 20 lookups, so 19 rows a run get a length lookup.
    rows = seedRows()
    fillSeen.writes.length = 0
    fillSeen.stream.length = 0
    // Row 7's still fails at its image in run 1 and at Storage in run 2, each answer carrying planted text.
    let { writes } = await scheduledRun('hourly run 1', { status: 500, stillLine: [rowId(7), 'Stream still could not be fetched'] })
    check('hourly run 1: 18 lengths and 24 stills filled; the failing rows did not stop the others', filled('duration_seconds').length === 18 &&
        filled('thumbnail_url').length === 24 && writes.length === 42, `${filled('duration_seconds').length} lengths, ${filled('thumbnail_url').length} stills`)
    Object.assign(failing, { still: 'none', store: `${rowId(7)}.jpg` })
    ;({ writes } = await scheduledRun('hourly run 2', { status: 500, stillLine: [rowId(7), 'Still could not be stored'] }))
    check('hourly run 2: the rest, but the two failing rows', filled('duration_seconds').length === 30 && filled('thumbnail_url').length === 29,
        `${filled('duration_seconds').length} lengths, ${filled('thumbnail_url').length} stills`)
    Object.assign(failing, { duration: 'none', still: 'none', store: '' })
    await scheduledRun('hourly run 3 (failures mended)', { status: 200 })
    check('hourly run 3: every missing value filled; the unpublished row got its length and no still', filled('duration_seconds').length === 31 &&
        filled('thumbnail_url').length === 30 && rows.find((row) => row.id === rowId(36)).thumbnail_url === null)
    check('rows with a length or a still, and the processing row, never written', untouched() &&
        !fillSeen.writes.some((w) => keepIds.has(w.id)), fillSeen.writes.filter((w) => keepIds.has(w.id)).map((w) => w.id.slice(-2)).join(', '))
    ;({ writes } = await scheduledRun('hourly run 4 (nothing left)', { status: 200 }))
    check('hourly run 4: writes nothing', writes.length === 0, `${writes.length} writes`)
    // A finished upload published while processing (docs/video-processing.md, How a finished upload becomes ready):
    // one run marks it ready, then makes its still and its length; the processing row Stream has not finished stays.
    rows.push(finishedRow())
    ;({ writes } = await scheduledRun('hourly run 5 (a finished upload published while processing)', { status: 200 }))
    const done = rows.find((row) => row.id === rowId(37))
    check('hourly run 5: the finished upload is ready with its still and its length; nothing else written', done.processing_status === 'ready' &&
        done.thumbnail_url?.startsWith('https://supabase.invalid/') && done.duration_seconds === 93 &&
        JSON.stringify(writes.map((w) => w.fields)) === JSON.stringify(['processing_status,updated_at', 'thumbnail_url', 'duration_seconds,updated_at']) &&
        writes.every((w) => w.id === rowId(37)) && rows.find((row) => row.id === rowId(35)).processing_status === 'processing',
    `${done.processing_status}, still ${Boolean(done.thumbnail_url)}, length ${done.duration_seconds}, writes ${writes.map((w) => `${w.id.slice(-2)} ${w.fields}`).join('; ')}`)
    // At most 10 status lookups a run, however many rows are processing.
    for (const row of rows) if (row.processing_status === 'ready' && row.id <= rowId(16)) row.processing_status = 'processing'
    let calls
    ;({ writes, calls } = await scheduledRun('hourly run 6 (17 rows processing)', { status: 200 }))
    check('hourly run 6: 10 status lookups of the 17 processing rows, nothing written', calls.length === 10 && calls.every((c) => c.call === 'GET') &&
        writes.length === 0 && rows.filter((row) => row.processing_status === 'processing').length === 17, `${calls.length} calls, ${writes.length} writes`)
    // A video Stream does not have turns error, as an update (record 200); a 503 stays a failure (record 500).
    for (const row of rows) if (row.id <= rowId(16)) row.processing_status = 'ready'
    const statusLines = (lines) => lines.filter((l) => l.message.startsWith('Status ')).map((l) => `${l.level} ${l.message}`)
    rows.push(processingRow(38))
    let lines
    ;({ writes, lines } = await scheduledRun('hourly run 7 (Stream has no such video)', { status: 200 }))
    check('hourly run 7: the row Stream does not have is error, one warn line says so, nothing else written',
        rows.find((row) => row.id === rowId(38)).processing_status === 'error' && writes.length === 1 && writes[0].id === rowId(38) &&
        JSON.stringify(statusLines(lines)) === JSON.stringify([`warn Status set to error for video ${rowId(38)} Stream has no such video`]),
    `${rows.find((row) => row.id === rowId(38)).processing_status}, ${writes.length} writes, ${statusLines(lines).join(' | ')}`)
    rows.push(processingRow(39))
    ;({ writes, lines } = await scheduledRun('hourly run 8 (Stream answers 503)', { status: 500 }))
    check('hourly run 8: a 503 lookup stays a failure: the row stays processing, its warn line, nothing written',
        rows.find((row) => row.id === rowId(39)).processing_status === 'processing' && writes.length === 0 &&
        JSON.stringify(statusLines(lines)) === JSON.stringify([`warn Status not checked for video ${rowId(39)}`]),
    `${rows.find((row) => row.id === rowId(39)).processing_status}, ${writes.length} writes, ${statusLines(lines).join(' | ')}`)
    // A 503 carrying code 10003 is a failure too (the review of #74). Row 39 leaves processing first, as an admin's
    // delete would, so that row 40's line is the run's only status line.
    rows.find((row) => row.id === rowId(39)).processing_status = 'error'
    rows.push(processingRow(40))
    ;({ writes, lines } = await scheduledRun('hourly run 9 (Stream answers 503 with code 10003)', { status: 500 }))
    check('hourly run 9: a 503 carrying code 10003 stays a failure: the row stays processing, its warn line, nothing written',
        rows.find((row) => row.id === rowId(40)).processing_status === 'processing' && writes.length === 0 &&
        JSON.stringify(statusLines(lines)) === JSON.stringify([`warn Status not checked for video ${rowId(40)}`]),
    `${rows.find((row) => row.id === rowId(40)).processing_status}, ${writes.length} writes, ${statusLines(lines).join(' | ')}`)
    check('every still upload was one row\'s <id>.jpg', fillSeen.uploads.every((f) => /^0{8}-0{4}-4000-8000-\d{12}\.jpg$/.test(f)), fillSeen.uploads.length)
    // Slow vendors: each run ends within its budgets (5 s statuses, 10 s stills, then 20 s lengths less the status time),
    // the other phases complete, the record says 500. Stalled status lookups: two processing rows, each stalled.
    for (const [name, set, stills, lengths, cut] of [['a missing bucket whose check stalls', { bucket: true }, 0, 19, 'stills'],
        ['a stalled upload and a stalled Stream signing call', { upload: `${rowId(5)}.jpg`, token: sid(6) }, 23, 19, 'stills'],
        ['a stalled length lookup', { lookup: sid(5) }, 25, 18, undefined],
        ['two stalled status lookups', { status: true }, 25, 19, 'statuses']]) {
        rows = set.status ? [...seedRows(), finishedRow()] : seedRows()
        Object.assign(stall, { bucket: false, upload: '', token: '', lookup: '', status: false }, set)
        const started = performance.now()
        await scheduledRun(`slow vendor, ${name}`, { status: 500, slow: true, cut })
        const ms = Math.round(performance.now() - started)
        const got = [filled('thumbnail_url').length, filled('duration_seconds').length]
        check(`slow vendor, ${name}: ended within 12 s, ${stills} stills and ${lengths} lengths filled`, ms < 12_000 &&
            got[0] === stills && got[1] === lengths, `${ms} ms, ${got[0]} stills, ${got[1]} lengths`)
    }
} finally {
    await fill.mf.dispose()
}

// No console line of any run, from the app or its libraries, may carry a planted value.
const everyLine = [...app.logs, ...broken.logs, ...faultLogs, ...vendor.logs, ...stand.logs, ...fill.logs].map((l) => l.message).join('\n')
const leakedAnywhere = [...PLANTED, TOKEN, 'token='].filter((s) => everyLine.includes(s))
check('no console line carries a planted value', leakedAnywhere.length === 0, leakedAnywhere.join(', '))
// Every outbound request was answered inside this process, and each named a reserved .invalid host.
check('every outbound request named a .invalid host', outbound.length > 0 && outbound.every((h) => h.endsWith('.invalid')),
    [...new Set(outbound)].join(', '))

if (process.env.CHECK_PAIR_OUT) {
    writeFileSync(process.env.CHECK_PAIR_OUT, `${JSON.stringify(pairs, null, 2)}\n`)
    console.log(`WROTE ${pairs.length} requests to ${process.env.CHECK_PAIR_OUT}`)
}
if (process.env.CHECK_PAIR_BASE) {
    const base = JSON.parse(readFileSync(process.env.CHECK_PAIR_BASE, 'utf8'))
    check('paired runs made the same requests', JSON.stringify(pairs.map((p) => p.name)) === JSON.stringify(base.map((p) => p.name)),
        `${pairs.length} here, ${base.length} in the base`)
    let moved = 0
    const differ = []
    for (const [i, head] of pairs.entries()) {
        const was = base[i]
        if (!was) break
        const records = head.records.map((record, j) => {
            const before = was.records[j]
            // The one allowed difference: a failing record's console copy, ERROR there, WARN here.
            if (before && record.status >= 500) {
                if (before.severity !== 'ERROR' || record.severity !== 'WARN') differ.push(`${head.name}: console copy ${before.severity} -> ${record.severity}`)
                else moved += 1
                return { ...record, severity: before.severity }
            }
            return record
        })
        // Key order included: the console line keeps its field order.
        if (JSON.stringify({ ...head, records }) !== JSON.stringify(was)) differ.push(head.name)
    }
    check(`paired with the base: only failing records' console copies moved, ERROR to WARN (${moved}); every other record field, answer, header, data point and line head equal`,
        differ.length === 0 && moved > 0, differ.slice(0, 10).join(' | '))
}

console.log(failures.length === 0 ? 'check-records: all passed' : `check-records: ${failures.length} failed`)
process.exit(failures.length === 0 ? 0 : 1)
