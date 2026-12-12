/* global URL, URLSearchParams, Response, Buffer, document, window, ErrorEvent, navigator, localStorage, sessionStorage, Navigator, setTimeout */
// PostHog on the public pages only, fixed events, allowlisted properties, production only (docs/analytics.md; no unit
// tests: Jesse, 2026-10-09). A throwaway copy of the working tree (ANALYTICS_CHECK_ROOT=<dir> copies another
// checkout, to measure a base) is built with Supabase at supabase.invalid, a stand-in PostHog token and the app's
// address at 127.0.0.1, and its Worker runs in local workerd. Every outbound request of the Worker is answered here at
// a .invalid host or refused. Chromium reaches only the Worker; its /ingest requests are answered inside the browser
// by the stand-in PostHog below (never the Worker's proxy, never PostHog), and a request to *.posthog.com fails the
// run. Every request body is decoded and searched for planted markers: an email, a street address, a URL with a
// token, a referrer and an error message, in the page's query and hash, typed into the sign-up form and thrown from
// the page.
//
// It also posts forged bodies straight to the Worker's /ingest (JSON, gzip and base64): free text in the SDK's id and
// library fields, URLs, a referrer, extra properties, an unknown event and a wrong token. What the proxy forwards
// (to posthog.invalid, answered here) must be rebuilt from the allowlist: fixed library fields, UUIDv7 ids only, no
// URL-shaped value, no marker.
//
// Run: TMPDIR=/var/tmp/... bun scripts/check-analytics.mjs (never /tmp on the HP). ANALYTICS_CHECK_MODES=on,opt-in
// picks the consent settings to run (both by default). The Worker takes a free port outside 47000-47999 and logs it. ANALYTICS_CHECK_REMOVE=ids|url|gate|geoip
// plants a regression in the copy (ids: a loose character check for the SDK's ids, as PTAK #76 had; url: the incoming
// $current_url kept and the URL guard removed; gate: the transport gate lets everything through; geoip: no
// $geoip_disable on the rebuilt event); the run must then
// fail. The withdrawal cases (#60's review) send event posts on through the Worker's real /ingest proxy, so what it
// forwards after the visitor turns analytics off is counted too.
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'

const root = resolve(import.meta.dirname, '..')
const source = resolve(process.env.ANALYTICS_CHECK_ROOT || root)
const require = createRequire(resolve(root, 'package.json'))
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const wrangler = require('wrangler')
const { chromium } = require('@playwright/test')

const failures = []
const fail = (message) => {
    failures.push(message)
    console.log(`FAIL ${message}`)
}
const pass = (message) => console.log(`PASS ${message}`)
const check = (ok, message, detail = '') => (ok ? pass(message) : fail(detail ? `${message}: ${detail}` : message))

const hex = () => randomBytes(12).toString('hex')
const marks = { query: hex(), hash: hex(), referrer: hex(), url: hex(), error: hex(), rejection: hex(), name: hex(), parcel: hex() }
const EMAIL = `planted.visitor.${hex()}@example.invalid`
const ADDRESS = `1234 Planted ${hex()} Street`
const TOKEN_URL = `https://example.invalid/r?token=${marks.url}`
const NAME = `John Planted${marks.name} Smith`
const PARCEL = `parcel 12-345-678-${marks.parcel}`
const REFERRER = `https://referrer.invalid/from?token=${marks.referrer}`
const needles = [
    ['email', EMAIL], ['address', ADDRESS], ['token URL', marks.url], ['referrer', marks.referrer], ['query', marks.query],
    ['hash', marks.hash], ['error message', marks.error], ['rejection message', marks.rejection], ['example.invalid', 'example.invalid'],
    ['referrer.invalid', 'referrer.invalid'], ['name', marks.name], ['parcel', marks.parcel],
]
// No URL, host or referrer: any URL-shaped value in a payload.
const URL_SHAPED = /:\/\/|\bwww\.|\.invalid\b|127\.0\.0\.1/i
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const uuidv7 = () => {
    const h = randomBytes(16).toString('hex')
    return `${Date.now().toString(16).padStart(12, '0').slice(0, 8)}-${Date.now().toString(16).padStart(12, '0').slice(8)}-7${h.slice(0, 3)}-8${h.slice(3, 6)}-${h.slice(6, 18)}`
}
const SDK_VERSION = JSON.parse(readFileSync(join(root, 'node_modules/posthog-js/package.json'), 'utf8')).version
const found = (text) => needles.filter(([, needle]) => text.includes(needle)).map(([key]) => key)
const STANDIN_TOKEN = `phc_standin${hex()}`

const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? files(path) : [path]
})
const readJsonc = (path) => JSON.parse(readFileSync(path, 'utf8').replace(/^\s*\/\/.*$/gm, ''))
const productionToken = readJsonc(join(source, 'wrangler.jsonc')).vars?.VITE_POSTHOG_KEY
if (!productionToken?.startsWith('phc_')) throw new Error('Harness fault: wrangler.jsonc production vars carry no PostHog token')

