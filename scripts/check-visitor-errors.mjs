/* global URL, Response, Buffer, document */
// A visitor never receives an error's own text (docs/visitor-errors.md; no unit tests: Jesse, 2026-10-09).
// Ported from jessewalberg.com #134. Faults are planted in a throwaway copy of this working tree (never in the tree
// itself), the copy is built for the preview stage with Supabase at supabase.invalid, and the built Worker runs in
// local workerd. Supabase, Cloudflare Stream and Stripe are answered inside this process at .invalid hosts (the
// copy's build is pointed there); every other outbound request is refused, and Chromium reaches only the Worker.
// Each fault carries random markers: a 40-character token per slot (message, cause, own property, computed name),
// an `.invalid` email and an `.invalid` URL with a query. Every byte of every answer (headers, bodies, inline
// scripts), the page's visible text before and after any "Show Error" toggle, and the browser console are searched.
//
// Run: bun scripts/check-visitor-errors.mjs, with TMPDIR on a disk path (on the HP, /var/tmp/..., never /tmp).
// Ports are free ports (0). VISITOR_ERRORS_SNAPSHOT=<dir> writes normalized answers of pages where nothing fails,
// to compare two commits byte for byte. VISITOR_ERRORS_REMOVE=adapter|wrapper|middleware|page removes that part of
// the rule from the copy, to show the check catches it (it must then fail).
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
    copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs'
import { request as httpRequest } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const require = createRequire(resolve(root, 'package.json'))
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const wrangler = require('wrangler')
const { chromium } = require('@playwright/test')

const failures = []
const fail = (message) => {
    failures.push(message)
    console.log(`FAIL ${message}`)
}

const token = () => randomBytes(20).toString('hex')
const slots = ['message', 'cause', 'property', 'name']
const tokens = Object.fromEntries(slots.map((slot) => [slot, token()]))
const email = 'visitor@example.invalid'
const carried = (slot) => `${slot} ${email} https://example.invalid/r?token=${tokens[slot]} ${tokens[slot]}`
const needles = [...slots.map((slot) => [slot, tokens[slot]]), ['email', email], ['example.invalid', 'example.invalid']]
const found = (text) => needles.filter(([, needle]) => text.includes(needle)).map(([key]) => key)

const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? files(path) : [path]
})
const sources = (dir) => files(dir).filter((path) => /\.(ts|tsx)$/.test(path))

