/* global URL, Response, Buffer, window, navigator, localStorage, Navigator, Event, history, performance, setTimeout, fetch */
// Browser errors to Sentry through the app's own /errors (docs/browser-errors.md, Proof; no unit tests: Jesse,
// 2026-10-09). A throwaway copy of the working tree (SENTRY_CHECK_ROOT=<dir> copies another checkout, to measure a
// base) is built with Supabase at supabase.invalid and a stand-in PostHog token, and its Worker runs in local workerd
// with a loopback DSN (accepted only while APP_ENV is local). The Worker's calls to that DSN's host reach a stand-in
// Sentry ingest on 127.0.0.1 that records every request; a decoy listener records any call that should never be made;
// Supabase and PostHog are answered by stand-ins at .invalid hosts; every other call is refused and counted. Chromium
// reaches only the Worker (and the stand-in Supabase), signed out on the public pages and signed in with
// check-analytics.mjs's stand-in session on the admin. Nothing is sent to Sentry or PostHog.
//
// Run: TMPDIR=/var/tmp/... bun scripts/check-sentry.mjs (never /tmp on the HP). The Worker and the stand-ins take free
// ports outside 47000-47999. SENTRY_CHECK_PLANT=message|function|userinfo|host plants one regression in the copy (a
// message copied, a frame's function name kept, dataCollection.userInfo true, the tunnel sending to the envelope's own
// host); the run must then fail. Ported from along-195 #81's check:sentry (head 539ab8e).
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const source = resolve(process.env.SENTRY_CHECK_ROOT || root)
const require = createRequire(resolve(root, 'package.json'))
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const wrangler = require('wrangler')
const { chromium } = require('@playwright/test')

let failures = 0
let passed = 0
const check = (ok, name, detail) => {
    if (ok) {
        passed++
        console.log(`PASS ${name}`)
    } else {
        failures++
        console.log(`FAIL ${name}${detail === undefined ? '' : `\n  ${JSON.stringify(detail).slice(0, 1500)}`}`)
    }
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))
async function until(test, ms = 15_000) {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(200)) if (await test()) return true
    return test()
}

// ---- Planted values: none may reach any body, URL or header sent to /errors or sent on by the Worker ----
const mark = randomBytes(6).toString('hex')
const MEMBER = `Markermember Person${mark}`
const EMAIL = `marker.member.${mark}@example.invalid`
const QUERY = `markerquery${mark}`
const FRAGMENT = `markerfragment${mark}`
const COOKIE = `markercookie${mark}`
const ID = `markerid${mark}`
const FORM = `markerform${mark}`
const PASSWORD = `Markerpassword-${mark}!`
const PLANTED_MESSAGE = `Member ${MEMBER} <${EMAIL}> typed ${FORM} at /users/${ID}`
/** A message in a kept shape, but with a member's words where code would be. */
const LOOKALIKE = `Cannot read properties of undefined (reading '${FORM}')`
const DYNAMIC_IMPORT = 'Failed to fetch dynamically imported module'
const VISITOR_ERROR_TEXT = 'Something went wrong'
// PTAK #77's reviewer's probes: messages that name a URL, host or file.
const PROBES = [
    { name: 'a dynamic import with a numbered file', type: 'TypeError', message: `${DYNAMIC_IMPORT}: https://example.com/assets/123-456-789.js`, leaves: `TypeError: ${DYNAMIC_IMPORT}` },
    { name: 'a dynamic import from a numbered host', type: 'TypeError', message: `${DYNAMIC_IMPORT}: https://12-345-678.example/x.js`, leaves: `TypeError: ${DYNAMIC_IMPORT}` },
    { name: 'a dynamic import from a numbered host, under /assets', type: 'TypeError', message: `${DYNAMIC_IMPORT}: https://12-345-678.example/assets/x.js`, leaves: `TypeError: ${DYNAMIC_IMPORT}` },
    { name: 'a ChunkLoadError whose path holds an email', type: 'ChunkLoadError', message: 'Loading chunk 7 failed. (error: https://example.com/assets/marker@example.invalid.js)', leaves: 'Error: Error' },
]
const PROBE_TEXT = ['123-456-789', '12-345-678', 'marker@example.invalid']
// along-195 #81's reviewer's probe: a frame's function name is whatever the code named it.
const NAMED = [
    { name: 'an IP address', fn: '203.0.113.9' },
    { name: 'an email', fn: 'marker.named@example.com' },
    { name: 'a URL', fn: 'https://example.com/marker-path?q=marker' },
    { name: 'a parcel number', fn: '123-456-789' },
]
// Not the bare 'example.com': Miniflare's outbound calls carry `CF-Worker: example.com` (the Worker's zone stand-in).
const NAMED_TEXT = ['203.0.113', 'marker.named', 'marker-path', '123-456-789', '@example.com', 'example.com/marker']
const FRAME_KEYS = new Set(['filename', 'abs_path', 'lineno', 'colno', 'in_app'])

// ---- The throwaway copy, with an optional planted regression ----
const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? files(path) : [path]
})
const work = mkdtempSync(join(tmpdir(), 'sentry-'))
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
const plant = process.env.SENTRY_CHECK_PLANT
if (plant === 'message') edit('src/lib/browser-errors.ts', 'return SHAPES.find((shape) => shape.matches(trimmed))?.text ?? type', 'return trimmed', 'copy the message')
else if (plant === 'function') edit('src/lib/browser-errors.ts', '        ...(filename ? { filename } : {}),', "        ...(typeof frame.function === 'string' ? { function: frame.function } : {}),\n        ...(filename ? { filename } : {}),", 'keep the function name')
else if (plant === 'userinfo') edit('src/lib/sentry.ts', 'userInfo: false,', 'userInfo: true,', 'turn userInfo on')
else if (plant === 'host') {
    edit('src/server/browser-errors.ts', ' || given.host !== dsn.host', '', 'accept another host')
    edit('src/server/browser-errors.ts', '`${dsn.protocol}//${dsn.host}/api/', '`${given.protocol}//${given.host}/api/', 'send to the envelope\'s host')
} else if (plant) throw new Error(`Unknown SENTRY_CHECK_PLANT=${plant}`)
if (plant) console.log(`INFO planted regression "${plant}" in the copy: this run must fail`)
const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).stdout.trim()
console.log(`INFO measuring ${relative(root, source) || '.'} at ${commit.slice(0, 12)}`)

