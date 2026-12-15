/* global URL, URLSearchParams, Response, fetch */
// Built Worker integration proof for PROD-2996, PROD-2997, PROD-2998 (no unit test framework).
import { randomInt } from 'node:crypto'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const dist = resolve('dist/server')
const require = createRequire(resolve('package.json'))
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')

const USERS = {
    fresh: { id: '00000000-0000-4000-8000-000000000011', email: 'fresh@example.invalid' },
    active: { id: '00000000-0000-4000-8000-000000000012', email: 'active@example.invalid' },
    portalOnly: { id: '00000000-0000-4000-8000-000000000013', email: 'portal@example.invalid' },
}
let status = 'active'
const stripeCalls = []
let unexpectedOutbound = 0

const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: randomInt(25000, 55001), handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist,
        modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: {
            ...workerOptions.bindings, APP_URL: 'https://evolutioncombatives.com', MOBILE_APP_SCHEME: 'evolutioncombatives',
            SUPABASE_URL: 'https://supabase.invalid', SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin',
            STRIPE_SECRET_KEY: 'sk_test_standin', STRIPE_WEBHOOK_SECRET: 'whsec_standin',
            STRIPE_BEGINNER_PRICE_ID: 'price_tier1_test', STRIPE_INTERMEDIATE_PRICE_ID: 'price_tier2_test', STRIPE_ADVANCED_PRICE_ID: 'price_tier3_test',
        },
        async outboundService(request) {
            const url = new URL(request.url)
            if (url.host === 'supabase.invalid' || url.host.endsWith('.supabase.co')) {
                const token = (request.headers.get('authorization') || '').replace(/^Bearer\s+/, '')
                if (url.pathname === '/auth/v1/user') {
                    return USERS[token] ? Response.json({ ...USERS[token], aud: 'authenticated', role: 'authenticated' }) : new Response(null, { status: 401 })
                }
                const uid = (url.searchParams.get('id') || url.searchParams.get('user_id') || '').replace(/^eq\./, '')
                const respond = (rows) => (request.headers.get('accept') || '').includes('vnd.pgrst.object')
                    ? (rows[0] ? Response.json(rows[0]) : Response.json({ code: 'PGRST116' }, { status: 406 }))
                    : Response.json(rows)
                if (url.pathname === '/rest/v1/profiles') {
                    const u = Object.values(USERS).find(x => x.id === uid)
                    return respond([{ id: uid, email: u?.email || 'u@example.invalid', subscription_tier: uid === USERS.active.id ? 'tier1' : 'none' }])
                }
                if (url.pathname === '/rest/v1/subscriptions') {
                    const filter = url.searchParams.get('status')
                    const statuses = filter?.startsWith('in.(') ? filter.slice(4, -1).split(',') : null
                    const matches = !statuses || statuses.includes(status)
                    return respond(uid === USERS.active.id && matches ? [{ stripe_subscription_id: 'sub_active_1', stripe_customer_id: 'cus_active_1', tier: 'tier1', status }] : [])
                }
                if (url.pathname === '/rest/v1/stripe_customers') return respond(uid === USERS.portalOnly.id ? [{ stripe_customer_id: 'cus_portal_1' }] : [])
                if (url.pathname === '/rest/v1/rpc/record_stripe_customer') return Response.json({ result: 'recorded' })
            }
            if (url.host === 'api.stripe.com') {
                const form = new URLSearchParams(await request.text())
                stripeCalls.push({ method: request.method, path: url.pathname, form: Object.fromEntries(form) })
                if (url.pathname === '/v1/customers' && request.method === 'GET') return Response.json({ object: 'list', data: [{ id: 'cus_fresh_1' }] })
                if (url.pathname === '/v1/checkout/sessions') return Response.json({ id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1', amount_total: 2900, currency: 'usd', expires_at: 1900000000 })
                if (url.pathname === '/v1/subscriptions/sub_active_1') return Response.json({ id: 'sub_active_1', customer: 'cus_active_1', status, metadata: { userId: USERS.active.id }, items: { data: [{ id: 'si_item_1', quantity: 1 }] } })
                if (url.pathname === '/v1/billing_portal/sessions') {
                    const id = form.get('flow_data[type]') ? 'bps_upgrade_1' : 'bps_portal_1'
                    return Response.json({ id, url: `https://billing.stripe.com/session/${id}` })
                }
            }
            unexpectedOutbound++
            return new Response(null, { status: 599 })
        },
    }],
}))