// ---- 1. Static: messages an answer may carry are written in the code ----
// shown() marks an error whose message is answered (src/lib/shown-error.ts): its message is a string literal. The
// one exception is handleSupabaseError, whose message comes from formatErrorMessage's fixed table (checked in 2).
let marked = 0
for (const file of sources(join(root, 'src'))) {
    const text = readFileSync(file, 'utf8')
    const name = relative(root, file)
    if (name === join('src', 'lib', 'shown-error.ts')) continue
    for (const call of text.matchAll(/\bshown\(\s*([\s\S]{0,160})/g)) {
        marked++
        const literal = /^new [A-Za-z]+\(\s*'[^'\\`$]*'/.test(call[1])
        const table = name === join('src', 'lib', 'shared', 'utils', 'supabase-errors.ts') && call[1].startsWith('buildSupabaseError(')
        if (!literal && !table) fail(`${name}: shown(${call[1].split('\n')[0]}…) is not a fixed message`)
    }
}
console.log(`INFO ${marked} shown(...) calls checked: each marks a fixed message`)
// No answer the server builds carries a caught error's message: in the server's handlers a `.message` is only
// tested (`.includes(…)`), carried into a thrown Error (never answered: shownText answers only shown() errors),
// or read from handleSupabaseError's fixed text. The Stream webhook keeps the error's message for its own
// webhook_logs row, which is stored, never answered (its answer is fixed text).
const STORED = ['src/server/webhooks/cloudflare.ts: const errorMessage = error instanceof Error ? error.message : \'Unknown error\'']
let messageReads = 0
for (const file of [...sources(join(root, 'src/server')), ...sources(join(root, 'src/routes/api'))]) {
    const name = relative(root, file)
    if (/observability\.ts$|call-sites\.ts$/.test(name)) continue
    readFileSync(file, 'utf8').split('\n').forEach((line, index) => {
        if (!/\b\w+\??\.message\b/.test(line) || line.trim().startsWith('//') || line.trim().startsWith('*')) return
        messageReads++
        if (STORED.includes(`${name.split('\\').join('/')}: ${line.trim()}`)) return
        if (!/\.message\??\.includes\(|throw new Error\(|handleSupabaseError\(error\)\.message/.test(line))
            fail(`${name}:${index + 1}: an answer may carry an error's message: ${line.trim().slice(0, 120)}`)
    })
}
console.log(`INFO ${messageReads} .message reads in the server's handlers checked`)

// ---- 2. The shared Supabase error formatter: fixed text for any error, in development too ----
{
    const { handleSupabaseError } = await import(join(root, 'src/lib/shared/utils/supabase-errors.ts'))
    const environment = process.env.NODE_ENV
    const quiet = console.error
    console.error = () => {}
    try {
        for (const mode of ['production', 'development']) {
            process.env.NODE_ENV = mode
            for (const [label, error] of [
                ['an Error', new Error(carried('message'))],
                ['an auth error', Object.assign(new Error(carried('message')), { name: 'AuthError' })],
                ['a PostgREST error', { code: 'XX000', message: carried('message'), details: carried('property'), hint: carried('cause') }],
                ['a network error', new Error(`fetch failed ${carried('message')}`)],
            ]) {
                const hits = found(handleSupabaseError(error).message)
                if (hits.length) fail(`handleSupabaseError(${label}), ${mode}: LEAK ${hits.join('; ')} in its message`)
                else console.log(`PASS handleSupabaseError(${label}), ${mode}: fixed message`)
            }
        }
    } finally {
        console.error = quiet
        // Assigning undefined would store the string "undefined", and the build below would then bundle React's
        // development renderer (whose error template carries the message).
        if (environment === undefined) delete process.env.NODE_ENV
        else process.env.NODE_ENV = environment
    }
}

// ---- 3. The throwaway copy, with planted faults ----
const work = mkdtempSync(join(tmpdir(), 'visitor-errors-'))
const app = join(work, 'app')
const listed = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8' })
if (listed.status !== 0) throw new Error('git ls-files failed')
for (const file of listed.stdout.split('\0').filter(Boolean)) {
    const from = join(root, file)
    if (!existsSync(from) || !statSync(from).isFile()) continue
    mkdirSync(dirname(join(app, file)), { recursive: true })
    copyFileSync(from, join(app, file))
}
symlinkSync(join(root, 'node_modules'), join(app, 'node_modules'), 'dir')
const plant = (file, text) => {
    mkdirSync(dirname(join(app, file)), { recursive: true })
    writeFileSync(join(app, file), text)
}
const edit = (file, from, to, what) => {
    const before = readFileSync(join(app, file), 'utf8')
    const after = before.replace(from, to)
    if (after === before) throw new Error(`Harness fault: could not ${what} in ${file}`)
    writeFileSync(join(app, file), after)
}
// The planted pages and server functions are public in the copy, so the session guard (which would ask Supabase)
// lets them through. This app has no server function of its own; a real one would be guarded.
edit('src/start.ts', `'/ingest*'`, `'/ingest*', '/visitor-fault*', '/_serverFn*'`, 'make the planted paths public')
const removal = process.env.VISITOR_ERRORS_REMOVE
if (removal === 'adapter') edit('src/start.ts', /serializationAdapters: \[visitorErrorAdapter\],/, '', 'remove the adapter')
else if (removal === 'wrapper') edit('src/router.tsx', /\n\s*guardRouteErrors\(router\)/, '\n', 'remove the route wrapper')
else if (removal === 'middleware') edit('src/start.ts', /functionMiddleware: \[visitorFailures\],/, '', 'remove the function middleware')
else if (removal === 'page') {
    edit('src/router.tsx', 'defaultErrorComponent: DefaultCatchBoundary,', '', 'remove the default error page')
    edit('src/routes/__root.tsx', 'errorComponent: DefaultCatchBoundary,', '', 'remove the root error page')
} else if (removal) throw new Error(`Unknown VISITOR_ERRORS_REMOVE=${removal}`)
if (removal) console.log(`INFO removed the ${removal} from the copy: this run must fail`)

// Server-only: createServerOnlyFn and server function bodies are compiled out of the browser bundle, so the
// markers can reach a visitor only as an answer.
plant('src/server/visitor-fault.ts', `import { createIsomorphicFn, createServerFn, createServerOnlyFn } from '@tanstack/react-start'

export const plantedError = createServerOnlyFn((where: string) => {
    class PlantedError extends Error {
        get name() {
            return 'PlantedError ${carried('name')}'
        }
    }
    const error = new PlantedError(\`\${where} failed: ${carried('message')}\`, { cause: new Error('${carried('cause')}') })
    Object.assign(error, { detail: '${carried('property')}' })
    return error
})
export const plantedServerFn = createServerFn({ method: 'GET' }).handler(() => {
    throw plantedError('server function')
})
export const plantedDataFn = createServerFn({ method: 'GET' }).handler(() => ({ ok: true, problem: plantedError('loader data') }))
export const plantedLoad = createIsomorphicFn().server(() => {
    throw plantedError('loader')
}).client(() => plantedServerFn())
export const plantedData = createIsomorphicFn()
    .server(() => ({ ok: true, problem: plantedError('loader data') }))
    .client(() => plantedDataFn())

// Failures that are not Errors: an error-like plain object and a string.
export const plantedObject = createServerOnlyFn((where: string) => ({
    message: \`\${where} failed: ${carried('message')}\`,
    name: 'PlantedFailure ${carried('name')}',
    cause: '${carried('cause')}',
    detail: '${carried('property')}',
}))
export const plantedText = createServerOnlyFn((where: string) => \`\${where} failed: ${carried('message')}\`)
export const plantedObjectFn = createServerFn({ method: 'GET' }).handler(() => {
    throw plantedObject('server function')
})
export const plantedTextFn = createServerFn({ method: 'GET' }).handler(() => {
    throw plantedText('server function')
})
export const plantedObjectLoad = createIsomorphicFn().server(() => {
    throw plantedObject('loader')
}).client(() => plantedObjectFn())
export const plantedTextLoad = createIsomorphicFn().server(() => {
    throw plantedText('loader')
}).client(() => plantedTextFn())
export const plantedRejects = createIsomorphicFn().server(async () => {
    await new Promise((_, reject) => setTimeout(() => reject(plantedObject('promise')), 20))
}).client(() => plantedObjectFn())
// Fails only during server rendering; in the browser its server function answers, so Try again recovers.
export const plantedOkFn = createServerFn({ method: 'GET' }).handler(() => ({ ok: true }))
export const plantedOnce = createIsomorphicFn().server(() => {
    throw plantedError('first load')
}).client(() => plantedOkFn())
`)
const route = (name, options, body = '<p>loaded</p>') => plant(`src/routes/visitor-fault.${name}.tsx`, `import { createFileRoute } from '@tanstack/react-router'
import * as fault from '../server/visitor-fault'

export const Route = createFileRoute('/visitor-fault/${name}')({
    ${options}
    component: () => ${body},
})
`)
route('throws', 'loader: () => fault.plantedLoad(),')
route('data', 'loader: () => fault.plantedData(),', '<p>data loaded</p>')
route('object', 'loader: () => fault.plantedObjectLoad(),')
route('text', 'loader: () => fault.plantedTextLoad(),')
route('before', 'beforeLoad: () => fault.plantedObjectLoad(),')
route('rejects', 'loader: async () => { await fault.plantedRejects() },')
route('fn-object', 'loader: () => fault.plantedObjectFn(),')
route('recovers', 'loader: () => fault.plantedOnce(),', '<p>recovered content</p>')
plant('src/routes/visitor-fault.render.tsx', `import { createFileRoute } from '@tanstack/react-router'
import { plantedError } from '../server/visitor-fault'

export const Route = createFileRoute('/visitor-fault/render')({ component: Thrower })
function Thrower(): never {
    throw plantedError('component')
}
`)
const links = ['throws', 'data', 'render', 'object', 'text', 'before', 'rejects', 'fn-object']
plant('src/routes/visitor-fault.index.tsx', `import { createFileRoute, Link } from '@tanstack/react-router'

export const Route = createFileRoute('/visitor-fault/')({
    component: () => (
        <main>
            ${links.map((name) => `<Link to="/visitor-fault/${name}">${name}</Link>`).join('{" "}\n            ')}
        </main>
    ),
})
`)
plant('src/routes/api/visitor-fault.ts', `import { createFileRoute } from '@tanstack/react-router'
import { plantedError } from '../../server/visitor-fault'

export const Route = createFileRoute('/api/visitor-fault')({
    server: { handlers: { GET: () => { throw plantedError('server route') } } },
})
`)

const commit = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).stdout.trim()
const build = spawnSync(join(app, 'node_modules/.bin/vite'), ['build'], {
    cwd: app,
    stdio: ['ignore', 'ignore', 'inherit'],
    // A non-production stage, Supabase at a reserved name, no PostHog key (vite.config.ts reads the commit with git;
    // the copy is not a checkout).
    env: { ...process.env, CLOUDFLARE_ENV: 'preview', VITE_SUPABASE_URL: 'https://supabase.invalid', VITE_POSTHOG_KEY: '', COMMIT_SHA: commit },
})
if (!files(join(app, 'dist/server')).some((f) => f.endsWith('.js') && readFileSync(f, 'utf8').includes('react-dom-server.edge.production')))
    throw new Error("Harness fault: the planted build does not bundle React's production server renderer")