const STANDIN_TOKEN = `phc_standin${mark}`
{
    rmSync(join(app, 'dist'), { recursive: true, force: true })
    const env = { ...process.env, VITE_SUPABASE_URL: 'https://supabase.invalid', COMMIT_SHA: commit, CLOUDFLARE_ENV: 'preview',
        VITE_POSTHOG_KEY: STANDIN_TOKEN, VITE_ANALYTICS_CONSENT: 'on', VITE_APP_URL: 'http://127.0.0.1' }
    delete env.SENTRY_DSN
    const run = spawnSync(join(app, 'node_modules/.bin/vite'), ['build'], { cwd: app, stdio: ['ignore', 'ignore', 'inherit'], env })
    if (run.status !== 0) throw new Error('Harness fault: the build failed')
}
const dist = join(app, 'dist/server')
// The PostHog proxy's origins become reserved names, so the Worker can never reach PostHog (as in check-analytics).
for (const file of files(dist).filter((f) => f.endsWith('.js'))) {
    const text = readFileSync(file, 'utf8')
    const next = text.replaceAll('https://us.i.posthog.com', 'https://posthog.invalid').replaceAll('https://us-assets.i.posthog.com', 'https://posthog-assets.invalid')
    if (next !== text) writeFileSync(file, next)
}

// ---- Stand-ins: Sentry ingest and a decoy on 127.0.0.1, Supabase and PostHog at .invalid hosts ----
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
async function standIn() {
    const seen = []
    const server = createServer((request, response) => {
        const chunks = []
        request.on('data', (chunk) => chunks.push(chunk))
        request.on('end', () => {
            seen.push({ method: request.method ?? '', url: request.url ?? '', headers: request.headers, body: Buffer.concat(chunks).toString('utf8') })
            if (process.env.SENTRY_CHECK_EVENTS) console.log(`EVENT ${seen.at(-1).body.split('\n').at(-1).slice(0, 700)}`)
            response.writeHead(200, { 'Content-Type': 'application/json' })
            response.end('{"id":"00000000000000000000000000000000"}')
        })
    })
    const port = await freePort()
    await new Promise((done) => server.listen(port, '127.0.0.1', done))
    return { seen, server, port, host: `127.0.0.1:${port}` }
}
const ingest = await standIn()
const decoy = await standIn()
const KEY = '0123456789abcdef0123456789abcdef'
const OTHER_KEY = 'fedcba9876543210fedcba9876543210'
const PROJECT = '4242'
const DSN = `http://${KEY}@${ingest.host}/${PROJECT}`
console.log(`INFO stand-in Sentry at ${ingest.host}, decoy at ${decoy.host}`)

// check-analytics.mjs's stand-in sign-in: a Supabase session cookie and a super_admin profile.
const USER = { id: '00000000-0000-4000-8000-000000000001', email: 'admin@standin.invalid', aud: 'authenticated', role: 'authenticated',
    app_metadata: {}, user_metadata: {}, identities: [{ id: 'standin', provider: 'email' }], created_at: '2026-01-01T00:00:00Z' }
const session = { access_token: 'standin-access', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: 'standin-refresh', user: USER }
const signedInCookie = `base64-${Buffer.from(JSON.stringify(session)).toString('base64url')}`
const PROFILE = { id: USER.id, email: USER.email, admin_role: 'super_admin', last_login_at: new Date().toISOString(),
    last_activity_at: new Date().toISOString(), full_name: 'Stand-in Admin' }
function supabaseAnswer(url, method, accept = '') {
    const path = url.pathname
    if (path === '/auth/v1/user') return Response.json(USER)
    if (path === '/auth/v1/token') return Response.json(session)
    if (path === '/auth/v1/logout') return new Response(null, { status: 204 })
    if (path === '/rest/v1/profiles' && method === 'PATCH') return new Response(null, { status: 204 })
    if (path === '/rest/v1/profiles' && url.searchParams.get('id') === `eq.${USER.id}`)
        return accept.includes('vnd.pgrst.object') ? Response.json(PROFILE) : Response.json([PROFILE])
    if (path.startsWith('/rest/v1/')) return accept.includes('vnd.pgrst.object') ? Response.json(null) : Response.json([])
    return Response.json({}, { status: 404 })
}

const egress = []
const posthog = []
async function startWorker(bindings) {
    const { workerOptions } = wrangler.unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
    delete workerOptions.analyticsEngineDatasets
    delete workerOptions.modulesRules
    const entry = join(dist, 'index.js')
    const worker = new Miniflare(convertV4MiniflareOptions({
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
                APP_ENV: 'local',
                ...bindings,
            },
            async outboundService(request) {
                const url = new URL(request.url)
                if (url.host === 'supabase.invalid') return supabaseAnswer(url, request.method, request.headers.get('accept') ?? '')
                egress.push(`${request.method} ${url.href}`)
                if (url.host === 'posthog.invalid') {
                    posthog.push({ url: url.href, headers: Object.fromEntries(request.headers), body: await request.text() })
                    return Response.json({ status: 'Ok' })
                }
                if (url.host !== ingest.host && url.host !== decoy.host) return new Response('refused by check-sentry', { status: 599 })
                const answer = await fetch(url, { method: request.method, headers: Object.fromEntries(request.headers), body: await request.text(), keepalive: false })
                return new Response(await answer.text(), { status: answer.status })
            },
        }],
    }))
    return { worker, origin: (await worker.ready).origin }
}