async function call(method, path, { token, body } = {}) {
    const { origin } = await mf.ready
    const headers = { 'MF-Original-URL': `https://evolutioncombatives.com${path}`, 'X-Mobile-Client': 'EvolutionCombatives-Mobile', 'User-Agent': 'EvolutionCombatives-Mobile/1.0.0' }
    if (token) headers.Authorization = `Bearer ${token}`
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    return fetch(`${origin}${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined, redirect: 'manual' })
}

try {
    const cancelRes = await call('GET', '/subscription-cancel?token=secret_marker_123')
    const cancelHtml = await cancelRes.text()
    assert.equal(cancelRes.status, 200)
    assert.match(cancelHtml, /<h1[^>]*>Back from Billing<\/h1>/)
    assert.ok(!cancelHtml.includes('No changes were made') && cancelHtml.includes('dark:text-slate-50'))
    assert.ok(cancelHtml.includes('href="evolutioncombatives://subscription/cancel"') && !cancelHtml.includes('secret_marker_123'))
    assert.match(cancelRes.headers.get('content-security-policy') || '', /default-src 'self'.*script-src 'self' 'nonce-[a-f0-9]{32}'.*frame-ancestors 'none'/)
    console.log('PASS /subscription-cancel 200 OK, h1, deep link, CSP, no query leak')

    assert.equal((await call('POST', '/api/mobile/subscriptions/portal', { body: {} })).status, 401)
    assert.equal((await call('GET', '/api/mobile/subscriptions/portal')).status, 405)

    stripeCalls.length = 0
    const freshRes = await call('POST', '/api/mobile/subscriptions/create-checkout', {
        token: 'fresh', body: { tier: 'tier2', successUrl: 'evolutioncombatives://subscription/success?tier=tier2', cancelUrl: 'evolutioncombatives://subscription/cancel' },
    })
    assert.equal(freshRes.status, 200)
    const checkout = stripeCalls.find(c => c.path === '/v1/checkout/sessions')?.form
    assert.equal(checkout?.success_url, 'https://evolutioncombatives.com/subscription-success?tier=tier2&session_id={CHECKOUT_SESSION_ID}')
    assert.equal(checkout?.cancel_url, 'https://evolutioncombatives.com/subscription-cancel')

    stripeCalls.length = 0
    assert.equal((await call('POST', '/api/mobile/subscriptions/create-checkout', { token: 'fresh', body: { tier: 'tier2', successUrl: 'https://evil.example/steal' } })).status, 400)
    assert.equal((await call('POST', '/api/mobile/subscriptions/create-checkout', { token: 'fresh', body: { tier: 'tier2', cancelUrl: 'https://evil.example/cancel' } })).status, 400)
    assert.equal((await call('POST', '/api/mobile/subscriptions/portal', { token: 'portalOnly', body: { returnUrl: 'https://evil.example/portal' } })).status, 400)
    assert.equal(stripeCalls.length, 0)
    console.log('PASS URL translation & external origin allowlist')

    stripeCalls.length = 0
    const upgradeRes = await call('POST', '/api/mobile/subscriptions/create-checkout', {
        token: 'active', body: { tier: 'tier2', upgradeFromTier: 'tier1', stripeSubscriptionId: 'sub_active_1', successUrl: 'evolutioncombatives://subscription/success?tier=tier2&upgrade=true', cancelUrl: 'evolutioncombatives://subscription/cancel' },
    })
    assert.equal(upgradeRes.status, 200)
    assert.equal((await upgradeRes.json()).data.url, 'https://billing.stripe.com/session/bps_upgrade_1')
    assert.equal(stripeCalls.filter(c => c.path === '/v1/checkout/sessions').length, 0)
    const upgradeForm = stripeCalls.find(c => c.path === '/v1/billing_portal/sessions')?.form
    assert.equal(upgradeForm?.customer, 'cus_active_1')
    assert.equal(upgradeForm?.['flow_data[type]'], 'subscription_update_confirm')
    assert.equal(upgradeForm?.['flow_data[subscription_update_confirm][subscription]'], 'sub_active_1')
    assert.equal(upgradeForm?.['flow_data[subscription_update_confirm][items][0][id]'], 'si_item_1')
    assert.equal(upgradeForm?.['flow_data[subscription_update_confirm][items][0][price]'], 'price_tier2_test')
    assert.equal(upgradeForm?.['flow_data[after_completion][redirect][return_url]'], 'https://evolutioncombatives.com/subscription-success?tier=tier2&upgrade=true')

    stripeCalls.length = 0
    assert.equal((await call('POST', '/api/mobile/subscriptions/create-checkout', { token: 'active', body: { tier: 'tier3' } })).status, 200)
    assert.equal(stripeCalls.filter(c => c.path === '/v1/checkout/sessions').length, 0)

    stripeCalls.length = 0
    assert.equal((await call('POST', '/api/mobile/subscriptions/create-checkout', { token: 'active', body: { tier: 'tier1' } })).status, 400)
    assert.equal((await call('POST', '/api/mobile/subscriptions/create-checkout', { token: 'active', body: { tier: 'tier2', stripeSubscriptionId: 'sub_other_user' } })).status, 403)
    assert.equal((await call('POST', '/api/mobile/subscriptions/create-checkout', { token: 'fresh', body: { tier: 'tier2', stripeSubscriptionId: 'sub_active_1' } })).status, 403)
    assert.equal(stripeCalls.length, 0)
    console.log('PASS duplicate subscription prevented, portal update flow, spoofed ID rejected')

    stripeCalls.length = 0
    for (status of ['trialing', 'past_due', 'unpaid', 'paused', 'canceled']) {
        for (const tier of ['past_due', 'unpaid', 'paused'].includes(status) ? ['tier1', 'tier2'] : ['tier2']) {
            stripeCalls.length = 0
            const res = await call('POST', '/api/mobile/subscriptions/create-checkout', { token: 'active', body: { tier } })
            assert.equal(res.status, 200, status)
            const { data } = await res.json()
            const portals = stripeCalls.filter(c => c.path === '/v1/billing_portal/sessions')
            const checkouts = stripeCalls.filter(c => c.path === '/v1/checkout/sessions')
            assert.equal(checkouts.length, status === 'canceled' ? 1 : 0, status)
            assert.equal(portals.length, status === 'canceled' ? 0 : 1, status)
            if (status === 'canceled') {
                assert.match(data.url, /^https:\/\/checkout\.stripe\.com\//)
                continue
            }
            const { form } = portals[0]
            assert.equal(form.customer, 'cus_active_1')
            if (status === 'trialing') {
                assert.equal(form['flow_data[type]'], 'subscription_update_confirm')
                assert.equal(form['flow_data[subscription_update_confirm][items][0][price]'], 'price_tier2_test')
            } else {
                assert.equal(data.url, 'https://billing.stripe.com/session/bps_portal_1')
                assert.equal(Object.keys(form).some(key => key.startsWith('flow_data')), false)
                assert.equal(form.return_url, 'https://evolutioncombatives.com/subscription-cancel')
            }
        }
    }
    console.log('PASS trialing plan change, past_due/unpaid/paused portal only, canceled checkout')

    stripeCalls.length = 0
    const portalRes = await call('POST', '/api/mobile/subscriptions/portal', { token: 'portalOnly', body: { returnUrl: 'evolutioncombatives://subscription/cancel' } })
    assert.equal(portalRes.status, 200)
    assert.deepEqual(await portalRes.json(), { success: true, data: { url: 'https://billing.stripe.com/session/bps_portal_1' } })
    const portalForm = stripeCalls.find(c => c.path === '/v1/billing_portal/sessions')?.form
    assert.equal(portalForm?.customer, 'cus_portal_1')
    assert.equal(portalForm?.return_url, 'https://evolutioncombatives.com/subscription-cancel')

    stripeCalls.length = 0
    assert.equal((await call('POST', '/api/mobile/subscriptions/portal', { token: 'fresh', body: {} })).status, 404)
    assert.equal(stripeCalls.length, 0)
    assert.equal(unexpectedOutbound, 0)
    console.log('PASS /api/mobile/subscriptions/portal 200/404/401 & 0 unexpected outbound calls')
} finally {
    await mf.dispose()
}
