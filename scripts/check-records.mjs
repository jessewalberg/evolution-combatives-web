/* global URL, Response, setTimeout */
// Workers Issues and request records check (README.md, "Errors and request records").
// 1. Config: every stage in wrangler.jsonc turns on Issues, keeps invocation logs and traces off, names
//    itself in APP_ENV and binds REQUEST_RECORDS to its own dataset; Wrangler is 4.134.0+.
// 2. Runtime: the built Worker runs in Miniflare with every outbound fetch refused here and
//    REQUEST_RECORDS swapped for a printing sink. Each request must write exactly one record and
//    one data point, allowlisted keys and values only, while it carries an email, a query, a
//    cookie, a token and an address. A 5xx answer logs its record once with console.warn.
// 3. Planted faults in a copy of the build: a logged error keeps classes and code locations, never text.
// 4. The app's own log lines: Supabase Auth's refusals (answered inside the check), a throw in the Stripe
//    price check and a planted user agent leave no planted text in any console line or record.
// Build a non-production stage first:
//   CLOUDFLARE_ENV=preview VITE_SUPABASE_URL=https://supabase.invalid bunx vite build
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
export default { fetch: (request, e, ctx) => withEnv(checked, () => app.fetch(request, e, ctx)) }
`
const modulesOf = (from) => [
    { type: 'ESModule', path: resolve(from, 'check-records-entry.js'), contents: CHECK_ENTRY },
    { type: 'ESModule', path: resolve(from, 'check-records-console.js'), contents: CHECK_CONSOLE },
    ...readdirSync(from, { recursive: true }).filter((f) => f.endsWith('.js')).sort()
        .map((f) => ({ type: 'ESModule', path: resolve(from, f) })),
]

// `answer` may stand in for a vendor: it answers an intercepted request inside this process (nothing is sent).
async function start(overrides = {}, from = dist, answer = () => undefined) {
    const { workerOptions } = wrangler.unstable_getMiniflareWorkerOptions(resolve(from, 'wrangler.json'))
    delete workerOptions.analyticsEngineDatasets
    delete workerOptions.modulesRules
    const logs = []
    // Wrangler still returns Miniflare v4 options; this Miniflare converts them.
    const mf = new Miniflare(convertV4MiniflareOptions({
        workers: [{
            ...workerOptions,
            name: 'app',
            modules: modulesOf(from),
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
    // A failure's record is a warn-level line; its error-level line is the sanitized Error.
    const level = found[0]?.level
    check(`${name}: record at ${error ? 'warn' : 'info'} level`, level === (error ? 'warn' : 'info') && (!error || (record.severity === 'ERROR' && record.errorTag)), level)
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
    if (__q.has('faultForeignFrames')) {
        const own = new Error().stack.split('\\n').map((l) => l.trim()).find((l) => l.startsWith('at '))
        const url = own.slice(own.indexOf('file://'), own.lastIndexOf('.js') + 3)
        const dir = url.slice(0, url.lastIndexOf('/') + 1)
        const e = new TypeError(${JSON.stringify(TEXT)})
        e.stack = ['TypeError: ' + ${JSON.stringify(TEXT)},
            '    at eval (https://example.invalid/reset?token=${TOKEN}:1:7)',
            '    at eval (eval at run (' + url + ':1:2), <anonymous>:1:7)',
            '    at visit (https://example.invalid/reset?token=${TOKEN}:1:7)',
            '    at up (' + dir + '../../../etc/token.js:1:2)',
            '    at elsewhere (file:///somewhere/else/someone.js:1:2)',
            '    at internal (node:internal/someone.js:1:2)',
            '    at mail (' + dir + 'someone@example.js:1:2)',
            '    at query (' + url + '?token=${TOKEN}:1:2)',
            '    at anon (<anonymous>)',
            '    at kept (' + url + ':4242:17)'].join('\\n')
        throw e
    }
    if (__q.has('faultDomException')) throw new DOMException(${JSON.stringify(TEXT)}, 'AbortError')
    if (__q.has('faultDeep')) { let e = new URIError(${JSON.stringify(TEXT)}); for (let i = 0; i < 6; i++) e = new Error(${JSON.stringify(TEXT)}, { cause: e }); throw e }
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
    writeFileSync(indexFile, entryFault)
}

const faulty = placed ? await start({}, faultDist) : null
const leaksIn = (text) => [TOKEN, 'someone@', 'token=', 'planted', 'Bad name'].filter((s) => text.includes(s))
// A leaking line as printed on failure: planted values masked, lines joined, at most 400 characters.
const masked = (text) => text.split('\n').map((l) => l.trim()).join(' ').replaceAll(TOKEN, '<token>')
    .replaceAll('someone@example.com', '<email>').replace(/https:\/\/evolutioncombatives\.invalid\/a\?token=<token>/g, '<url?token>')
    .slice(0, 400)
// workerd prints a logged Error as its stack: each class alone on a line, then its frames.
const chainOf = (logged) => logged.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('at ')).join(' <- ')
async function fault(name, query, expect) {
    const seen = faulty.logs.length
    const res = await faulty.worker.fetch(`${ORIGIN}/api/health?${query}`, { headers: { 'cf-connecting-ip': '203.0.113.9' } })
    const body = await res.text()
    await new Promise((r) => setTimeout(r, 300))
    const lines = faulty.logs.slice(seen)
    const atError = lines.filter((l) => l.level === 'error')
    const records = lines.filter((l) => l.message.startsWith('{') && l.message.includes('"operation":"request"'))
    const record = records[0] ? JSON.parse(records[0].message) : {}
    const fieldsOk = Object.keys(record).every((k) => k in ALLOWED && ALLOWED[k](record[k]))
    check(`${name}: answers 500; its record is at warn level, fields as before`, res.status === 500 && records.length === 1 &&
        records[0].level === 'warn' && fieldsOk && record.severity === 'ERROR' && record.route === 'health' && record.errorTag === expect.tag,
    `${res.status}, ${records.length} records, ${records[0]?.level}, ${record.errorTag}`)
    const logged = atError.length === 1 ? atError[0].message : ''
    check(`${name}: exactly one error-level line, the sanitized Error ${expect.chain}`, atError.length === 1 && chainOf(logged) === expect.chain,
        `${atError.length}: ${atError.map((l) => masked(chainOf(l.message))).join(' | ')}`)
    const frames = logged.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('at '))
    const foreign = frames.filter((f) => !/^at file:\/\/\/[A-Za-z0-9_./-]+\.m?js:\d+:\d+$/.test(f) || !f.startsWith(`at file://${faultDist}/`) || f.includes('..'))
    check(`${name}: every frame is a build-owned location`, foreign.length === 0, foreign.join(' | '))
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
const expectEval = 'HTTPError <- EvalError'
if (faulty) {
    try {
        const a = await fault('fault A', 'faultA', { chain: 'HTTPError <- TypeError', tag: 'ServerError', name: 'TypeError', message: 'HTTPError <- TypeError' })
        const b = await fault('fault B', 'faultB', { chain: 'HTTPError <- RangeError', tag: 'ServerError', name: 'RangeError', message: 'HTTPError <- RangeError' })
        const whereA = locationOf(a, 'TypeError')
        const whereB = locationOf(b, 'RangeError')
        check('faults A and B keep different classes and code locations', whereA !== '' && whereB !== '' && whereA !== whereB, `${whereA} / ${whereB}`)
        await fault('cause chain', 'faultCause', { chain: 'HTTPError <- Error <- SyntaxError', tag: 'ServerError', name: 'SyntaxError', message: 'HTTPError <- Error <- SyntaxError' })
        await fault('name with a space and an email', 'faultName', { chain: 'HTTPError <- Error', tag: 'ServerError', name: 'Error', message: 'HTTPError <- Error' })
        await fault('cause loop', 'faultLoop', { chain: 'HTTPError <- TypeError <- RangeError', tag: 'ServerError', name: 'RangeError', message: 'HTTPError <- TypeError <- RangeError' })
        // TanStack reads the name first and fails; the getter's own Error then reaches serve().
        await fault('throwing name getter in a route', 'faultGetter', { chain: 'Error', tag: 'UnhandledError', name: 'Error', message: 'health UnhandledError: Error' })
        await fault('throwing name getter at the entry', 'faultEntryGetter', { chain: '[Error]', tag: 'UnhandledError' })
        await fault('class name computed from an email', 'faultComputedName', { chain: 'HTTPError <- Error', tag: 'ServerError', name: 'Error', message: 'HTTPError <- Error' })
        await fault('eval with a sourceURL holding a token', 'faultEval', { chain: expectEval, tag: 'ServerError' })
        const foreign = await fault('frames from eval, other URLs, .., @, query, other scheme', 'faultForeignFrames',
            { chain: 'HTTPError <- TypeError', tag: 'ServerError', name: 'TypeError', message: 'HTTPError <- TypeError' })
        const typeFrames = foreign.split('\n').slice(foreign.split('\n').findIndex((l) => l.trim() === 'TypeError') + 1).map((l) => l.trim())
        check('foreign frames: only the build-owned frame is kept', typeFrames.length === 1 && /:4242:17$/.test(typeFrames[0]), typeFrames.join(' | '))
        await fault('DOMException AbortError', 'faultDomException', { chain: 'HTTPError <- AbortError', tag: 'ServerError', name: 'AbortError', message: 'HTTPError <- AbortError' })
        await fault('cause chain longer than 5', 'faultDeep', { chain: 'HTTPError <- Error <- Error <- Error <- Error', tag: 'ServerError', name: 'Error', message: 'HTTPError <- Error <- Error <- Error <- Error' })
        await fault('cause that is not an Error', 'faultStringCause', { chain: 'HTTPError <- Error <- [string]', tag: 'ServerError', name: 'Error', message: 'HTTPError <- Error <- [string]' })
        const entry = await fault('throw in the Worker entry', 'faultEntry', { chain: 'TypeError <- RangeError', tag: 'UnhandledError', name: 'RangeError', message: 'health UnhandledError: TypeError <- RangeError' })
        check('throw in the Worker entry: code location kept', locationOf(entry, 'TypeError').includes(`/${indexFile.split('/').pop()}:`), locationOf(entry, 'TypeError'))
        // src/start.ts logged this error's message as a string; now the Error itself, after fixed text.
        await fault('throw in the Stripe price check', 'faultStripe',
            { chain: 'Stripe price configuration is invalid: Error', tag: 'ServerError', name: 'Error', message: 'Error' })
    } finally {
        await faulty.mf.dispose()
    }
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
    // The sign-up answer repeats Supabase's message to the visitor who typed it, as before this change.
    await visit('sign-up refused by Supabase Auth', '/api/auth/sign-up',
        postJson({ fullName: 'Planted Person', email: 'someone@example.com', password: 'planted-Password-1' }),
        {
            vendor: true, status: 400, route: 'api_auth', errorLines: 0, answerRepeats: true,
            body: JSON.stringify({ success: false, error: 'Registration failed', message: TEXT }),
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

// No console line of any run, from the app or its libraries, may carry a planted value.
const everyLine = [...app.logs, ...broken.logs, ...(faulty?.logs ?? []), ...vendor.logs].map((l) => l.message).join('\n')
const leakedAnywhere = [...PLANTED, TOKEN, 'token='].filter((s) => everyLine.includes(s))
check('no console line carries a planted value', leakedAnywhere.length === 0, leakedAnywhere.join(', '))
// Every outbound request was answered inside this process, and each named a reserved .invalid host.
check('every outbound request named a .invalid host', outbound.length > 0 && outbound.every((h) => h.endsWith('.invalid')),
    [...new Set(outbound)].join(', '))

console.log(failures.length === 0 ? 'check-records: all passed' : `check-records: ${failures.length} failed`)
process.exit(failures.length === 0 ? 0 : 1)