// ---- Envelopes ----
function parseEnvelope(body) {
    const lines = body.split('\n').filter(Boolean)
    const items = []
    for (let at = 1; at + 1 < lines.length; at += 2) items.push({ header: JSON.parse(lines[at] ?? '{}'), payload: lines[at + 1] ?? '' })
    return { header: JSON.parse(lines[0] ?? '{}'), items }
}
const eventsIn = (requests) => requests.filter((r) => r.method === 'POST').flatMap((r) => {
    try {
        return parseEnvelope(r.body).items.filter((item) => item.header.type === 'event').map((item) => JSON.parse(item.payload))
    } catch {
        return []
    }
})
const lastException = (event) => event?.exception?.values?.at(-1)
const shown = (event) => `${lastException(event)?.type}: ${lastException(event)?.value}`
/** From a member page: the class as its message, no frame or mechanism. */
const classOnly = (event) => (event?.exception?.values?.length ?? 0) > 0 &&
    event.exception.values.every((value) => JSON.stringify(Object.keys(value)) === '["type","value"]' && value.value === value.type)
const framesIn = (events) => events.flatMap((event) => (event.exception?.values ?? []).flatMap((value) => value.stacktrace?.frames ?? []))
async function arrived(before, expected) {
    await until(() => eventsIn(ingest.seen.slice(before)).length >= expected)
    await sleep(1_500)
    return eventsIn(ingest.seen.slice(before))
}

let { worker, origin } = await startWorker({ SENTRY_DSN: DSN })
console.log(`INFO Worker at ${origin}`)
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
const userAgent = await (async () => {
    const page = await browser.newPage()
    const agent = await page.evaluate(() => navigator.userAgent)
    await page.close()
    return agent.replace('HeadlessChrome', 'Chrome')
})()

/** What the browser sent to /errors, with every header. */
const tunnelled = []
const pending = []
/** Hosts the browser asked for that are neither the Worker nor the stand-in Supabase. */
const refused = []