// ---- The throwaway copy ----
const work = mkdtempSync(join(tmpdir(), 'analytics-'))
const app = join(work, 'app')
const listed = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: source, encoding: 'utf8' })
if (listed.status !== 0) throw new Error('git ls-files failed')
for (const file of listed.stdout.split('\0').filter(Boolean)) {
    const from = join(source, file)
    if (!existsSync(from) || !statSync(from).isFile()) continue
    mkdirSync(dirname(join(app, file)), { recursive: true })
    copyFileSync(from, join(app, file))
}
symlinkSync(join(root, 'node_modules'), join(app, 'node_modules'), 'dir')
const edit = (file, from, to, what) => {
    const before = readFileSync(join(app, file), 'utf8')
    const after = before.replace(from, to)
    if (after === before) throw new Error(`Harness fault: could not ${what} in ${file}`)
    writeFileSync(join(app, file), after)
}
const removal = process.env.ANALYTICS_CHECK_REMOVE
const allowlist = 'src/lib/analytics-events.ts'
if (removal === 'ids') edit(allowlist, /const SDK_ID = .*$/m, 'const SDK_ID = /^[\\w\\s,.-]+$/', 'loosen the id check')
else if (removal === 'url') {
    edit(allowlist, 'properties.$pathname = pathOf(kind)', 'properties.$pathname = pathOf(kind)\n        properties.$current_url = incoming.$current_url', 'keep the incoming URL')
    edit(allowlist, /\n\s*if \(Object\.values\(properties\)\.some\(\(value\) => typeof value === 'string' && URL_SHAPED\.test\(value\)\)\) return null/, '', 'remove the URL guard')
} else if (removal === 'geoip') edit(allowlist, /\n\s*\$geoip_disable: true,/, '', 'take out $geoip_disable')
else if (removal === 'gate') edit('src/lib/analytics.ts', /return readConsent\(\) === 'granted' && pathname\.startsWith\(`\$\{ingestHost\(\)\}\/`\)/, 'return true', 'open the transport gate')
else if (removal) throw new Error(`Unknown ANALYTICS_CHECK_REMOVE=${removal}`)
if (removal) console.log(`INFO planted regression "${removal}" in the copy's allowlist: this run must fail`)
const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).stdout.trim()
console.log(`INFO measuring ${relative(root, source) || '.'} at ${commit.slice(0, 12)}`)

const build = (label, env) => {
    rmSync(join(app, 'dist'), { recursive: true, force: true })
    const base = { ...process.env, VITE_SUPABASE_URL: 'https://supabase.invalid', COMMIT_SHA: commit }
    for (const key of ['CLOUDFLARE_ENV', 'VITE_POSTHOG_KEY', 'VITE_POSTHOG_HOST', 'VITE_ANALYTICS_CONSENT', 'VITE_APP_URL']) delete base[key]
    const run = spawnSync(join(app, 'node_modules/.bin/vite'), ['build'], { cwd: app, stdio: ['ignore', 'ignore', 'inherit'], env: { ...base, ...env } })
    if (run.status !== 0) throw new Error(`Harness fault: the ${label} build failed`)
    return files(join(app, 'dist/client')).filter((f) => f.endsWith('.js')).map((f) => readFileSync(f, 'utf8')).join('\n')
}
const tokensIn = (bundle) => [...new Set(bundle.match(/phc_[A-Za-z0-9]{8,}/g) ?? [])]

