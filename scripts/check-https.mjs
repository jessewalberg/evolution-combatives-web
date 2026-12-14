/* global URL, Response, fetch */
// Built Worker integration check. Build with VITE_SUPABASE_URL=https://supabase.invalid (README).
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const dist = resolve('dist/server')
const require = createRequire(resolve('package.json'))
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const entry = join(dist, 'index.js')
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')
const logs = []
let outbound = 0
const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1',
    port: 0,
    workers: [{
        ...workerOptions,
        name: 'app',
        modulesRoot: dist,
        modules: [entry, ...chunks.map(f => join(dist, f))].map(path => ({ type: 'ESModule', path })),
        bindings: {
            ...workerOptions.bindings,
            SUPABASE_URL: 'https://supabase.invalid', SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin',
            STRIPE_SECRET_KEY: 'sk_test_standin', STRIPE_WEBHOOK_SECRET: 'whsec_standin',
        },
        async outboundService() {
            outbound++
            return new Response(null, { status: 599 })
        },
    }],
    handleStructuredLogs: log => logs.push(log.message),
}))

// Only connect to Miniflare's loopback port. The header supplies the URL seen by workerd.
async function request(method, url, headers = {}) {
    const { origin } = await mf.ready
    const response = await fetch(origin + new URL(url).pathname, {
        method, redirect: 'manual', headers: { ...headers, 'MF-Original-URL': url },
    })
    await response.arrayBuffer()
    return response
}

// Observed on main (2a78344) before the HTTP redirect.
const cases = [
    ['GET', '/', 307, '/dashboard'],
    ['GET', '/login', 200],
    ['GET', '/login?redirectTo=%2Fdashboard', 200],
    ['GET', '/api/health', 200],
    ['GET', '/unknown-path', 302, '/login?redirectTo=%2Funknown-path'],
    ['POST', '/api/auth/login', 403],
]
const security = {
    'strict-transport-security': 'max-age=31536000; includeSubDomains; preload',
    'x-frame-options': 'DENY',
    'x-content-type-options': 'nosniff',
    'x-xss-protection': null,
    'referrer-policy': 'strict-origin-when-cross-origin',
    'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=()',
    // Each response carries its own nonce (check:csp proves it is fresh); compare the rest exactly.
    'content-security-policy': [
        "default-src 'self'", "script-src 'self' 'nonce-RESPONSE'",
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", "font-src 'self' https://fonts.gstatic.com",
        "img-src 'self' data: https: blob:", "media-src 'self' https: blob:", "connect-src 'self' https: wss:",
        "frame-src 'self' https://*.cloudflarestream.com https://iframe.videodelivery.net",
        "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'",
    ].join('; '),
}

const redirects = []
async function checkRedirect(method, target, headers) {
    const url = 'http://' + target
    const response = await request(method, url, headers)
    assert.equal(response.status, 308, `${method} ${url} expected 308, got ${response.status}`)
    assert.equal(response.headers.get('location'), 'https://' + target, url)
    assert.equal(response.headers.has('set-cookie'), false, url)
    const id = response.headers.get('x-request-id')
    assert.ok(id, url)
    redirects.push({ id, method })
}

try {
    for (const host of ['evolutioncombatives.com', 'www.evolutioncombatives.com']) {
        for (const [method, path, status, location] of cases) {
            await checkRedirect(method, host + path)
            const url = 'https://' + host + path
            const response = await request(method, url)
            assert.equal(response.status, status, url)
            assert.equal(response.headers.get('location'), status === 302 ? new URL(location, url).href : location ?? null, url)
            for (const [name, value] of Object.entries(security)) {
                const actual = response.headers.get(name)
                const masked = name === 'content-security-policy' ? actual?.replace(/'nonce-[a-f0-9]{32}'/, "'nonce-RESPONSE'") ?? null : actual
                assert.equal(masked, value, `${url} ${name}`)
            }
        }
        console.log(`PASS ${host} HTTP redirects and unchanged HTTPS responses`)
    }
    await checkRedirect('GET', 'preview.example.workers.dev/login')
    await checkRedirect('PUT', 'www.evolutioncombatives.com/a%2Fb?x=a+b&x=%20', { 'X-Forwarded-Proto': 'https' })
    for (const host of ['localhost', '127.0.0.1', '[::1]']) {
        const response = await request('GET', `http://${host}:3000/login`)
        assert.equal(response.status, 200, host)
    }
    // Structured logs arrive separately from the response.
    const records = () => logs.filter(line => line.startsWith('{') && line.includes('"operation":"request"'))
        .map(line => JSON.parse(line)).filter(record => record.status === 308)
    for (let i = 0; i < 100 && records().length < redirects.length; i++) await delay(10)
    const observed = records().map(({ requestId, method }) => ({ id: requestId, method }))
    assert.deepEqual(observed, redirects)
    assert.equal(outbound, 0)
    console.log('PASS local HTTP, workers.dev, request records and no outbound requests')
} finally {
    await mf.dispose()
}