if (build.status !== 0) throw new Error('Planted Worker build failed')
for (const file of files(join(app, 'dist/client'))) {
    const hits = found(readFileSync(file, 'utf8'))
    if (hits.length) throw new Error(`Harness fault: markers ${hits.join(', ')} are in the browser bundle (${relative(app, file)}); planted code must be server-only`)
}
// The vendors' hosts become reserved names in the built server code, answered below inside this process.
const dist = join(app, 'dist/server')
let hostsReplaced = 0
for (const file of files(dist).filter((f) => f.endsWith('.js'))) {
    const source = readFileSync(file, 'utf8')
    const next = source.replaceAll('https://api.cloudflare.com', 'https://stream.invalid').replaceAll('api.stripe.com', 'stripe.invalid')
        .replaceAll('https://us.i.posthog.com', 'https://posthog.invalid').replaceAll('https://us-assets.i.posthog.com', 'https://posthog-assets.invalid')
    if (next !== source) {
        writeFileSync(file, next)
        hostsReplaced++
    }
}
if (readFileSync(join(dist, 'wrangler.json'), 'utf8').includes('supabase.co') && !files(dist).some((f) => f.endsWith('.js') && readFileSync(f, 'utf8').includes('supabase.invalid')))
    throw new Error('Harness fault: the build does not point Supabase at supabase.invalid')
console.log(`INFO planted Worker built; no marker in the browser bundle; vendor hosts replaced in ${hostsReplaced} files`)