async function visitor({ signedIn = false, init } = {}) {
    const context = await browser.newContext({ userAgent })
    // posthog-js drops automated browsers as bots (as in check-analytics.mjs): /ingest runs side by side in case 8.
    await context.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false })
        const brands = [{ brand: 'Chromium', version: '151' }, { brand: 'Google Chrome', version: '151' }]
        Object.defineProperty(Navigator.prototype, 'userAgentData', {
            get: () => ({ brands, mobile: false, platform: 'Linux', getHighEntropyValues: async () => ({ brands, mobile: false, platform: 'Linux' }) }),
        })
    })
    if (init) await context.addInitScript(init)
    await context.addCookies([
        { name: 'ec_marker', value: COOKIE, url: origin },
        ...(signedIn ? [{ name: 'sb-supabase-auth-token', value: signedInCookie, url: origin }] : []),
    ])
    await context.route('**/*', async (call) => {
        const request = call.request()
        const url = new URL(request.url())
        if (url.origin === origin) return call.continue()
        if (url.host === 'supabase.invalid') {
            const cors = { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true' }
            if (request.method() === 'OPTIONS') return call.fulfill({ status: 204, headers: { ...cors, 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } })
            const answer = supabaseAnswer(url, request.method(), request.headers().accept ?? '')
            return call.fulfill({ status: answer.status, headers: { 'content-type': 'application/json', ...cors }, body: await answer.text() })
        }
        refused.push(url.origin)
        return call.abort('blockedbyclient')
    })
    context.on('request', (request) => {
        if (new URL(request.url()).pathname !== '/errors') return
        pending.push(request.allHeaders().then((headers) => tunnelled.push({ method: request.method(), url: request.url(), headers, body: request.postData() ?? '' })))
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    if (process.env.SENTRY_CHECK_DEBUG) page.on('console', (m) => console.log(`DEBUG console ${m.type()}: ${m.text().slice(0, 200)}`))
    return { context, page, errors }
}
const hydrated = (page) => page.locator('html[data-hydrated="true"]').waitFor({ state: 'attached', timeout: 15_000 }).catch(() => undefined)
const sentryLoaded = (page) => page.evaluate(() => performance.getEntriesByType('resource').some((entry) => /\/assets\/sentry-[^/]+\.js$/.test(entry.name))).catch(() => false)
async function sdkReady(page) {
    await hydrated(page)
    const loaded = await until(() => sentryLoaded(page), 10_000)
    await sleep(500)
    return loaded
}
/** Throws an uncaught error with this message from the page's own task. Any class but Error and TypeError is an Error with that name. */
const raise = (page, message, type = 'Error') => page.evaluate(([text, kind]) => {
    setTimeout(() => {
        if (kind === 'TypeError') throw new TypeError(text)
        const error = new Error(text)
        if (kind !== 'Error') error.name = kind
        throw error
    }, 0)
}, [message, type])
/** Throws from a method whose name is `fn`, in the page's own task. */
const raiseNamed = (page, fn) => page.evaluate((name) => {
    setTimeout(() => {
        const holder = { [name]() {
            throw new Error(`private name ${name}`)
        } }
        holder[name]()
    }, 0)
}, fn)
/**
 * The bundle's own code throws: the router's link handler calls the event's preventDefault, which is made not a
 * function. A listener on the window, after the router's, keeps the browser from following the link. Undone by mend.
 */
const breakLinks = (page) => page.evaluate(() => {
    const original = Event.prototype.preventDefault
    const hold = (event) => original.call(event)
    window.addEventListener('click', hold)
    window.mend = () => {
        window.removeEventListener('click', hold)
        delete Event.prototype.preventDefault
    }
    Event.prototype.preventDefault = 1
})
const mend = (page) => page.evaluate(() => window.mend())
const userInStorage = (page) => page.evaluate(([email, name]) => localStorage.setItem('user', JSON.stringify({ id: 'marker-user', email, name })), [EMAIL, MEMBER])

/** A built file a frame named in case 1, to show the Worker keeps a real one. */
let builtFile = ''
let real

try {
    // ---- 1. A signed-in content page: one error from the built bundle ----
    {
        const { context, page } = await visitor({ signedIn: true })
        await page.goto(`${origin}/dashboard/content/videos?q=${QUERY}&id=${ID}#${FRAGMENT}`)
        check(new URL(page.url()).pathname === '/dashboard/content/videos', '1. the stand-in session reaches /dashboard/content/videos', page.url())
        check(await sdkReady(page), '1. the Sentry chunk loads on a signed-in content page with a DSN')
        await page.fill('input[placeholder="Search videos..."]', `${FORM} ${EMAIL}`).catch(() => fail('could not type into the videos search'))
        await userInStorage(page)
        await breakLinks(page)
        const before = ingest.seen.length
        await page.locator('a[href="/dashboard"]').first().click()
        const events = await arrived(before, 1)
        const event = events[0]
        const exception = lastException(event)
        const top = exception?.stacktrace?.frames?.at(-1)
        check(events.length === 1, '1. exactly one event reaches the stand-in Sentry', events.map(shown))
        check(exception?.type === 'TypeError' && exception.value === 'A value is not a function',
            `1. a TypeError from the bundle (the router's preventDefault), its message as fixed text: "${exception?.value}"`, exception)
        check(event?.release === commit && event.environment === 'local', `1. release ${commit.slice(0, 7)} (the build's commit) and environment local`,
            { release: event?.release, environment: event?.environment })
        check(new RegExp(`^${origin}/assets/[A-Za-z0-9_.-]+\\.js$`).test(top?.filename ?? '') && Number.isInteger(top?.lineno) && Number.isInteger(top?.colno),
            `1. the top frame is a built file with line and column: ${top?.filename?.replace(origin, '')}:${top?.lineno}:${top?.colno}`, top)
        builtFile = top?.filename ?? ''
        check(event?.request?.url === `${origin}/dashboard/content/videos` && JSON.stringify(Object.keys(event.request)) === '["url"]' &&
            JSON.stringify(event.tags) === '{"app":"ec-web"}', '1. the page is its route, no query or fragment; the only tag is app', { request: event?.request, tags: event?.tags })
        check(event?.sdk?.settings?.infer_ip === 'never' && event.sdk.name === 'sentry.javascript.browser' &&
            event.sdk.version === JSON.parse(readFileSync(join(root, 'node_modules/@sentry/browser/package.json'), 'utf8')).version &&
            event.user === undefined && event.breadcrumbs === undefined && event.contexts === undefined,
        '1. infer_ip "never", the installed SDK\'s name and version; no user, breadcrumbs or contexts', event?.sdk)
        console.log(`INFO 1. ${JSON.stringify({ keys: Object.keys(event ?? {}).sort(), frames: exception?.stacktrace?.frames?.length, top: `${top?.filename?.replace(origin, '')}:${top?.lineno}:${top?.colno}` })}`)

        // ---- 2. planted text in errors' messages, and the reviewers' probes, from the browser ----
        await mend(page)
        const planted = ingest.seen.length
        await raise(page, PLANTED_MESSAGE)
        await raise(page, LOOKALIKE, 'TypeError')
        const messages = (await arrived(planted, 2)).map(shown).sort()
        check(messages.join(' | ') === 'Error: Error | TypeError: Cannot read properties of undefined or null',
            "2. a member's name, an email and form text in a message arrive as the class name; form text in an engine shape as its fixed text", messages)
        for (const probe of PROBES) {
            const at = ingest.seen.length
            await raise(page, probe.message, probe.type)
            const [sent] = await arrived(at, 1)
            const text = JSON.stringify(ingest.seen.slice(at))
            check(shown(sent) === probe.leaves && !PROBE_TEXT.some((part) => text.includes(part)), `2. browser, PTAK's probe, ${probe.name}: arrives as "${probe.leaves}", nothing of the URL`, lastException(sent))
        }
        for (const probe of NAMED) {
            const at = ingest.seen.length
            await raiseNamed(page, probe.fn)
            const sent = await arrived(at, 1)
            const text = JSON.stringify(ingest.seen.slice(at))
            const frames = framesIn(sent)
            check(sent.length === 1 && frames.length > 0 && frames.every((frame) => Object.keys(frame).every((key) => FRAME_KEYS.has(key))) &&
                !NAMED_TEXT.some((part) => text.includes(part)),
            `2. browser, along-195's probe, a method named with ${probe.name}: the event arrives, its ${frames.length} frames carry no function name, and none of the name`,
            ingest.seen.slice(at).map((seen) => seen.body))
        }

        // ---- 5. with the SDK loaded, pages that send nothing ----
        const before5 = ingest.seen.length
        const sent5 = tunnelled.length
        // Not `/`: the router follows its redirect to /dashboard, a page that sends (a forged event from / is in 6).
        for (const path of [`/nowhere-${ID}`, '/api/health', '/dashboard/content']) {
            await page.evaluate((to) => history.replaceState(history.state, '', to), path)
            await sleep(500)
            await raise(page, `${PLANTED_MESSAGE} at ${path}`)
        }
        await sleep(2_500)
        await Promise.all(pending)
        check(ingest.seen.length === before5 && tunnelled.length === sent5, '5. with the SDK loaded: errors at a missing page, /api/health and /dashboard/content send 0 requests to /errors',
            { events: ingest.seen.length - before5, requests: tunnelled.length - sent5 })
        await context.close()
    }

    // ---- 3. route patterns, signed in ----
    for (const [path, pattern, member] of [
        [`/users/${ID}`, '/users/:id', true],
        [`/qa/${ID}`, '/qa/:id', true],
        [`/dashboard/content/videos/${ID}/edit`, '/dashboard/content/videos/:id/edit', false],
    ]) {
        const { context, page } = await visitor({ signedIn: true })
        await page.goto(`${origin}${path}?q=${QUERY}#${FRAGMENT}`)
        const loaded = await sdkReady(page)
        const before = ingest.seen.length
        await raise(page, PLANTED_MESSAGE)
        const events = (await arrived(before, 1)).filter((event) => event.request?.url === `${origin}${pattern}`)
        check(loaded && events.length >= 1 && events.every((event) => (member ? classOnly(event) : shown(event) === 'Error: Error')),
            `3. ${path.replace(ID, '<id>')} reports ${pattern}${member ? ', the class only' : ''}`, eventsIn(ingest.seen.slice(before)).map((event) => [event.request, event.exception]))
        await context.close()
    }

    // ---- 3b. what a route's boundary catches (defaultOnCatch): a route chunk that did not load ----
    {
        // The categories page's chunk is refused, all through. The router reloads the page once for a chunk that did
        // not load (a key in sessionStorage); the second time in the same tab it shows the error page: the boundary
        // caught it, and only defaultOnCatch can report it. The mouse leaves the link between the two, or hovering it
        // would preload the chunk.
        const { context, page } = await visitor({ signedIn: true })
        await context.route(/\/assets\/categories-[\w-]+\.js$/, (call) => call.abort('failed'))
        await page.goto(`${origin}/dashboard/content/videos`)
        await sdkReady(page)
        // Categories sits in the sidebar's Content group, which opens on a click.
        const categories = async () => {
            await page.locator('button:has-text("Content"):visible').first().click()
            await page.locator('a[href="/dashboard/content/categories"]:visible').first().click()
        }
        await categories().catch(() => undefined)
        await page.waitForLoadState('load')
        await page.mouse.move(0, 0)
        await sleep(1_500)
        await page.goto(`${origin}/dashboard/content/videos`)
        check(await sdkReady(page), '3b. the Sentry chunk loads (boundary case)')
        const before = ingest.seen.length
        await categories()
        const boundary = await page.waitForSelector(`h1:text("${VISITOR_ERROR_TEXT}")`, { timeout: 15_000 }).then(() => true).catch(() => false)
        const caught = (await arrived(before, 1)).map(lastException).filter((value) => value?.value === DYNAMIC_IMPORT)
        check(boundary && caught.length >= 1, `3b. a route's boundary caught a failed chunk: reported as fixed text, no URL ("${caught[0]?.type}: ${caught[0]?.value}")`,
            { boundary, sent: eventsIn(ingest.seen.slice(before)).map(shown) })
        await context.close()
    }

    // ---- 4. the public pages and the member pages: the class and the route only ----
    {
        const { context, page } = await visitor()
        await page.goto(`${origin}/login?email=${encodeURIComponent(EMAIL)}&redirectTo=${encodeURIComponent(`/users/${ID}`)}#${FRAGMENT}`)
        check(await sdkReady(page), '4. the Sentry chunk loads on /login, signed out')
        await page.fill('input[name="email"]', EMAIL)
        await page.fill('input[name="password"]', PASSWORD)
        await userInStorage(page)
        const before = ingest.seen.length
        await breakLinks(page)
        await page.locator('a[href="/sign-up"]').first().click()
        await sleep(300)
        await mend(page)
        await raise(page, PLANTED_MESSAGE)
        await raise(page, LOOKALIKE, 'TypeError')
        await raise(page, PROBES[0].message, 'TypeError')
        const events = await arrived(before, 4)
        check(events.length === 4 && events.every((event) => classOnly(event) && event.request?.url === `${origin}/login`) &&
            events.map((event) => lastException(event)?.type).sort().join() === 'Error,TypeError,TypeError,TypeError',
        "4. /login with a member's email and password typed: the bundle's TypeError, a planted message, an engine shape and PTAK's probe each arrive as the class and /login only, no frame or mechanism",
        events.map((event) => [event.request, event.exception]))
        check(events.every((event) => event.release === commit && event.environment === 'local'), '4. /login: each event has the release and the environment',
            events.map((event) => [event.release, event.environment]))
        await context.close()
    }
    for (const [path, signedIn, fill] of [
        ['/sign-up', false, async (page) => {
            await page.fill('input[name="fullName"]', MEMBER)
            await page.fill('input[name="email"]', EMAIL)
        }],
        ['/forgot-password', false, async (page) => page.fill('input[type="email"]', EMAIL).catch(() => undefined)],
        ['/users', true, async (page) => page.fill('input[placeholder="Search users..."]', `${MEMBER} ${EMAIL}`)],
        ['/dashboard', true, async () => undefined],
    ]) {
        const { context, page } = await visitor({ signedIn })
        await page.goto(`${origin}${path}?q=${QUERY}#${FRAGMENT}`)
        const loaded = await sdkReady(page)
        let typed = true
        await fill(page).catch(() => (typed = false))
        const before = ingest.seen.length
        await raise(page, PLANTED_MESSAGE)
        await raise(page, LOOKALIKE, 'TypeError')
        const events = await arrived(before, 2)
        check(loaded && typed && events.length === 2 && events.every((event) => classOnly(event) && event.request?.url === `${origin}${path}`),
            `4. ${path}${signedIn ? ', signed in' : ''}, a member's data typed or shown: the class and ${path} only, no query`,
            { loaded, typed, events: events.map((event) => [event.request, event.exception]) })
        await context.close()
    }

    // ---- 5. a first page that sends nothing ----
    {
        const { context, page, errors } = await visitor({ signedIn: true })
        await page.goto(`${origin}/nowhere-${ID}`)
        await hydrated(page)
        await sleep(1_500)
        const loaded = await sentryLoaded(page)
        const before = ingest.seen.length
        const sent = tunnelled.length
        await raise(page, PLANTED_MESSAGE)
        await sleep(2_500)
        await Promise.all(pending)
        check(!loaded && errors.includes(PLANTED_MESSAGE) && ingest.seen.length === before && tunnelled.length === sent,
            '5. a missing page opened directly, signed in: no Sentry chunk, the error raised, 0 events', { loaded, errors: errors.length })
        await context.close()
    }

    // ---- 6. the tunnel: forged envelopes ----
    await Promise.all(pending)
    real = tunnelled.find((request) => request.method === 'POST' && eventsIn([request])[0]?.request?.url === `${origin}/dashboard/content/videos`)?.body
    check(real !== undefined, '6. a real envelope from the browser to replay')
    const replayed = (header, payload) => {
        const envelope = parseEnvelope(real ?? '{}')
        const item = envelope.items.find((it) => it.header.type === 'event')
        return [JSON.stringify({ ...envelope.header, ...header }), JSON.stringify({ type: 'event' }), payload ?? item?.payload ?? '{}'].join('\n')
    }
    const VISITOR_HEADERS = { Cookie: `sb-supabase-auth-token=${signedInCookie}; ec_marker=${COOKIE}`, 'X-Forwarded-For': '203.0.113.9',
        Referer: `${origin}/users/${ID}?q=${QUERY}`, 'User-Agent': `Mozilla/5.0 ${MEMBER}`, Authorization: `Bearer ${COOKIE}` }
    const post = (body, headers = {}) => fetch(`${origin}/errors`, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=UTF-8', ...headers }, body, keepalive: false })
    {
        const before = ingest.seen.length
        const answer = await post(replayed({}), VISITOR_HEADERS)
        const forwardedHeaders = Object.keys(ingest.seen.at(-1)?.headers ?? {}).sort()
        check(answer.status === 200 && ingest.seen.length === before + 1 && decoy.seen.length === 0,
            '6. the browser\'s own envelope, replayed: forwarded once, to the stage\'s DSN host only', answer.status)
        check(forwardedHeaders.every((name) => ['accept', 'accept-encoding', 'accept-language', 'cf-worker', 'connection', 'content-length', 'content-type', 'host', 'sec-fetch-mode', 'user-agent'].includes(name)) &&
            !/marker|standin|203\.0\.113/i.test(JSON.stringify(ingest.seen.at(-1)?.headers ?? {})),
        "6. sent with the Supabase session cookie, a planted cookie, an address, a referrer, a user agent and an authorization: none of the visitor's headers is forwarded",
        ingest.seen.at(-1)?.headers)
        const forged = [
            ['another host', `http://${KEY}@${decoy.host}/${PROJECT}`],
            ['another key', `http://${OTHER_KEY}@${ingest.host}/${PROJECT}`],
            ['another project', `http://${KEY}@${ingest.host}/9999`],
            ["Sentry's host", `https://${KEY}@o1.ingest.us.sentry.io/${PROJECT}`],
            ['a host outside Sentry', `https://${KEY}@sentry.example.com/${PROJECT}`],
        ]
        const out = egress.length
        const statuses = []
        for (const [, dsn] of forged) statuses.push((await post(replayed({ dsn }))).status)
        statuses.push((await post(replayed({ dsn: undefined }))).status)
        check(statuses.every((status) => status === 400) && ingest.seen.length === before + 1 && decoy.seen.length === 0 && egress.length === out,
            `6. an envelope for ${forged.map(([name]) => name).join(', ')}, or none, is 400 and calls nothing`, { statuses, egress: egress.slice(out), decoy: decoy.seen.length })
        const event = JSON.parse(parseEnvelope(real ?? '{}').items.find((it) => it.header.type === 'event')?.payload ?? '{}')
        const after = ingest.seen.length
        const dropped = [
            replayed({}, JSON.stringify({ ...event, sdk: { ...event.sdk, settings: { infer_ip: 'auto' } } })),
            replayed({}, JSON.stringify({ ...event, request: { url: `${origin}/nowhere-${ID}` } })),
            replayed({}, JSON.stringify({ ...event, request: { url: `${origin}/api/health` } })),
            replayed({}, JSON.stringify({ ...event, request: { url: `${origin}/?q=${QUERY}` } })),
            [JSON.stringify({ dsn: DSN }), JSON.stringify({ type: 'session' }), '{}'].join('\n'),
        ]
        const droppedStatuses = []
        for (const body of dropped) droppedStatuses.push((await post(body)).status)
        check(droppedStatuses.every((status) => status === 200) && ingest.seen.length === after,
            '6. an event asking for infer_ip auto, one from a missing page, one from /api/health, one from / (it only redirects), and a session item alone: 200, nothing forwarded', droppedStatuses)
        // Planted text in every field of a forged event: rebuilt on the Worker.
        const everyField = (url) => JSON.stringify({
            ...event,
            user: { email: EMAIL, ip_address: '203.0.113.9', username: MEMBER },
            breadcrumbs: [{ message: FORM }],
            extra: { form: FORM },
            contexts: { member: { name: MEMBER } },
            tags: { app: 'ec-web', member: MEMBER },
            transaction: `/users/${ID}?q=${QUERY}`,
            message: PLANTED_MESSAGE,
            request: { url, cookies: { a: COOKIE }, headers: { Cookie: COOKIE } },
            exception: { values: [{ type: MEMBER, value: PLANTED_MESSAGE, mechanism: { type: 'auto.browser.global_handlers.onerror' },
                stacktrace: { frames: [{ filename: `${origin}/users/${ID}?q=${QUERY}`, function: MEMBER, vars: { email: EMAIL }, context_line: FORM, lineno: 1, colno: 1 }] } }] },
        })
        for (const [where, url, pattern, member] of [
            ['/dashboard/content/videos', `${origin}/dashboard/content/videos?q=${QUERY}#${FRAGMENT}`, `${origin}/dashboard/content/videos`, false],
            ['/users/<id>', `${origin}/users/${ID}?q=${QUERY}`, `${origin}/users/:id`, true],
        ]) {
            const at = ingest.seen.length
            await post(replayed({ trace: { user: EMAIL } }, everyField(url)), VISITOR_HEADERS)
            const [forwarded] = eventsIn(ingest.seen.slice(at))
            check(forwarded !== undefined && !/marker|example\.invalid|203\.0\.113/i.test(JSON.stringify(ingest.seen.slice(at))) && shown(forwarded) === 'Error: Error' &&
                forwarded.request?.url === pattern && (!member || classOnly(forwarded)),
            `6. a forged event from ${where} with planted text in every field: the Worker rebuilds it${member ? ' to the class and route only' : ''}, and none of it is forwarded`,
            ingest.seen.slice(at).map((seen) => seen.body))
        }
        for (const probe of PROBES) {
            const at = ingest.seen.length
            await post(replayed({}, JSON.stringify({ ...event, exception: { values: [{ type: probe.type, value: probe.message }] } })))
            const [sent] = eventsIn(ingest.seen.slice(at))
            const text = JSON.stringify(ingest.seen.slice(at))
            check(shown(sent) === probe.leaves && !PROBE_TEXT.some((part) => text.includes(part)), `6. forged, PTAK's probe, ${probe.name}: forwarded as "${probe.leaves}", nothing of the URL`, lastException(sent))
        }
        for (const probe of NAMED) {
            const at = ingest.seen.length
            const answer = await post(replayed({ sdk: { name: 'sentry.javascript.markerperson', version: '203.0.113' } }, JSON.stringify({
                ...event,
                release: '2030113900',
                environment: 'production',
                sdk: { name: 'sentry.javascript.markerperson', version: '203.0.113', settings: { infer_ip: 'never' } },
                exception: { values: [{ type: 'Error', value: 'private', stacktrace: { frames: [
                    { filename: builtFile, function: probe.fn, module: probe.fn, vars: { ip: '203.0.113.9', email: EMAIL },
                        context_line: `const ip = "203.0.113.9"; // ${probe.fn}`, pre_context: [probe.fn], post_context: [probe.fn], lineno: 3, colno: 4 },
                    { filename: `${origin}/assets/a203.0.113.9-abcdefgh.js`, abs_path: `${origin}/assets/marker.named-abcdefgh.js`, function: probe.fn, lineno: 1, colno: 1 },
                ] } }] },
            })))
            const [forwarded] = eventsIn(ingest.seen.slice(at))
            const text = JSON.stringify(ingest.seen.slice(at))
            const frames = framesIn(forwarded ? [forwarded] : [])
            check(answer.status === 200 && forwarded !== undefined && forwarded.release === commit && forwarded.environment === 'local' &&
                JSON.stringify(forwarded.sdk) === '{"settings":{"infer_ip":"never"}}' && frames.length === 2 && frames[0]?.filename === builtFile &&
                frames[1]?.filename === `${origin}/:other` && frames[1]?.abs_path === `${origin}/:other` &&
                frames.every((frame) => Object.keys(frame).every((key) => FRAME_KEYS.has(key))) && !NAMED_TEXT.some((part) => text.includes(part)) && !/marker|2030113900/i.test(text),
            `6. forged, along-195's probe, a frame function named with ${probe.name}, with variables, context lines, a module, forged file names, SDK and release: the built file kept, the forged ones /:other, the stage's release, none of the rest forwarded`,
            ingest.seen.slice(at).map((seen) => seen.body))
        }
        {
            const at = ingest.seen.length
            await post(replayed({}, JSON.stringify({ ...event, exception: { values: [{ type: 'TypeError', value: DYNAMIC_IMPORT,
                mechanism: { type: 'marker.person', handled: false },
                stacktrace: { frames: [{ filename: `${origin}/assets/123-456-789.js`, abs_path: `${origin}/assets/12-345-678-x.js`, function: 'f', lineno: 1, colno: 1 }] } }] } })))
            const text = JSON.stringify(ingest.seen.slice(at))
            check(ingest.seen.length === at + 1 && !PROBE_TEXT.some((part) => text.includes(part)) && !/marker/i.test(text),
                '6. forged, a frame file /assets/123-456-789.js and a mechanism named marker.person: neither is forwarded', ingest.seen.slice(at).map((seen) => seen.body))
        }
        const limits = [
            (await fetch(`${origin}/errors`, { keepalive: false })).status,
            (await post(real ?? '', { 'Content-Encoding': 'gzip' })).status,
            (await post('x'.repeat(70_000))).status,
        ]
        check(limits.join() === '405,415,413', '6. GET 405, a compressed body 415, an oversized one 413', limits)
    }

    // ---- 7. privacy signals: reported, not asserted ----
    for (const [signal, init] of [
        ['Global Privacy Control', () => Object.defineProperty(Navigator.prototype, 'globalPrivacyControl', { get: () => true })],
        ['Do Not Track', () => Object.defineProperty(Navigator.prototype, 'doNotTrack', { get: () => '1' })],
    ]) {
        const { context, page } = await visitor({ init })
        await page.goto(`${origin}/login`)
        await sdkReady(page)
        const before = ingest.seen.length
        await raise(page, PLANTED_MESSAGE)
        const events = await arrived(before, 1)
        console.log(`INFO 7. ${signal}: ${events.length} event(s) sent (browser errors stay on under it; docs/browser-errors.md)`)
        await context.close()
    }

    // ---- 8. /ingest and /errors side by side, one policy ----
    {
        const { context, page } = await visitor()
        const fromPosthog = posthog.length
        await page.goto(`${origin}/login`)
        const loaded = await sdkReady(page)
        const viewed = await until(() => posthog.slice(fromPosthog).some((sent) => sent.body.includes('$pageview')), 20_000)
        const before = ingest.seen.length
        await raise(page, PLANTED_MESSAGE)
        const events = await arrived(before, 1)
        await sleep(4_000)
        const posted = posthog.slice(fromPosthog)
        check(loaded && viewed && events.length === 1 && events[0]?.request?.url === `${origin}/login` &&
            posted.every((sent) => !/sentry|x-sentry-envelope|"exception":\{"values"/i.test(sent.body) && !/marker|example\.invalid/i.test(sent.body)) &&
            ingest.seen.every((seen) => !seen.body.includes('$pageview')),
        "8. with PostHog in the build: the page view reaches the PostHog stand-in through /ingest, the error the Sentry stand-in through /errors, and neither carries the other's",
        { loaded, viewed, events: events.length, posthog: posted.map((sent) => sent.url) })
        await context.close()
    }
    const policy = async () => {
        const csp = (await fetch(`${origin}/login`, { keepalive: false })).headers.get('Content-Security-Policy')
        return csp?.replace(/'nonce-[a-f0-9]{32}'/, "'nonce-RESPONSE'") ?? null
    }
    const withDsn = await policy()

    // ---- 9. no DSN: no Sentry code, no request ----
    await worker.dispose()
    ;({ worker, origin } = await startWorker({}))
    console.log(`INFO 9. Worker without a DSN at ${origin}`)
    const withoutDsn = await policy()
    check(withDsn !== null && withDsn === withoutDsn, '8. the page\'s policy is one string with and without a DSN', { withDsn, withoutDsn })
    for (const signedIn of [false, true]) {
        const { context, page, errors } = await visitor({ signedIn })
        const path = signedIn ? '/dashboard/content/videos' : '/login'
        await page.goto(`${origin}${path}`)
        await hydrated(page)
        await sleep(2_000)
        const loaded = await sentryLoaded(page)
        const before = ingest.seen.length
        const sent = tunnelled.length
        await raise(page, PLANTED_MESSAGE)
        await sleep(2_500)
        await Promise.all(pending)
        const tunnel = [(await post(real ?? '')).status, (await fetch(`${origin}/errors`, { keepalive: false })).status]
        check(!loaded && errors.includes(PLANTED_MESSAGE) && ingest.seen.length === before && tunnelled.length === sent && tunnel.join() === '404,404',
            `9. no DSN, ${path}: no Sentry chunk, the error raised, 0 requests, /errors 404`, { loaded, sent: tunnelled.length - sent, tunnel })
        await context.close()
    }

    // ---- every request the browser and the Worker made ----
    await Promise.all(pending)
    const everything = JSON.stringify([...tunnelled, ...ingest.seen, ...decoy.seen, ...posthog]).toLowerCase()
    const needles = [['member name', MEMBER], ['email', EMAIL], ['query', QUERY], ['fragment', FRAGMENT], ['cookie', COOKIE], ['id in the path', ID],
        ['form text', FORM], ['password', PASSWORD], ['session cookie', signedInCookie], ['session token', 'standin-access'], ['fake user', 'marker-user'],
        ...PROBE_TEXT.map((text) => ['PTAK probe', text]), ...NAMED_TEXT.map((text) => ['function name', text])]
    const leaks = needles.filter(([, value]) => everything.includes(value.toLowerCase())).map(([what, value]) => `${what} (${value})`)
    check(tunnelled.length > 0 && ingest.seen.length > 0 && leaks.length === 0,
        `all: ${tunnelled.length} browser requests to /errors, ${ingest.seen.length} stand-in Sentry requests and ${posthog.length} PostHog stand-in requests: no member name, email, query, fragment, cookie, id in the path, form text, password, session or function name in any body, URL or header`, leaks)
    check(tunnelled.every(({ headers }) => !('cookie' in headers) && /^(?:http:\/\/127\.0\.0\.1:\d+\/)?$/.test(String(headers.referer ?? ''))) &&
        ingest.seen.every(({ headers }) => !('cookie' in headers)),
    'all: no cookie header from the browser or the Worker, the Supabase session included; the referrer is the origin at most', tunnelled.map(({ headers }) => [headers.cookie, headers.referer]))
    check(eventsIn(tunnelled).length > 0 && eventsIn(tunnelled).every((event) => event.sdk?.settings?.infer_ip === 'never'), 'all: every event the browser sent says infer_ip "never"')
    {
        const frames = framesIn([...eventsIn(tunnelled), ...eventsIn(ingest.seen)])
        check(frames.length > 0 && frames.every((frame) => Object.keys(frame).every((key) => FRAME_KEYS.has(key))),
            `all: ${frames.length} frames the browser sent or the Worker forwarded: only file, line, column and in-app, never a function name`,
            frames.filter((frame) => Object.keys(frame).some((key) => !FRAME_KEYS.has(key))).slice(0, 3))
    }
    const hosts = [...new Set(egress.map((line) => new URL(line.split(' ')[1] ?? '').host))]
    check(hosts.every((host) => host === ingest.host || host === 'posthog.invalid') && decoy.seen.length === 0,
        `all: the Worker called the stand-ins only (${hosts.join(', ') || 'nothing'}); the decoy got 0`, egress.filter((line) => !line.includes(ingest.host)).slice(0, 5))
    check(!refused.some((at) => /sentry\.io|ingest\.|posthog\.com/.test(at)), `all: the browser asked no other host for Sentry or PostHog (refused: ${[...new Set(refused)].join(', ') || 'none'})`)
} catch (error) {
    failures++
    console.log(`FAIL the run stopped: ${String(error?.stack ?? error).split('\n').slice(0, 3).join(' | ')}`)
} finally {
    await browser.close().catch(() => undefined)
    await worker.dispose().catch(() => undefined)
    ingest.server.close()
    decoy.server.close()
    if (!process.env.SENTRY_CHECK_KEEP) rmSync(work, { recursive: true, force: true })
    else console.log(`INFO kept ${work}`)
}

function fail(message) {
    check(false, message)
}

console.log(`\n${passed} passed, ${failures} failed`)
if (failures > 0) process.exitCode = 1
else console.log('PASS browser errors follow the rule')
