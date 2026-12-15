/* global URL, Response, Buffer, fetch */
// Built Worker integration proof for PROD-3240 (no unit tests: J 2026-10-09).
// Verifies HTTP 400 on malformed/empty/null/array/primitive JSON across all 5 POST handlers,
// 401 before 400 on unauthenticated protected routes, and non-negative sign-up X-RateLimit-Remaining.
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const dist = resolve('dist/server')
const require = createRequire(resolve('package.json'))
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
delete workerOptions.ratelimits

const builtCfg = JSON.parse(readFileSync(join(dist, 'wrangler.json'), 'utf8'))
const supabaseHost = new URL(builtCfg.vars?.VITE_SUPABASE_URL || 'https://supabase.invalid').host
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')

const USER_ID = '00000000-0000-4000-8000-000000000042'
const VALID_TOKEN = 'valid-member-token'
const sessionCookie = (() => {
    const jwt = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: USER_ID, aud: 'authenticated', role: 'authenticated', exp: 4733510400 })).toString('base64url')}.sig`
    const enc = `base64-${Buffer.from(JSON.stringify({ access_token: jwt, refresh_token: 'ref', token_type: 'bearer', expires_in: 3600, expires_at: 4733510400, user: { id: USER_ID, email: 'member@example.invalid' } })).toString('base64url')}`
    return `sb-${supabaseHost.split('.')[0]}-auth-token=${enc}`
})()

let unexpectedOutbound = 0
const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: randomInt(25000, 55001), handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist,
        modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: {
            ...workerOptions.bindings, APP_URL: 'https://evolutioncombatives.com',
            SUPABASE_URL: `https://${supabaseHost}`, SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin',
            STRIPE_SECRET_KEY: 'sk_test_standin',
            STRIPE_BEGINNER_PRICE_ID: 'price_tier1_test', STRIPE_INTERMEDIATE_PRICE_ID: 'price_tier2_test', STRIPE_ADVANCED_PRICE_ID: 'price_tier3_test',
        },
        async outboundService(request) {
            const url = new URL(request.url)
            if (url.host === 'supabase.invalid' || url.host === supabaseHost) {
                if (url.pathname === '/auth/v1/user') {
                    const tok = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
                    return tok === VALID_TOKEN
                        ? Response.json({ id: USER_ID, email: 'member@example.invalid', aud: 'authenticated', role: 'authenticated' })
                        : Response.json({ message: 'Invalid token' }, { status: 401 })
                }
                if (url.pathname === '/auth/v1/signup' && request.method === 'POST') {
                    return Response.json({ code: 'user_already_exists', error_code: 'user_already_exists', msg: 'User already registered' }, { status: 400 })
                }
                if (url.pathname === '/rest/v1/profiles') {
                    const row = { id: USER_ID, email: 'member@example.invalid', subscription_tier: 'tier1' }
                    return (request.headers.get('accept') || '').includes('vnd.pgrst.object') ? Response.json(row) : Response.json([row])
                }
            }
            unexpectedOutbound++
            return new Response(null, { status: 599 })
        },
    }],
}))