// ---- 4. In-process stand-ins: a signed-in super admin, a member, and vendors that fail with planted text ----
const USER = { id: '00000000-0000-4000-8000-000000000001', email: 'member@standin.invalid', aud: 'authenticated', role: 'authenticated' }
const STREAM_ID = 'a'.repeat(32)
const FAILED_STREAM_ID = 'b'.repeat(32)
const outbound = []
const object = (request, row) => (request.headers.get('accept') ?? '').includes('vnd.pgrst.object') ? Response.json(row) : Response.json([row])
async function standIn(request) {
    const url = new URL(request.url)
    const path = url.pathname
    if (url.host === 'supabase.invalid') {
        if (path === '/auth/v1/user') return Response.json(USER)
        if (path === '/auth/v1/logout') return Response.json({ code: 500, error_code: 'unexpected_failure', msg: carried('message') }, { status: 500 })
        if (path === '/auth/v1/signup') {
            const which = String((await request.json()).email).split('@')[0]
            const code = { exists: 'user_already_exists', weak: 'weak_password' }[which] ?? 'validation_failed'
            return Response.json({ code: 422, error_code: code, msg: carried('message') }, { status: 422 })
        }
        if (path === '/rest/v1/profiles') {
            // The dashboard's own query fails with PostgREST's planted text; the session checks succeed.
            if (url.searchParams.get('select') === 'id,created_at')
                return Response.json({ code: 'XX000', message: carried('message'), details: carried('property'), hint: carried('cause') }, { status: 400 })
            return object(request, { id: USER.id, email: USER.email, admin_role: 'super_admin', last_login_at: new Date().toISOString(),
                full_name: 'Stand-in', manual_tier: 'tier3', subscription_tier: 'tier3', stripe_customer_id: null })
        }
        if (path === '/rest/v1/subscriptions') return Response.json([])
        if (path === '/rest/v1/categories' && url.searchParams.has('discipline_id')) return Response.json([{ id: '00000000-0000-4000-8000-000000000005' }])
        if (path === '/rest/v1/videos') {
            if (url.searchParams.has('category_id')) return Response.json([{ id: '00000000-0000-4000-8000-000000000003' }])
            return object(request, { id: '00000000-0000-4000-8000-000000000002', tier_required: 'none', is_published: true, cloudflare_video_id: STREAM_ID, title: 'Stand-in' })
        }
    }
    if (url.host === 'stream.invalid') {
        const refusal = (status) => Response.json({ success: false, errors: [{ code: 10005, message: carried('message') }], messages: [], result: null }, { status })
        if (path.endsWith('/direct_upload')) return refusal(400)
        if (path.endsWith('/token')) return refusal(500)
        // A video Stream failed to process: a retry's metadata write is refused with planted text.
        if (path.endsWith(`/${FAILED_STREAM_ID}`)) {
            if (request.method === 'POST') return refusal(400)
            return Response.json({ success: true, errors: [], result: { uid: FAILED_STREAM_ID, readyToStream: false, duration: 0, status: { state: 'error', pctComplete: '0' } } })
        }
        return Response.json({ success: true, errors: [], result: { uid: STREAM_ID, readyToStream: true, duration: 5, requireSignedURLs: true, status: { state: 'ready', pctComplete: '100' } } })
    }
    if (url.host === 'stripe.invalid')
        return Response.json({ error: { type: 'invalid_request_error', message: carried('message'), param: carried('property') } }, { status: 400 })
    return undefined
}

const { workerOptions } = wrangler.unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const entry = join(dist, 'index.js')
const worker = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1',
    port: 0,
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
            outbound.push(new URL(request.url).host)
            return (await standIn(request)) ?? new Response('refused by check-visitor-errors', { status: 599 })
        },
    }],
}))

const raw = (origin, path, { method = 'GET', headers = {}, body } = {}) => new Promise((done, failed) => {
    const call = httpRequest(`${origin}${path}`, { method, headers: { accept: 'text/html', ...headers } }, (answer) => {
        const chunks = []
        answer.on('data', (chunk) => chunks.push(chunk))
        answer.on('end', () => done({ status: answer.statusCode, headers: answer.rawHeaders, body: Buffer.concat(chunks).toString() }))
    })
    call.on('error', failed)
    call.end(body)
})
const scriptPattern = /<script\b[^>]*>([\s\S]*?)<\/script>/gi
// Where in one answer each marker sits.
// What precedes a leaked marker, with every marker masked: where in the answer it sits.
const context = (text) => {
    const at = Math.min(...needles.map(([, needle]) => text.indexOf(needle)).filter((index) => index >= 0))
    let shown = text.slice(Math.max(0, at - 80), at + 20)
    for (const [key, needle] of needles) shown = shown.replaceAll(needle, `<${key}>`)
    return JSON.stringify(shown)
}
const channels = ({ headers, body, contentType }) => {
    const hits = []
    const add = (channel, text) => {
        const keys = found(text)
        if (keys.length) hits.push(`${keys.join(', ')} in ${channel} after ${context(text)}`)
    }
    add('headers', headers.join('\n'))
    if (/text\/html/.test(contentType ?? '')) {
        add('inline scripts (dehydrated state)', [...body.matchAll(scriptPattern)].map((match) => match[1]).join('\n'))
        add('markup', body.replace(scriptPattern, ''))
    } else add(contentType?.split(';')[0] || 'body', body)
    return hits
}
const table = []
const record = (where, answer, hits) => {
    table.push({ where, status: answer, hits })
    const line = `${where}: ${answer}${hits.length ? `, LEAK ${hits.join('; ')}` : ', no marker'}`
    if (hits.length) fail(line)
    else console.log(`PASS ${line}`)
}
const headerValue = (rawHeaders, name) => {
    for (let i = 0; i < rawHeaders.length; i += 2) if (rawHeaders[i].toLowerCase() === name) return rawHeaders[i + 1]
}

