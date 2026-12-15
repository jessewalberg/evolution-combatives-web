#!/usr/bin/env bun
/* global Bun, URL, Response, fetch, performance */
// PROD-3145. Only the built Worker and a loopback Supabase stand-in participate.
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { unstable_getMiniflareWorkerOptions } from 'wrangler'

const dist = resolve('dist/server')
const { workerOptions } = unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
delete workerOptions.ratelimits
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')
const adminUrl = 'https://admin.example.invalid'
const admin = 'admin@example.com'
const unknown = 'unknown@example.com'
const member = 'member-no-role@example.com'
const lookupError = 'profile-error@example.com'
const expected = {
    success: true,
    message: 'If an admin account exists with that email, password reset instructions have been sent.',
}
const lookups = [], recoveries = [], logs = []
let dispatchMs = 180
let refused = false
const db = Bun.serve({
    hostname: '127.0.0.1', port: randomInt(25000, 40000),
    async fetch(request) {
        const { pathname, searchParams } = new URL(request.url)
        if (pathname === '/rest/v1/profiles' && request.method === 'GET') {
            const email = searchParams.get('email')?.slice('ilike.'.length)
            lookups.push(email)
            await delay(5)
            if (email === lookupError) return Response.json({ message: 'lookup failed' }, { status: 400 })
            if (email === unknown) return Response.json([])
            return Response.json([{ email, admin_role: email === admin ? 'super_admin' : null }])
        }
        if (pathname === '/auth/v1/recover' && request.method === 'POST') {
            const { email } = await request.json()
            recoveries.push({ email, redirect: searchParams.get('redirect_to') })
            await delay(dispatchMs)
            return refused ? Response.json({ message: 'refused' }, { status: 400 }) : Response.json({})
        }
        return new Response(null, { status: 404 })
    },
})

const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: randomInt(40000, 55001),
    handleStructuredLogs: log => logs.push(log.message),
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist,
        modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: {
            ...workerOptions.bindings, ADMIN_URL: adminUrl, SUPABASE_URL: 'https://supabase.invalid',
            SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin',
        },
        async outboundService(request) {
            const url = new URL(request.url)
            if (url.origin !== 'https://supabase.invalid') return new Response(null, { status: 599 })
            return fetch(`http://127.0.0.1:${db.port}${url.pathname}${url.search}`, {
                method: request.method, redirect: 'error',
                body: request.method === 'POST' ? await request.text() : undefined,
            })
        },
    }],
}))

try {
    await mf.ready
    const worker = await mf.getWorker('app')
    const origin = 'https://web.example.invalid'
    const csrf = await worker.fetch(origin + '/api/csrf-token')
    assert.equal(csrf.status, 200)
    const { csrfToken } = await csrf.json()
    const cookie = csrf.headers.get('set-cookie')?.split(';')[0]
    assert.ok(csrfToken && cookie)
    const endpoint = origin + '/api/auth/forgot-password'
    async function trial(email, round, status = 200) {
        // Each round is one simulated client, within the auth limit of ten requests.
        const headers = { cookie, 'x-csrf-token': csrfToken, 'content-type': 'application/json',
            'cf-connecting-ip': `192.0.2.${round + 1}` }
        const start = performance.now()
        const response = await worker.fetch(endpoint, email
            ? { headers, method: 'POST', body: JSON.stringify({ email }) }
            : { headers, method: 'GET' })
        const elapsed = performance.now() - start
        assert.equal(response.status, status)
        if (status === 200) {
            assert.deepEqual(await response.json(), expected)
            assert.deepEqual(lookups.splice(0), [email])
            assert.deepEqual(recoveries.splice(0), email === admin
                ? [{ email: admin, redirect: adminUrl + '/reset-password' }] : [])
        } else {
            await response.text()
            assert.equal(lookups.length + recoveries.length, 0)
            assert.ok(elapsed < 340, `HTTP ${status} took ${elapsed} ms`)
        }
        return elapsed
    }

    const samples = new Map([unknown, member, lookupError, admin].map(email => [email, []]))
    for (let round = 0; round <= 5; round++) {
        for (const [email, times] of samples) {
            const ms = await trial(email, round)
            if (round > 0) times.push(ms)
        }
    }
    const median = email => samples.get(email).sort((a, b) => a - b)[2]
    const gap = Math.abs(median(admin) - median(unknown))
    const minimum = Math.min(...Array.from(samples.values()).flat())
    console.log(`20 requests: minimum ${minimum.toFixed(1)} ms, admin ${median(admin).toFixed(1)} ms, unknown ${median(unknown).toFixed(1)} ms, median gap ${gap.toFixed(1)} ms`)
    assert.ok(gap < 60, 'median gap must be under 60 ms')
    assert.ok(minimum >= 340, 'valid requests must take at least 340 ms')

    dispatchMs = 5
    refused = true
    assert.ok(await trial(admin, 6) >= 340, 'fast refusal must wait')
    refused = false
    dispatchMs = 480
    const slow = await trial(admin, 6)
    assert.ok(slow >= dispatchMs && slow < dispatchMs + 200, `slow dispatch took ${slow} ms`)
    const bad = await trial('malformed', 6, 400)
    const get = await trial(null, 6, 405)
    assert.ok(!logs.join('\n').includes('@example.com'), 'email logged')
    console.log(`PASS dispatch, redirects, refusal, slow reset (${slow.toFixed(1)} ms), 400 (${bad.toFixed(1)} ms), 405 (${get.toFixed(1)} ms)`)
} finally {
    db.stop(true)
    await mf.dispose()
}