try {
    const { origin } = await mf.ready

    // Fetch a real CSRF token and double-submit cookie from /api/csrf-token
    const csrfRes = await fetch(`${origin}/api/csrf-token`)
    assert.equal(csrfRes.status, 200, 'GET /api/csrf-token should return 200')
    const csrfCookie = (csrfRes.headers.get('set-cookie') || '').split(';')[0]
    const { csrfToken } = await csrfRes.json()
    assert.ok(csrfCookie && csrfToken?.length === 64, 'valid CSRF cookie and 64-char token required')

    const postRaw = (path, body, headers = {}) =>
        fetch(`${origin}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body })

    // 1. Unauthenticated callers on the 3 protected routes must still receive 401 before JSON parsing (400)
    const unauthRoutes = [
        ['/api/mobile/subscriptions/create-checkout', { 'X-Mobile-Client': 'EvolutionCombatives-Mobile', 'User-Agent': 'EvolutionCombatives-Mobile/1.0.0', 'cf-connecting-ip': '198.51.100.1' }],
        ['/api/mobile/video/signed-url', { 'X-Mobile-Client': 'EvolutionCombatives-Mobile', 'User-Agent': 'EvolutionCombatives-Mobile/1.0.0', 'cf-connecting-ip': '198.51.100.2' }],
        ['/api/video/signed-url', { 'x-csrf-token': csrfToken, cookie: csrfCookie, 'cf-connecting-ip': '198.51.100.3' }],
    ]
    for (const [path, headers] of unauthRoutes) {
        const res = await postRaw(path, '{malformed', headers)
        assert.equal(res.status, 401, `${path} unauthenticated with malformed JSON must return 401, got ${res.status}`)
    }
    console.log('PASS unauthenticated protected routes return 401 before JSON parsing')

    // 2. All 5 POST routes reject malformed, empty, null, array, and primitive JSON with 400 and { success: false }
    const badPayloads = ['{malformed', '', 'null', '[]', '123']
    const routeCases = [
        ['/api/auth/login', { 'x-csrf-token': csrfToken, cookie: csrfCookie, 'cf-connecting-ip': '198.51.100.11' }],
        ['/api/auth/sign-up', { 'x-csrf-token': csrfToken, cookie: csrfCookie, 'cf-connecting-ip': '198.51.100.12' }],
        ['/api/mobile/subscriptions/create-checkout', { Authorization: `Bearer ${VALID_TOKEN}`, 'X-Mobile-Client': 'EvolutionCombatives-Mobile', 'User-Agent': 'EvolutionCombatives-Mobile/1.0.0', 'cf-connecting-ip': '198.51.100.13' }],
        ['/api/mobile/video/signed-url', { Authorization: `Bearer ${VALID_TOKEN}`, 'X-Mobile-Client': 'EvolutionCombatives-Mobile', 'User-Agent': 'EvolutionCombatives-Mobile/1.0.0', 'cf-connecting-ip': '198.51.100.14' }],
        ['/api/video/signed-url', { Authorization: `Bearer ${VALID_TOKEN}`, 'x-csrf-token': csrfToken, cookie: `${csrfCookie}; ${sessionCookie}`, 'cf-connecting-ip': '198.51.100.15' }],
    ]
    for (const [path, headers] of routeCases) {
        for (const payload of badPayloads) {
            const res = await postRaw(path, payload, headers)
            const text = await res.text()
            assert.equal(res.status, 400, `${path} payload=${JSON.stringify(payload)} expected 400, got ${res.status}: ${text}`)
            const data = JSON.parse(text)
            assert.equal(data.success, false, `${path} payload=${JSON.stringify(payload)} expected success:false`)
            assert.equal(typeof data.error, 'string', `${path} payload=${JSON.stringify(payload)} expected string error`)
            assert.ok(!/SyntaxError|Unexpected/i.test(text), `${path} leaked parser error text: ${text}`)
        }
    }
    console.log('PASS all 5 POST routes return 400 { success: false } on malformed/empty/null/array/primitive JSON')

    // 3. Sign-up X-RateLimit-Remaining stays non-negative across 5 failed attempts ("0" on 5th) and 429 on 6th
    const signUpBody = JSON.stringify({ fullName: 'Test Admin', email: 'taken@example.invalid', password: 'Password123' })
    const signUpHeaders = { 'x-csrf-token': csrfToken, cookie: csrfCookie, 'cf-connecting-ip': '198.51.100.77' }
    for (let attempt = 1; attempt <= 5; attempt++) {
        const res = await postRaw('/api/auth/sign-up', signUpBody, signUpHeaders)
        assert.equal(res.status, 400, `sign-up attempt ${attempt} expected 400, got ${res.status}`)
        const remaining = res.headers.get('x-ratelimit-remaining')
        assert.equal(remaining, String(5 - attempt), `sign-up attempt ${attempt} X-RateLimit-Remaining expected ${5 - attempt}, got ${remaining}`)
        assert.ok(Number(remaining) >= 0, `sign-up attempt ${attempt} emitted negative X-RateLimit-Remaining: ${remaining}`)
    }
    const sixth = await postRaw('/api/auth/sign-up', signUpBody, signUpHeaders)
    assert.equal(sixth.status, 429, `sign-up attempt 6 expected 429, got ${sixth.status}`)
    assert.equal(sixth.headers.get('x-ratelimit-remaining'), '0', 'sign-up attempt 6 X-RateLimit-Remaining expected 0')
    console.log('PASS /api/auth/sign-up X-RateLimit-Remaining decrements 4..0 without negative values, 6th returns 429')

    assert.equal(unexpectedOutbound, 0, `unexpected outbound requests: ${unexpectedOutbound}`)
    console.log('ALL POST JSON VALIDATION & SIGN-UP RATE-LIMIT CHECKS PASSED')
} finally {
    await mf.dispose()
}