// Each case's status on the base (t3/log-text-out 4eddcab2d3bd, main 9807e1bd2509 plus #57): a failure keeps
// answering the status it answered before.
const statusBefore = {
    '/visitor-fault/throws': 500,
    '/visitor-fault/data': 200,
    '/visitor-fault/render': 200,
    '/visitor-fault/object': 500,
    '/visitor-fault/text': 500,
    '/visitor-fault/before': 500,
    '/visitor-fault/rejects': 500,
    '/visitor-fault/fn-object': 500,
    '/visitor-fault/recovers': 500,
    '/api/visitor-fault': 500,
    serverFn: 200,
}
const pinned = (where, key, status) => {
    if (statusBefore[key] !== status) fail(`${where}: status ${status}, before this change ${statusBefore[key]}`)
}
const fixedTitle = 'Something went wrong'
const CSRF = 'c5'.repeat(32)
const session = {
    access_token: 'standin-access', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: 'standin-refresh', user: USER,
}
const signedIn = `sb-supabase-auth-token=base64-${Buffer.from(JSON.stringify(session)).toString('base64url')}`
const admin = { 'content-type': 'application/json', accept: '*/*', 'x-csrf-token': CSRF, cookie: `csrf-token=${CSRF}; ${signedIn}` }
const mobile = { 'content-type': 'application/json', accept: '*/*', authorization: 'Bearer standin', 'x-mobile-client': '1', 'user-agent': 'EvolutionCombatives-Mobile' }
// The app's own answers (rule 4): its real handlers, with the stand-ins above failing with planted text. `status`
// is the base's; `kept` is a message the app writes in its code and keeps; `text` is this change's fixed text.
const answers = [
    { label: 'sign-up refused (validation_failed)', method: 'POST', path: '/api/auth/sign-up', headers: admin, status: 400,
        body: { fullName: 'Stand-in Person', email: 'planted@standin.invalid', password: 'Standin-Password-1' }, text: 'Unable to create account. Please try again.' },
    { label: 'sign-up refused (user_already_exists)', method: 'POST', path: '/api/auth/sign-up', headers: admin, status: 400,
        body: { fullName: 'Stand-in Person', email: 'exists@standin.invalid', password: 'Standin-Password-1' }, text: 'An account with this email already exists. Please sign in instead.' },
    { label: 'sign-up refused (weak_password)', method: 'POST', path: '/api/auth/sign-up', headers: admin, status: 400,
        body: { fullName: 'Stand-in Person', email: 'weak@standin.invalid', password: 'Standin-Password-1' }, text: 'Password is too weak. Please choose a stronger password.' },
    { label: 'logout: Supabase Auth fails', method: 'POST', path: '/api/auth/logout', headers: admin, status: 500 },
    { label: 'dashboard metrics: PostgREST fails', method: 'GET', path: '/api/dashboard/metrics', headers: admin, status: 500 },
    { label: 'upload URL: Stream refuses', method: 'POST', path: '/api/cloudflare/upload', headers: admin, status: 500, body: { action: 'getUploadUrl' } },
    { label: 'upload status: a malformed Stream id', method: 'POST', path: '/api/cloudflare/upload', headers: admin, status: 400,
        body: { action: 'checkUploadStatus', streamId: 'not-a-stream-id' }, kept: 'Invalid video ID format' },
    { label: 'admin signed URL: Stream token fails', method: 'POST', path: '/api/video/signed-url', headers: { ...admin, authorization: 'Bearer standin' },
        status: 500, body: { videoId: STREAM_ID } },
    { label: 'mobile signed URL: Stream token fails', method: 'POST', path: '/api/mobile/video/signed-url', headers: mobile, status: 500, body: { videoId: STREAM_ID },
        kept: 'Failed to generate signed video URL' },
    { label: 'mobile checkout: Stripe refuses', method: 'POST', path: '/api/mobile/subscriptions/create-checkout', headers: mobile, status: 500,
        body: { tier: 'tier1' }, kept: 'Failed to create checkout session' },
    // A deliberate message thrown inside a service's own wrap (retryProcessing) reaches the admin's toast; Stream's
    // planted text on the same path does not.
    { label: 'retry a video Stream already finished', method: 'POST', path: '/api/cloudflare/upload', headers: admin, status: 500,
        body: { action: 'retryProcessing', videoId: STREAM_ID }, text: 'Video is already processed successfully' },
    { label: 'retry, Stream refuses with planted text', method: 'POST', path: '/api/cloudflare/upload', headers: admin, status: 500,
        body: { action: 'retryProcessing', videoId: FAILED_STREAM_ID } },
    { label: 'discipline delete with categories', method: 'DELETE', path: '/api/content/disciplines/00000000-0000-4000-8000-000000000006', headers: admin,
        status: 500, kept: 'Cannot delete discipline with existing categories. Please remove all categories first.' },
    { label: 'category delete with videos', method: 'DELETE', path: '/api/content/categories/00000000-0000-4000-8000-000000000004', headers: admin,
        status: 500, kept: 'Cannot delete category with existing videos. Please move or delete all videos first.' },
    { label: 'a change without a CSRF token', method: 'POST', path: '/api/content/categories', headers: { ...admin, 'x-csrf-token': '' }, status: 403,
        body: { name: 'x' }, kept: 'CSRF token validation failed' },
]