// ---- 1. Production only: which builds carry a token ----
{
    const production = build('production', {})
    check(production.includes(productionToken), 'the production build carries the production token')
    for (const stage of ['preview', 'staging']) {
        const carried = tokensIn(build(stage, { CLOUDFLARE_ENV: stage }))
        check(!carried.length, `the ${stage} build carries no PostHog token`, `carries ${carried.map((t) => `${t.slice(0, 10)}…`).join(', ')}`)
    }
    // The end-to-end build: what playwright.config.ts's webServer gives `vite build` (CI adds e2e.yml's env on top).
    const playwright = readFileSync(join(app, 'playwright.config.ts'), 'utf8')
    const e2eEnv = /VITE_POSTHOG_KEY:\s*''/.test(playwright) ? { VITE_POSTHOG_KEY: '' } : {}
    const e2eYml = readFileSync(join(app, '.github/workflows/e2e.yml'), 'utf8')
    check(!/VITE_POSTHOG_KEY:\s*\$\{\{\s*secrets\./.test(e2eYml), 'e2e.yml passes no PostHog key from CI secrets')
    const carried = tokensIn(build('end-to-end', e2eEnv))
    check(!carried.length, 'the end-to-end build carries no PostHog token', `carries ${carried.map((t) => `${t.slice(0, 10)}…`).join(', ')}`)
}

// ---- 2. Stand-ins: Supabase (Worker side and browser side) and PostHog (browser side) ----
const USER = { id: '00000000-0000-4000-8000-000000000001', email: 'admin@standin.invalid', aud: 'authenticated', role: 'authenticated',
    app_metadata: {}, user_metadata: {}, identities: [{ id: 'standin', provider: 'email' }], created_at: '2026-01-01T00:00:00Z' }
const session = {
    access_token: 'standin-access', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: 'standin-refresh', user: USER,
}
const signedInCookie = `base64-${Buffer.from(JSON.stringify(session)).toString('base64url')}`
const PROFILE = { id: USER.id, email: USER.email, admin_role: 'super_admin', last_login_at: new Date().toISOString(),
    last_activity_at: new Date().toISOString(), full_name: 'Stand-in Admin' }
function supabaseAnswer(url, method, accept = '') {
    const path = url.pathname
    if (path === '/auth/v1/user') return Response.json(USER)
    if (path === '/auth/v1/token') return Response.json(session)
    if (path === '/auth/v1/signup') return Response.json({ ...USER, id: '00000000-0000-4000-8000-000000000009', email: 'new@standin.invalid' })
    if (path === '/auth/v1/logout') return new Response(null, { status: 204 })
    if (path === '/rest/v1/profiles' && method === 'PATCH') return new Response(null, { status: 204 })
    if (path === '/rest/v1/profiles' && url.searchParams.get('id') === `eq.${USER.id}`)
        return accept.includes('vnd.pgrst.object') ? Response.json(PROFILE) : Response.json([PROFILE])
    if (path.startsWith('/rest/v1/')) return accept.includes('vnd.pgrst.object') ? Response.json(null) : Response.json([])
    return Response.json({}, { status: 404 })
}

const outbound = []
const forwarded = []
const dist = join(app, 'dist/server')
// A free port for the Worker, never in 47000-47999 (other local services use that range).
async function freePort() {
    for (;;) {
        const port = await new Promise((done, failed) => {
            const server = createServer()
            server.on('error', failed)
            server.listen(0, '127.0.0.1', () => {
                const { port: picked } = server.address()
                server.close(() => done(picked))
            })
        })
        if (port < 47000 || port > 47999) return port
    }
}

async function startWorker() {
    // The proxy's PostHog origins become reserved names, so the Worker can never reach PostHog.
    for (const file of files(dist).filter((f) => f.endsWith('.js'))) {
        const text = readFileSync(file, 'utf8')
        const next = text.replaceAll('https://us.i.posthog.com', 'https://posthog.invalid').replaceAll('https://us-assets.i.posthog.com', 'https://posthog-assets.invalid')
        if (next !== text) writeFileSync(file, next)
    }
    const { workerOptions } = wrangler.unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
    delete workerOptions.analyticsEngineDatasets
    delete workerOptions.modulesRules
    const entry = join(dist, 'index.js')
    return new Miniflare(convertV4MiniflareOptions({
        host: '127.0.0.1',
        port: await freePort(),
        workers: [{
            ...workerOptions,
            name: 'app',
            modules: [entry, ...files(dist).filter((f) => /\.m?js$/.test(f) && f !== entry).sort()].map((path) => ({ type: 'ESModule', path })),
            modulesRoot: dist,
            bindings: {
                ...workerOptions.bindings,
                SUPABASE_URL: 'https://supabase.invalid', SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin',
                CLOUDFLARE_ACCOUNT_ID: 'standin', CLOUDFLARE_API_TOKEN: 'standin', CLOUDFLARE_CUSTOMER_SUBDOMAIN: 'customer.invalid',
                CLOUDFLARE_STREAM_SIGNING_KEY_ID: 'standin', CLOUDFLARE_STREAM_SIGNING_KEY: 'standin', STRIPE_SECRET_KEY: 'sk_test_standin', STRIPE_WEBHOOK_SECRET: 'whsec_standin',
            },
            async outboundService(request) {
                const url = new URL(request.url)
                outbound.push(url.host)
                if (url.host === 'posthog.invalid') {
                    forwarded.push({ url: url.href, headers: Object.fromEntries(request.headers), ...decode(url.href, Buffer.from(await request.arrayBuffer())) })
                    return Response.json({ status: 'Ok' })
                }
                if (url.host === 'supabase.invalid') return supabaseAnswer(url, request.method, request.headers.get('accept') ?? '')
                return new Response('refused by check-analytics', { status: 599 })
            },
        }],
    }))
}

// A PostHog request body: gzip (compression=gzip-js, or gzip bytes with no query), base64 form data (compression=base64) or plain JSON.
function decode(url, buffer) {
    const compression = new URL(url).searchParams.get('compression')
    let text = buffer?.toString('utf8') ?? ''
    try {
        if (compression === 'gzip-js' || compression === 'gzip' || (buffer?.[0] === 0x1f && buffer?.[1] === 0x8b)) text = gunzipSync(buffer).toString('utf8')
        else if (compression === 'base64') text = Buffer.from(new URLSearchParams(text).get('data') ?? '', 'base64').toString('utf8')
        else if (text.startsWith('data=')) text = Buffer.from(decodeURIComponent(text.slice(5)), 'base64').toString('utf8')
    } catch (error) {
        fail(`could not decode a PostHog body (${compression}): ${error}`)
    }
    let events = []
    try {
        const parsed = JSON.parse(text)
        events = Array.isArray(parsed) ? parsed : parsed.batch ?? (parsed.event ? [parsed] : [])
    } catch {
        // Not an event body (config, flags).
    }
    return { text, events }
}

// ---- 3. The browser runs, per consent setting ----
const EVENTS = new Set(['$pageview', 'signup', '$exception'])
const SDK_KEYS = new Set(['token', 'distinct_id', '$lib', '$lib_version', '$time', '$process_person_profile', '$geoip_disable'])
const OWN = { $pageview: new Set(['page', '$pathname']), signup: new Set(), $exception: new Set(['$exception_list']) }
const BASE = new Set(['app', 'environment', 'release'])
const PAGES = { '/login': 'login', '/sign-up': 'sign_up', '/forgot-password': 'forgot_password' }
const FIXED_ERROR = 'Something went wrong'

// Every body: no marker, no URL-shaped value, only fixed events, allowlisted properties, fixed library fields and
// UUIDv7 ids.
function payloads(where, bodies, paths = []) {
    const events = bodies.flatMap((r) => r.events)
    const leaks = [...new Set(bodies.flatMap((r) => found(`${r.url}\n${r.text}`)))]
    const names = [...new Set(events.map((e) => e.event))]
    const extra = [...new Set(events.flatMap((e) => Object.keys(e.properties ?? {}).filter((k) => !SDK_KEYS.has(k) && !BASE.has(k) && !OWN[e.event]?.has(k))))]
    const top = [...new Set(events.flatMap((e) => Object.keys(e).filter((k) => !['uuid', 'event', 'properties', 'offset', 'timestamp'].includes(k))))]
    const personal = events.filter((e) => e.$set || e.$set_once || e.properties?.$set || e.properties?.$set_once).length
    const urls = events.flatMap((e) => Object.entries(e.properties ?? {}).filter(([, v]) => typeof v === 'string' && URL_SHAPED.test(v)).map(([k, v]) => `${k}=${v}`))
    const library = events.filter((e) => e.properties?.$lib !== 'web' || e.properties?.$lib_version !== SDK_VERSION).map((e) => `${e.properties?.$lib} ${e.properties?.$lib_version}`)
    const ids = events.filter((e) => !UUID_V7.test(e.uuid ?? '') || !UUID_V7.test(e.properties?.distinct_id ?? '')).map((e) => `${e.uuid} ${e.properties?.distinct_id}`)
    const geoip = events.filter((e) => e.properties?.$geoip_disable !== true).map((e) => `${e.event} ${JSON.stringify(e.properties?.$geoip_disable)}`)
    table.push({ where, requests: bodies.length, events: names.join(' ') || '-', paths: paths.join(' ') || '-', leaks: leaks.join('; ') || 'none',
        extra: [...extra, ...top.map((k) => `top-level ${k}`)].join(' ') || 'none' })
    check(!leaks.length, `${where}: no planted marker in any PostHog request`, leaks.join('; '))
    check(!urls.length, `${where}: no URL, host or referrer in any payload`, urls.slice(0, 3).join(', '))
    check(names.every((n) => EVENTS.has(n)), `${where}: fixed event names only`, names.join(', '))
    check(!extra.length && !top.length, `${where}: allowlisted properties only`, [...extra, ...top].join(', '))
    check(!personal, `${where}: no person properties`, `${personal} events set them`)
    check(!library.length, `${where}: $lib and $lib_version are the SDK's fixed values`, library.slice(0, 3).join(', '))
    check(!ids.length, `${where}: uuid and distinct_id are UUIDv7 only`, ids.slice(0, 3).join(', '))
    check(!geoip.length, `${where}: every event says $geoip_disable: true (no GeoIP lookup)`, `${geoip.length} without it: ${geoip.slice(0, 3).join(', ')}`)
    for (const e of events.filter((x) => x.event === '$exception')) {
        const list = e.properties?.$exception_list ?? []
        check(list.length === 1 && list[0].value === FIXED_ERROR && /^[A-Za-z]+Error$|^Error$/.test(list[0].type) && !list[0].stacktrace,
            `${where}: $exception carries a class label and the fixed text only`, JSON.stringify(list).slice(0, 200))
    }
    for (const e of events.filter((x) => x.event === '$pageview')) {
        const p = e.properties ?? {}
        check(PAGES[p.$pathname] === p.page, `${where}: $pageview carries a public page's fixed path only`, `${p.page} ${p.$pathname}`)
    }
    return { events, names }
}

// Forged bodies posted straight to the Worker's /ingest, in each encoding the SDK uses.
async function forgedPosts(mode, origin) {
    const forgedProperties = (validIds) => ({
        token: STANDIN_TOKEN, distinct_id: validIds ? uuidv7() : `${NAME}, ${ADDRESS}, ${PARCEL}`, $insert_id: `${NAME} ${PARCEL}`,
        $lib: NAME, $lib_version: `1.0 ${ADDRESS}`, $current_url: TOKEN_URL, $host: 'example.invalid', $referrer: REFERRER,
        $pathname: `/login?email=${EMAIL}`, page: 'login', name: NAME, email: EMAIL, parcel: PARCEL, $set: { email: EMAIL },
        app: NAME, environment: TOKEN_URL, release: ADDRESS, $time: Date.now() / 1000, $process_person_profile: true,
        $geoip_disable: false,
    })
    const forgedEvents = () => [
        // Free text in the ids (PTAK #76's leak): dropped.
        { uuid: `${NAME} ${PARCEL}`, event: '$pageview', properties: forgedProperties(false) },
        // Valid ids, everything else forged: forwarded only as the allowlist rebuilds it.
        { uuid: uuidv7(), event: '$pageview', properties: forgedProperties(true), $set: { name: NAME }, extra: ADDRESS },
        { uuid: uuidv7(), event: '$exception', properties: { ...forgedProperties(true),
            $exception_list: [{ type: NAME, value: `${ADDRESS} ${TOKEN_URL}`, stacktrace: { frames: [{ filename: TOKEN_URL }] } }] } },
        // A URL as the page, an unknown event and another project's token: dropped.
        { uuid: uuidv7(), event: '$pageview', properties: { ...forgedProperties(true), page: TOKEN_URL } },
        { uuid: uuidv7(), event: 'custom_event', properties: forgedProperties(true) },
        { uuid: uuidv7(), event: 'signup', properties: { ...forgedProperties(true), token: 'phc_otherproject0000000000000000' } },
    ]
    const post = (path, body, headers = {}) => new Promise((done, failed) => {
        const call = httpRequest(`${origin}${path}`, { method: path.startsWith('GET ') ? 'GET' : 'POST', headers: {
            'content-type': 'text/plain', referer: `${origin}/login?next=${encodeURIComponent(TOKEN_URL)}`, cookie: 'csrf-token=standin',
            'x-forwarded-for': '203.0.113.9', 'user-agent': `Mozilla/5.0 ${NAME}`, 'accept-language': 'en', ...headers,
        } }, (answer) => answer.resume().on('end', () => done(answer.statusCode)))
        call.on('error', failed)
        call.end(body)
    })
    forwarded.length = 0
    await post('/ingest/e/', JSON.stringify(forgedEvents()))
    await post('/ingest/i/v0/e/?compression=gzip-js', gzipSync(JSON.stringify(forgedEvents())))
    await post('/ingest/batch/?compression=base64', `data=${encodeURIComponent(Buffer.from(JSON.stringify({ batch: forgedEvents() })).toString('base64'))}`)
    const eventBodies = forwarded.length
    for (const path of ['/ingest/flags/?v=2', '/ingest/decide/', '/ingest/s/']) await post(path, JSON.stringify(forgedEvents()[1]))
    const where = `${mode} | forged posts to /ingest`
    check(forwarded.length === eventBodies, `${where}: flags, decide and recording paths are not forwarded`, `${forwarded.length - eventBodies} forwarded`)
    // The browser's privacy signal reaching the server anyway: a 204, nothing forwarded.
    for (const [signal, header] of [['Sec-GPC: 1', { 'sec-gpc': '1' }], ['DNT: 1', { dnt: '1' }]]) {
        const before = forwarded.length
        const status = await post('/ingest/e/', JSON.stringify(forgedEvents()), header)
        check(status === 204 && forwarded.length === before, `${where}: a post with ${signal} gets 204 and forwards nothing`, `status ${status}, ${forwarded.length - before} forwarded`)
    }
    // A signed-in browser (an old cached bundle on an admin page): the session cookie stops the whole body.
    await post('/ingest/e/', JSON.stringify(forgedEvents()), { cookie: `sb-supabase-auth-token=${signedInCookie}` })
    check(forwarded.length === eventBodies, `${where}: a post with a Supabase session cookie forwards nothing`, `${forwarded.length - eventBodies} forwarded`)
    const { events } = payloads(where, forwarded)
    check(events.length === 6 && events.filter((e) => e.event === '$pageview').length === 3 && events.filter((e) => e.event === '$exception').length === 3,
        `${where}: of each body's six forged events, only the two with UUIDv7 ids and a known page or error are forwarded, rebuilt`,
        `${events.length} forwarded: ${events.map((e) => e.event).join(', ')}`)
    const headers = [...new Set(forwarded.flatMap((f) => Object.keys(f.headers)))]
    const allowed = new Set(['content-type', 'content-length', 'host', 'cf-worker', 'accept-encoding'])
    check(headers.every((h) => allowed.has(h)), `${where}: the proxy forwards none of the visitor's headers`, headers.filter((h) => !allowed.has(h)).join(', '))
}

const modes = (process.env.ANALYTICS_CHECK_MODES || 'on,opt-in').split(',')
let browser
let userAgent
const table = []
try {
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
    for (const mode of modes) {
        build(`proof (${mode})`, {
            CLOUDFLARE_ENV: 'preview', VITE_POSTHOG_KEY: STANDIN_TOKEN, VITE_ANALYTICS_CONSENT: mode, VITE_APP_URL: 'http://127.0.0.1',
        })
        const bundle = files(join(app, 'dist/client')).filter((f) => f.endsWith('.js')).map((f) => readFileSync(f, 'utf8')).join('\n')
        const others = tokensIn(bundle).filter((t) => t !== STANDIN_TOKEN)
        check(!others.length, `${mode}: the proof build carries only the stand-in token`, others.join(', '))
        const worker = await startWorker()
        const origin = (await worker.ready).origin
        console.log(`INFO ${mode}: Worker at ${origin}`)
        try {
            await runMode(mode, origin)
            await forgedPosts(mode, origin)
        } finally {
            await worker.dispose()
        }
    }
} finally {
    await browser?.close()
    if (!process.env.ANALYTICS_CHECK_KEEP) rmSync(work, { recursive: true })
    else console.log(`INFO kept ${work}`)
}

async function runMode(mode, origin) {
    userAgent ??= await (async () => {
        const page = await browser.newPage()
        const agent = await page.evaluate(() => navigator.userAgent)
        await page.close()
        return agent
    })()
    // One browser context per scenario; `init` scripts run before the page's own.
    // failFirst: the stand-in PostHog fails the first event post (500), so the SDK holds it for retry.
    // throughWorker: event posts go on to the Worker's real /ingest proxy (forwarded to posthog.invalid, counted).
    const scenario = async (name, { init, cookie, failFirst, throughWorker } = {}, steps) => {
        // posthog-js drops events from a bot user agent, HeadlessChrome among them; a visitor's browser says Chrome.
        const context = await browser.newContext({ userAgent: userAgent.replace('HeadlessChrome', 'Chrome') })
        // posthog-js also counts navigator.webdriver (true under Playwright) and a HeadlessChrome brand as a bot.
        await context.addInitScript(() => {
            Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false })
            const brands = [{ brand: 'Chromium', version: '151' }, { brand: 'Google Chrome', version: '151' }]
            Object.defineProperty(Navigator.prototype, 'userAgentData', {
                get: () => ({ brands, mobile: false, platform: 'Linux', getHighEntropyValues: async () => ({ brands, mobile: false, platform: 'Linux' }) }),
            })
        })
        // Counts navigator.sendBeacon calls to /ingest that reach the browser. Installed before the app's code, so the
        // app's transport gate wraps it: a beacon the gate holds back never gets here. Requests and console lines of
        // an unloading page escape Playwright, so the count is kept in localStorage and read back afterwards.
        await context.addInitScript(() => {
            const beacon = navigator.sendBeacon.bind(navigator)
            navigator.sendBeacon = (url, data) => {
                if (new URL(String(url), document.baseURI).pathname.startsWith('/ingest')) {
                    try {
                        localStorage.setItem('harness-beacons', String(Number(localStorage.getItem('harness-beacons') ?? 0) + 1))
                    } catch {
                        // Storage blocked: not in these runs.
                    }
                }
                return beacon(url, data)
            }
        })
        if (init) await context.addInitScript(init)
        if (cookie) await context.addCookies([{ name: 'sb-supabase-auth-token', value: signedInCookie, url: origin }])
        const ingest = []
        const realHosts = []
        let sdkLoaded = false
        let failedOnce = false
        let sawFailure
        const failed = new Promise((done) => (sawFailure = done))
        await context.route('**/*', async (call) => {
            const request = call.request()
            const url = new URL(request.url())
            if (url.hostname.endsWith('posthog.com')) {
                realHosts.push(url.href)
                return call.abort()
            }
            if (url.origin === origin && url.pathname.startsWith('/ingest')) {
                const page = request.frame()?.url?.() ?? ''
                // The SDK instance's own prefix (/ingest/g<n>) is not part of PostHog's path.
                const path = url.pathname.slice('/ingest'.length).replace(/^\/g\d+(?=\/)/, '')
                ingest.push({ url: url.href, path, page, at: Date.now(), type: request.resourceType(), ...decode(url.href, request.postDataBuffer()) })
                if (/^\/(i\/v0\/)?(e|batch)\/$/.test(path)) {
                    if (failFirst && !failedOnce) {
                        failedOnce = true
                        sawFailure()
                        return call.fulfill({ status: 500, json: { error: 'stand-in failure' } })
                    }
                    if (throughWorker) return call.fulfill({ response: await call.fetch() })
                }
                if (/\/(flags|decide)\//.test(url.pathname)) return call.fulfill({ json: { flags: {}, featureFlags: {}, featureFlagPayloads: {}, errorsWhileComputingFlags: false } })
                // The SDK's own extension scripts, from the installed package (as PostHog's CDN would serve them).
                const script = url.pathname.match(/\/static\/([\w.-]+\.js)$/)?.[1]
                if (script) {
                    const path = join(root, 'node_modules/posthog-js/dist', script)
                    return call.fulfill({ status: existsSync(path) ? 200 : 404, contentType: 'application/javascript', body: existsSync(path) ? readFileSync(path) : '' })
                }
                if (/\/array\/[^/]+\/config\.js$/.test(url.pathname)) return call.fulfill({ contentType: 'application/javascript', body: '' })
                if (/\/array\/[^/]+\/config$/.test(url.pathname)) return call.fulfill({ json: {} })
                return call.fulfill({ json: { status: 1 } })
            }
            if (url.origin === origin) {
                const response = await call.fetch()
                if (request.resourceType() === 'script' && (await response.text()).includes('opt_out_capturing')) sdkLoaded = true
                return call.fulfill({ response })
            }
            if (url.host === 'supabase.invalid') {
                if (request.method() === 'OPTIONS') return call.fulfill({ status: 204, headers: { 'access-control-allow-origin': origin,
                    'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-allow-credentials': 'true' } })
                const answer = supabaseAnswer(url, request.method(), request.headers().accept ?? '')
                return call.fulfill({ status: answer.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': origin,
                    'access-control-allow-credentials': 'true' }, body: await answer.text() })
            }
            return call.abort()
        })
        const page = await context.newPage()
        // Beacons to /ingest so far (read on a same-origin page; reading moves the page there).
        const beacons = async () => {
            if (!page.url().startsWith(origin)) await page.goto(`${origin}/robots.txt`)
            return Number(await page.evaluate(() => localStorage.getItem('harness-beacons') ?? 0))
        }
        if (process.env.ANALYTICS_CHECK_DEBUG) {
            page.on('console', (m) => console.log(`DEBUG ${name} console ${m.type()}: ${m.text().slice(0, 300)}`))
            page.on('pageerror', (e) => console.log(`DEBUG ${name} pageerror: ${e.message.slice(0, 300)}`))
        }
        const goto = (path) => page.goto(`${origin}${path}`, { referer: REFERRER, waitUntil: 'load' })
        // Long enough for the after-paint start (5 s at most) and the SDK's batch flush.
        const settle = (ms = 8000) => page.waitForTimeout(ms)
        const throwFromPage = () => page.evaluate(([error, rejection]) => {
            setTimeout(() => {
                throw new Error(`planted ${error} https://example.invalid/r?token=${error}`)
            }, 0)
            void Promise.reject(new TypeError(`planted ${rejection}`))
        }, [marks.error, marks.rejection])
        const result = { ingest, realHosts, page, goto, settle, throwFromPage, sdk: () => sdkLoaded, context, failed, beacons }
        try {
            await steps(result)
        } finally {
            await context.close()
        }
        if (process.env.ANALYTICS_CHECK_DUMP)
            writeFileSync(join(process.env.ANALYTICS_CHECK_DUMP, `${mode}-${name.replace(/\W+/g, '-')}.json`),
                JSON.stringify(ingest.map(({ url, path, events, text }) => ({ url, path, events: events.length ? events : undefined, text: events.length ? undefined : text.slice(0, 300) })), null, 1))
        const paths = [...new Set(ingest.map((r) => r.path.replace(/\/array\/[^/]+\//, '/array/<token>/').split('?')[0]))]
        check(!realHosts.length, `${mode} | ${name}: no request to PostHog's hosts`, realHosts.slice(0, 3).join(', '))
        check(paths.every((p) => /^\/(i\/v0\/)?(e|batch)\/?$/.test(p)), `${mode} | ${name}: only event requests (no flags, config, scripts or recordings)`, paths.join(', '))
        const { events, names } = payloads(`${mode} | ${name}`, ingest, paths)
        return { events, names, ingest }
    }
    const count = (events, name, extra = () => true) => events.filter((e) => e.event === name && extra(e.properties ?? {})).length
    const signUp = async (r) => {
        await r.page.click('a[href="/sign-up"]')
        await r.page.waitForURL((u) => new URL(u).pathname === '/sign-up')
        await r.page.locator('html[data-hydrated="true"]').waitFor({ state: 'attached' })
        await r.page.fill('input[name="fullName"]', ADDRESS)
        await r.page.fill('input[name="email"]', EMAIL)
        await r.page.fill('input[name="password"]', 'Planted-Password-1!')
        await r.page.fill('input[name="confirmPassword"]', 'Planted-Password-1!')
        await r.page.click('button[type="submit"]')
    }
    const firstPage = `/login?redirectTo=${encodeURIComponent(`/users/${marks.query}`)}&email=${encodeURIComponent(EMAIL)}&next=${encodeURIComponent(TOKEN_URL)}#addr=${encodeURIComponent(ADDRESS)}&t=${marks.hash}`

    // (a) A public visit: sign-in with planted query, hash and referrer, a client navigation to sign-up, a sign-up with
    // planted name and email, and an uncaught error and a rejection with planted text.
    const visit = await scenario('public pages', {}, async (r) => {
        await r.goto(firstPage)
        await r.settle()
        if (mode === 'opt-in') {
            check(!r.ingest.length && !r.sdk(), `opt-in | public pages: nothing loads or sends before the visitor turns analytics on`,
                `${r.ingest.length} requests, SDK loaded ${r.sdk()}`)
            const control = r.page.getByRole('button', { name: /Analytics off · turn on/ })
            check(await control.count() === 1, 'opt-in | public pages: the footer offers "Analytics off · turn on"')
            if (await control.count()) await control.click()
            await r.settle(4000)
        } else {
            check(r.sdk(), `on | public pages: the SDK loads without asking`)
        }
        await signUp(r)
        await r.settle(4000)
        await r.throwFromPage()
        await r.settle()
    })
    // Sign-in is shown twice: first, and again after the sign-up sends the visitor back to it.
    check(count(visit.events, '$pageview', (p) => p.page === 'login') >= 1, `${mode} | public pages: a $pageview of sign-in`)
    check(count(visit.events, '$pageview', (p) => p.page === 'sign_up') === 1, `${mode} | public pages: one $pageview of sign-up`)
    check(count(visit.events, 'signup') === 1, `${mode} | public pages: one signup`)
    check(count(visit.events, '$exception') === 2, `${mode} | public pages: two $exception (the error and the rejection)`, `${count(visit.events, '$exception')}`)

    // (b) Turning it off: after the control, nothing more is sent.
    await scenario('turned off', {}, async (r) => {
        await r.goto('/login')
        await r.settle()
        if (mode === 'opt-in') {
            // Long enough for the after-paint start and the first batch flush.
            await r.page.getByRole('button', { name: /turn on/ }).click()
            await r.settle()
        }
        const off = r.page.getByRole('button', { name: /Analytics on · turn off/ })
        check(await off.count() === 1, `${mode} | turned off: the footer offers "Analytics on · turn off"`)
        if (await off.count()) await off.click()
        await r.settle(4000)
        const before = r.ingest.flatMap((x) => x.events).length
        await r.page.click('a[href="/sign-up"]')
        await r.settle(3000)
        await r.throwFromPage()
        await r.settle()
        const after = r.ingest.flatMap((x) => x.events).length
        check(before > 0 && after === before, `${mode} | turned off: nothing is sent after the visitor turns analytics off`, `${before} events before, ${after} after`)
        const stored = await r.page.evaluate(() => localStorage.getItem('ec-analytics-consent'))
        check(stored === 'denied', `${mode} | turned off: the choice is stored`, String(stored))
    })

    // (b2) #60's review: an error and the click on "turn off" in the same JavaScript task, once analytics has started.
    // Nothing may leave afterwards: not the batched event, not after 10 s, not by beacon when the page unloads. Event
    // posts go on through the Worker's proxy, so what reaches posthog.invalid is counted as well.
    const startAnalytics = async (r) => {
        await r.goto('/login')
        await r.settle()
        if (mode === 'opt-in') {
            await r.page.getByRole('button', { name: /turn on/ }).click()
            await r.settle()
        }
    }
    const errorThenTurnOff = (r) => r.page.evaluate(() => {
        window.dispatchEvent(new ErrorEvent('error', { error: new TypeError('fixed fixture') }))
        document.querySelector('button[data-consent-mode]').click()
    })
    const afterWithdrawal = async (r, where, since, forwardedSince, { immediate = false, beaconsBefore = 0 } = {}) => {
        if (!immediate) await r.settle(10000)
        await r.page.goto('about:blank')
        await r.settle(3000)
        const how = immediate ? 'unload at once' : '10 s, then unload'
        const late = r.ingest.slice(since)
        check(!late.length, `${mode} | ${where}: nothing leaves the page after "turn off" (${how})`,
            late.map((x) => `${x.type} ${x.path} ${x.events.map((e) => e.event).join(',')}`).join('; '))
        const beacons = (await r.beacons()) - beaconsBefore
        check(!beacons, `${mode} | ${where}: no beacon to /ingest after "turn off" (${how})`, `${beacons} beacons`)
        check(forwarded.length === forwardedSince, `${mode} | ${where}: the proxy forwards nothing after "turn off"`, `${forwarded.length - forwardedSince} forwarded`)
    }
    await scenario('turned off in the same task', { throughWorker: true }, async (r) => {
        await startAnalytics(r)
        check(r.ingest.length > 0, `${mode} | turned off in the same task: analytics had started`, `${r.ingest.length} requests`)
        const since = r.ingest.length
        const forwardedSince = forwarded.length
        const beaconsBefore = await r.beacons()
        await errorThenTurnOff(r)
        await afterWithdrawal(r, 'turned off in the same task', since, forwardedSince, { beaconsBefore })
    })
    await scenario('turned off, then unloaded at once', { throughWorker: true }, async (r) => {
        await startAnalytics(r)
        const since = r.ingest.length
        const forwardedSince = forwarded.length
        const beaconsBefore = await r.beacons()
        await errorThenTurnOff(r)
        await afterWithdrawal(r, 'turned off, then unloaded at once', since, forwardedSince, { immediate: true, beaconsBefore })
    })
    for (const immediate of [false, true]) {
        const name = `turned off with a retry pending${immediate ? ', then unloaded at once' : ''}`
        await scenario(name, { failFirst: true, throughWorker: true }, async (r) => {
            await startAnalytics(r)
            // The first event post failed (the stand-in answered 500); the SDK holds it for retry.
            await Promise.race([r.failed, r.settle(15000)])
            const since = r.ingest.length
            const forwardedSince = forwarded.length
            check(since > 0, `${mode} | ${name}: the first send failed`, `${since} requests`)
            const beaconsBefore = await r.beacons()
            await errorThenTurnOff(r)
            await afterWithdrawal(r, name, since, forwardedSince, { immediate, beaconsBefore })
        })
    }
    // Control: the harness sees an unload send. With analytics on, an event still in the batch when the page unloads
    // leaves by beacon and the proxy forwards it.
    await scenario('unload sends the batch', { throughWorker: true }, async (r) => {
        await startAnalytics(r)
        await r.settle(4000)
        const forwardedSince = forwarded.length
        const beaconsBefore = await r.beacons()
        await r.page.evaluate(() => window.dispatchEvent(new ErrorEvent('error', { error: new TypeError('fixed fixture') })))
        await r.page.goto('about:blank')
        await r.settle(3000)
        const sent = forwarded.slice(forwardedSince).flatMap((f) => f.events).filter((e) => e.event === '$exception').length
        check(sent === 1, `${mode} | unload sends the batch: with analytics on, an event batched at unload is forwarded`, `${sent} forwarded`)
        const beacons = (await r.beacons()) - beaconsBefore
        check(beacons > 0, `${mode} | unload sends the batch: the harness counts the SDK's unload beacon`, `${beacons} beacons`)
    })
    // Turning it on again afterwards works, with a new anonymous id and nothing from before.
    await scenario('turned on again', {}, async (r) => {
        await startAnalytics(r)
        const firstIds = new Set(r.ingest.flatMap((x) => x.events).map((e) => e.properties?.distinct_id))
        await errorThenTurnOff(r)
        await r.settle(4000)
        const since = r.ingest.length
        await r.page.getByRole('button', { name: /turn on/ }).click()
        await r.settle()
        const after = r.ingest.slice(since).flatMap((x) => x.events)
        const ids = [...new Set(after.map((e) => e.properties?.distinct_id))]
        check(after.some((e) => e.event === '$pageview'), `${mode} | turned on again: it sends again`, `${after.length} events`)
        check(ids.length === 1 && !firstIds.has(ids[0]), `${mode} | turned on again: a new anonymous id`, `${[...firstIds].join(',')} → ${ids.join(',')}`)
        check(!after.some((e) => e.event === '$exception'), `${mode} | turned on again: nothing captured before "turn off" is sent`, after.map((e) => e.event).join(', '))
    })

    // (c) Global Privacy Control and Do Not Track: nothing loads or sends, and the control says why.
    for (const [signal, init] of [
        ['Global Privacy Control', () => Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true })],
        ['Do Not Track', () => Object.defineProperty(Navigator.prototype, 'doNotTrack', { get: () => '1' })],
    ]) {
        await scenario(signal, { init }, async (r) => {
            await r.goto(firstPage)
            await r.settle()
            const control = r.page.getByText('Analytics off (browser privacy setting)')
            check(await control.count() === 1, `${mode} | ${signal}: the footer says analytics is off for the browser's setting`)
            await signUp(r)
            await r.settle(3000)
            await r.throwFromPage()
            await r.settle()
            check(!r.ingest.length && !r.sdk(), `${mode} | ${signal}: nothing loads or sends`, `${r.ingest.length} requests, SDK loaded ${r.sdk()}`)
        })
    }

    // (d) Signed in from the first page: the dashboard and a client navigation to another admin page.
    await scenario('signed in', { cookie: true }, async (r) => {
        await r.goto(`/dashboard?token=${marks.query}`)
        await r.settle()
        check(new URL(r.page.url()).pathname === '/dashboard', `${mode} | signed in: the stand-in session reaches the dashboard`, r.page.url())
        const link = r.page.locator('a[href="/analytics"]').first()
        if (await link.count()) {
            await link.click()
            await r.settle(3000)
        }
        await r.throwFromPage()
        await r.settle()
        for (const path of ['/users', '/qa', '/dashboard/content']) {
            await r.page.goto(`${origin}${path}`, { referer: REFERRER, waitUntil: 'domcontentloaded' }).catch((error) => fail(`${mode} | signed in: ${path} did not load: ${error.message.split('\n')[0]}`))
            await r.settle(6000)
        }
        check(!r.ingest.length && !r.sdk(), `${mode} | signed in: nothing loads or sends from a signed-in page`, `${r.ingest.length} requests, SDK loaded ${r.sdk()}`)
    })

    // (e) Signing in on the public page: the SDK has loaded there; the dashboard after the sign-in sends nothing.
    await scenario('signs in', {}, async (r) => {
        await r.goto('/login')
        await r.settle()
        if (mode === 'opt-in') {
            await r.page.getByRole('button', { name: /turn on/ }).click()
            await r.settle(4000)
        }
        await r.page.fill('input[name="email"]', EMAIL)
        await r.page.fill('input[name="password"]', 'Planted-Password-1!')
        await r.page.click('button[type="submit"]')
        await r.page.waitForURL((u) => new URL(u).pathname === '/dashboard', { timeout: 15000 }).catch(() => {})
        check(new URL(r.page.url()).pathname === '/dashboard', `${mode} | signs in: the sign-in reaches the dashboard`, r.page.url())
        const at = Date.now()
        await r.settle(3000)
        await r.throwFromPage()
        await r.settle()
        const late = r.ingest.filter((x) => x.at > at + 500).flatMap((x) => x.events)
        check(!late.length, `${mode} | signs in: nothing is sent once signed in`, late.map((e) => `${e.event} ${e.properties?.$current_url ?? ''}`).join(', '))
        // The SDK keeps no identity: nothing in cookies or storage but the app's own consent choice.
        const kept = await r.page.evaluate(() => [...document.cookie.split(/;\s*/).map((c) => c.split('=')[0]), ...Object.keys(localStorage), ...Object.keys(sessionStorage)].join(' '))
        check(!/ph_|posthog|__ph/i.test(kept), `${mode} | signs in: the SDK wrote nothing to cookies or storage`, kept.slice(0, 200))
    })
}

const hosts = [...new Set(outbound)]
check(hosts.every((host) => host.endsWith('.invalid')), 'every outbound request of the Worker named a .invalid host', hosts.join(', '))
console.log('\nwhere | requests | events | paths | markers | other properties')
for (const row of table) console.log(`${row.where} | ${row.requests} | ${row.events} | ${row.paths} | ${row.leaks} | ${row.extra}`)
if (failures.length) {
    console.log(`\n${failures.length} failure(s)`)
    process.exitCode = 1
} else console.log('\nPASS PostHog follows the rule')