let browser
try {
    const origin = (await worker.ready).origin

    // (k) the app's own answers.
    for (const { label, method, path, headers, body, status, kept, text } of answers) {
        const answer = await raw(origin, path, { method, headers, body: body ? JSON.stringify(body) : undefined })
        const where = `(k) ${label}: ${method} ${path}`
        if (answer.status !== status) fail(`${where}: status ${answer.status}, before this change ${status}`)
        record(where, answer.status, channels({ ...answer, contentType: headerValue(answer.headers, 'content-type') }))
        for (const expected of [kept, text].filter(Boolean))
            if (!answer.body.includes(JSON.stringify(expected).slice(1, -1))) fail(`${where}: the answer lacks "${expected}": ${answer.body.slice(0, 200)}`)
    }

    // (a) loader throws during server rendering; (a') an Error inside loader data; (e) a component throws while
    // rendering; (d) a server route throws; (f)-(j) failures that are not Errors.
    for (const [label, path] of [
        ['(a) loader throws, server render', '/visitor-fault/throws'],
        ["(a') Error in loader data, server render", '/visitor-fault/data'],
        ['(e) component throws, server render', '/visitor-fault/render'],
        ['(d) server route throws', '/api/visitor-fault'],
        ['(f) loader throws a plain object, server render', '/visitor-fault/object'],
        ['(g) loader throws a string, server render', '/visitor-fault/text'],
        ['(h) beforeLoad throws a plain object, server render', '/visitor-fault/before'],
        ["(i) loader's promise rejects with a plain object", '/visitor-fault/rejects'],
        ['(j) server function throws a plain object, server render', '/visitor-fault/fn-object'],
    ]) {
        const answer = await raw(origin, path, { headers: path.startsWith('/api/') ? { accept: '*/*' } : {} })
        pinned(`${label} GET ${path}`, path, answer.status)
        record(`${label} GET ${path}`, answer.status, channels({ ...answer, contentType: headerValue(answer.headers, 'content-type') }))
    }

    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
    const context = await browser.newContext()
    // The browser reaches the local Worker and nothing else (not even its analytics proxy).
    await context.route('**/*', (call) => {
        const url = new URL(call.request().url())
        return url.origin === origin && !url.pathname.startsWith('/ingest') ? call.continue() : call.abort()
    })
    // `errorPage`: the route fails, so the error page must show. An Error inside loader data does not fail the route.
    const open = async (label, path, via, errorPage = true) => {
        const page = await context.newPage()
        const pending = []
        const answered = []
        const consoleLines = []
        let serverFnCall
        page.on('console', (message) => {
            if (message.type() === 'error' || message.type() === 'warning') consoleLines.push(`${message.type()}: ${message.text()}`)
        })
        page.on('pageerror', (error) => consoleLines.push(`pageerror: ${error.message}`))
        page.on('request', (call) => {
            if (!call.url().includes('/_serverFn/') || serverFnCall) return
            serverFnCall = { url: call.url(), method: call.method(), body: call.postData() ?? undefined, headers: call.allHeaders() }
            pending.push(serverFnCall.headers)
        })
        page.on('response', (response) => pending.push((async () => {
            const headers = await response.allHeaders()
            const body = await response.body().catch(() => Buffer.alloc(0))
            answered.push({ url: response.url().slice(origin.length), status: response.status(), headers: Object.entries(headers).flat(),
                body: body.toString(), contentType: headers['content-type'] })
        })()))
        if (via) {
            await page.goto(`${origin}${via}`, { waitUntil: 'networkidle' })
            await Promise.all(pending)
            answered.length = 0
            consoleLines.length = 0
            await page.click(`a[href="${path}"]`)
            // A client navigation follows; on a loaded host networkidle can come before the router has moved.
            await page.waitForURL((u) => new URL(u).pathname === path, { timeout: 5000 }).catch(() => {})
        } else await page.goto(`${origin}${path}`)
        await page.waitForLoadState('networkidle')
        await page.waitForTimeout(500)
        await Promise.all(pending)
        const how = via ? 'client navigation' : 'browser'
        for (const answer of answered) {
            record(`${label}, ${how}: ${answer.url}`, answer.status, channels(answer))
            if (answer.url === path) pinned(`${label}, ${how}: ${answer.url}`, path, answer.status)
            else if (answer.url.startsWith('/_serverFn/')) pinned(`${label}, ${how}: ${answer.url}`, 'serverFn', answer.status)
        }
        const visible = await page.locator('body').innerText()
        record(`${label}, ${how}: visible text`, 'page', found(visible))
        const toggle = page.getByRole('button', { name: 'Show Error' })
        if (await toggle.count()) {
            fail(`${label}, ${how}: the page offers a "Show Error" control`)
            await toggle.first().click()
            record(`${label}, ${how}: text after "Show Error"`, 'page', found(await page.locator('body').innerText()))
        }
        record(`${label}, ${how}: console`, 'browser', found(consoleLines.join('\n')))
        if (errorPage) {
            if (!visible.includes(fixedTitle)) fail(`${label}, ${how}: "${fixedTitle}" is not shown`)
            const retry = page.getByRole('button', { name: 'Try again' })
            if (!(await retry.count())) fail(`${label}, ${how}: no "Try again" control`)
            else {
                // The retry reloads the route; its answers are searched too.
                answered.length = 0
                await retry.click()
                await page.waitForLoadState('networkidle')
                await page.waitForTimeout(500)
                await Promise.all(pending)
                for (const answer of answered) record(`${label}, ${how}, Try again: ${answer.url}`, answer.status, channels(answer))
                const after = await page.locator('body').innerText()
                record(`${label}, ${how}, Try again: visible text`, 'page', found(after))
                if (!after.includes(fixedTitle)) fail(`${label}, ${how}: after Try again, no error page`)
            }
            // Back home leaves the failing page for the home route (`/`, which sends a signed-out visitor on to sign in).
            const back = page.getByRole('link', { name: 'Back home' })
            if (await back.count()) {
                await back.first().click()
                // A client navigation follows (`/` redirects on to /dashboard): wait, bounded, for the URL to leave
                // the failing route and the error page to go; the check below still fails a Back home that stays.
                await page.waitForURL((u) => new URL(u).pathname !== path, { timeout: 5000 }).catch(() => {})
                await page.waitForFunction((title) => !document.body.innerText.includes(title), fixedTitle, { timeout: 5000 })
                    .catch(() => {})
                await page.waitForLoadState('networkidle')
                await page.waitForTimeout(300)
                const home = await page.locator('body').innerText()
                if (new URL(page.url()).pathname === path || home.includes(fixedTitle))
                    fail(`${label}, ${how}: Back home did not leave the error page (${new URL(page.url()).pathname})`)
            } else fail(`${label}, ${how}: no "Back home" link`)
        } else if (visible.includes(fixedTitle)) fail(`${label}, ${how}: a page that loaded shows the error page`)
        if (consoleLines.length) console.log(`INFO ${label}, ${how}: console ${JSON.stringify([...new Set(consoleLines.map((l) => l.slice(0, 200)))])}`)
        await page.close()
        return { consoleLines, serverFnCall }
    }

    const loaded = await open('(a) loader throws', '/visitor-fault/throws')
    // Chromium reports the document's own 500 (meant to stay 500), and the router and the error page log the
    // route's error, which the browser holds only as the fixed Error. Anything else (a hydration error, an uncaught
    // exception) means the error page did not hydrate cleanly.
    const appErrors = loaded.consoleLines.filter((line) => !line.startsWith('warning') &&
        !line.startsWith('error: Failed to load resource: the server responded with a status of 500') &&
        !line.startsWith(`error: DefaultCatchBoundary error: Error: ${fixedTitle}`) &&
        // React's report of what an error boundary caught (react-dom's default onCaughtError).
        !line.startsWith(`error: Error: ${fixedTitle}\n`))
    if (appErrors.length) fail(`(a) loader throws: the error page hydrates with a console error: ${JSON.stringify(appErrors.map((l) => l.split('\n')[0]))}`)
    await open("(a') Error in loader data", '/visitor-fault/data', '', false)
    await open('(e) component throws', '/visitor-fault/render')
    // (b) the same routes reached by client navigation: the loader calls its server function over HTTP.
    const navigated = await open('(b) loader throws', '/visitor-fault/throws', '/visitor-fault')
    await open('(b) Error in loader data', '/visitor-fault/data', '/visitor-fault', false)
    await open('(b) component throws', '/visitor-fault/render', '/visitor-fault')
    const replays = [['(c) server function', navigated]]
    for (const [label, path, replay] of [
        ['(f) loader throws a plain object', '/visitor-fault/object', true],
        ['(g) loader throws a string', '/visitor-fault/text', true],
        ['(h) beforeLoad throws a plain object', '/visitor-fault/before'],
        ["(i) loader's promise rejects with a plain object", '/visitor-fault/rejects'],
        ['(j) server function throws a plain object', '/visitor-fault/fn-object', true],
    ]) {
        await open(label, path)
        const by = await open(label, path, '/visitor-fault')
        if (replay) replays.push([`${label}: its server function`, by])
    }
    // Try again recovers once the failure clears: this route fails only during server rendering.
    {
        const page = await context.newPage()
        const answer = await page.goto(`${origin}/visitor-fault/recovers`)
        pinned('Try again recovers: GET /visitor-fault/recovers', '/visitor-fault/recovers', answer.status())
        await page.waitForLoadState('networkidle')
        const before = await page.locator('body').innerText()
        const retry = page.getByRole('button', { name: 'Try again' })
        if (await retry.count()) await retry.click()
        // The route reloads in place (no URL change): wait, bounded, for its content; the check below still fails.
        await page.waitForFunction(() => document.body.innerText.includes('recovered content'), undefined, { timeout: 5000 })
            .catch(() => {})
        await page.waitForLoadState('networkidle')
        await page.waitForTimeout(500)
        const after = await page.locator('body').innerText()
        if (!before.includes(fixedTitle) || !after.includes('recovered content'))
            fail(`Try again recovers: before ${JSON.stringify(before.slice(0, 60))}, after ${JSON.stringify(after.slice(0, 60))}`)
        else console.log("PASS Try again recovers: error page, then the route's content once its loader succeeds")
        await page.close()
    }
    // (c) each server function called over HTTP, as the browser called it.
    for (const [label, opened] of replays) {
        if (!opened.serverFnCall) {
            fail(`${label}: client navigation made no server function call`)
            continue
        }
        const call = opened.serverFnCall
        const headers = Object.fromEntries(Object.entries(await call.headers)
            .filter(([name]) => !['host', 'connection', 'accept-encoding'].includes(name) && !name.startsWith(':')))
        const url = new URL(call.url)
        const answer = await raw(origin, url.pathname + url.search, { method: call.method, headers, body: call.body })
        const where = `${label} over HTTP ${call.method} ${url.pathname}`
        record(where, answer.status, channels({ ...answer, contentType: headerValue(answer.headers, 'content-type') }))
        pinned(where, 'serverFn', answer.status)
    }

    // Issue #30: a public wildcard covers a whole path segment. A made-up path that only starts like one is guarded
    // (a signed-out visitor is sent to sign in); /assets/…, /ingest/… and /.well-known/… are compared below.
    for (const path of ['/assets-x', '/ingest-x', '/.well-known-x']) {
        const answer = await raw(origin, path)
        const location = headerValue(answer.headers, 'location') ?? ''
        if (answer.status !== 302 || !location.includes('/login')) fail(`#30 ${path}: ${answer.status} ${location}, not guarded`)
        else console.log(`PASS #30 ${path}: guarded (302 to sign in)`)
    }

    // Pages where nothing fails, normalized, to compare two commits.
    const snapshot = process.env.VISITOR_ERRORS_SNAPSHOT
    if (snapshot) {
        mkdirSync(snapshot, { recursive: true })
        // Hashes, ids and times differ between any two builds or requests. So do code-split chunk names: a module
        // shared by more pages gets a chunk of its own (this change's auth-error-text), so each preloaded or listed
        // script reads `/assets/CHUNK.js`; their number and every other byte are compared.
        const normal = (text) => text
            .replace(/\/assets\/[\w.-]+?-[\w-]{8}\.js/g, '/assets/CHUNK.js')
            .replace(/\/assets\/([\w.-]+?)-[\w-]{8}\.css/g, '/assets/$1-H.css')
            .replace(/\bu:\d+/g, 'u:0')
            .replace(/\b[0-9a-f]{40}\b/g, 'SHA')
            .replace(/\b[0-9a-f]{64}\b/g, 'TOKEN64')
            .replaceAll(origin, 'ORIGIN')
            .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'UUID')
            .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'TIME')
            .replace(/(expires=)[^;]+/gi, '$1TIME')
        for (const [path, init] of [
            ['/'], ['/login'], ['/sign-up'], ['/forgot-password'], ['/reset-password'], ['/subscription-success'], ['/dashboard'],
            ['/users/x'], ['/release-check-no-such-page'], ['/api/health'], ['/health'], ['/robots.txt'], ['/api/csrf-token'],
            ['/assets/no-such-file.js'], ['/.well-known/security.txt'], ['/ingest/decide'], ['/ingest/static/array.js'],
            ['/api/content/videos'], ['/api/webhooks/stripe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }],
        ]) {
            await raw(origin, path, init)
            const answer = await raw(origin, path, init)
            const kept = ['content-type', 'location', 'cache-control', 'vary', 'content-security-policy', 'x-frame-options']
            const lines = [`${answer.status}`]
            for (const name of kept) lines.push(`${name}: ${normal(headerValue(answer.headers, name) ?? '')}`)
            lines.push('', normal(answer.body))
            writeFileSync(join(snapshot, `${path.replace(/[^\w.-]+/g, '_') || '_'}.txt`), lines.join('\n'))
            console.log(`INFO snapshot ${init?.method ?? 'GET'} ${path}: ${answer.status}`)
        }
    }
} finally {
    await browser?.close()
    await worker.dispose()
    if (!process.env.VISITOR_ERRORS_KEEP) rmSync(work, { recursive: true })
    else console.log(`INFO kept ${work}`)
}

// Every outbound request was answered inside this process or refused, and each named a reserved .invalid host.
const hosts = [...new Set(outbound)]
if (!hosts.length || !hosts.every((host) => host.endsWith('.invalid'))) fail(`outbound requests named ${hosts.join(', ')}`)
else console.log(`PASS every outbound request named a .invalid host (${hosts.join(', ')})`)

console.log('\nwhere | status | markers')
for (const row of table) console.log(`${row.where} | ${row.status} | ${row.hits.length ? row.hits.join('; ') : 'none'}`)
if (failures.length) {
    console.log(`\n${failures.length} failure(s)`)
    process.exitCode = 1
} else console.log('\nPASS no error text reached a visitor')
