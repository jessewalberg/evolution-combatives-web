/* global URL, Response, Buffer */
// Integration proof for PROD-2999 (admin password recovery) & PROD-3000 (RBAC + dashboard metrics) in Miniflare.
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { hasPermission } from '../src/lib/api-auth.ts'

const root = resolve(import.meta.dirname, '..'), dist = resolve(root, 'dist/server')
const require = createRequire(resolve(root, 'package.json'))
const { Miniflare, convertV4MiniflareOptions } = require('miniflare'), wrangler = require('wrangler')
const failures = [], check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`); if (!ok) failures.push(name) }

const ORIGIN = 'https://evolutioncombatives.invalid', ADMIN_ORIGIN = 'https://evolution-combatives-admin-preview.jesse-6b1.workers.dev'
const CSRF = 'a7'.repeat(32), nowIso = new Date().toISOString()
const PROFILES = {
    'super-id': { id: 'super-id', email: 'super@example.com', admin_role: 'super_admin', full_name: 'Super', last_login_at: nowIso, last_activity_at: nowIso },
    'content-id': { id: 'content-id', email: 'content@example.com', admin_role: 'content_admin', full_name: 'Content', last_login_at: nowIso, last_activity_at: nowIso },
    'support-id': { id: 'support-id', email: 'support@example.com', admin_role: 'support_admin', full_name: 'Support', last_login_at: nowIso, last_activity_at: nowIso },
    'member-id': { id: 'member-id', email: 'member@example.com', admin_role: null, full_name: 'Member', last_login_at: nowIso, last_activity_at: nowIso },
}

const builtCfg = JSON.parse(readFileSync(resolve(dist, 'wrangler.json'), 'utf8'))
const supabaseHost = new URL(builtCfg.vars?.VITE_SUPABASE_URL || 'https://supabase.invalid').host
const cookieRefs = [...new Set(['supabase', supabaseHost.split('.')[0]])]
const authCookie = (sub) => {
    const jwt = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub, aud: 'authenticated', role: 'authenticated', exp: 4733510400 })).toString('base64url')}.sig`
    const enc = `base64-${Buffer.from(JSON.stringify({ access_token: jwt, refresh_token: 'ref', token_type: 'bearer', expires_in: 3600, expires_at: 4733510400, user: { id: sub, email: PROFILES[sub].email } })).toString('base64url')}`
    return cookieRefs.map((r) => `sb-${r}-auth-token=${enc}`).join('; ')
}

const recoverCalls = [], logs = []
const files = readdirSync(dist, { recursive: true }).filter((f) => f.endsWith('.js') || f.endsWith('.mjs')).sort()
const modules = ['index.js', ...files.filter((f) => f !== 'index.js')].map((f) => ({ type: 'ESModule', path: resolve(dist, f), contents: readFileSync(resolve(dist, f), 'utf8') }))
const { workerOptions } = wrangler.unstable_getMiniflareWorkerOptions(resolve(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets; delete workerOptions.modulesRules; delete workerOptions.ratelimits

const mf = new Miniflare(convertV4MiniflareOptions({
    workers: [{
        ...workerOptions, name: 'app', modules, modulesRoot: dist,
        bindings: { ...workerOptions.bindings, SUPABASE_URL: `https://${supabaseHost}`, SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'service-standin', ADMIN_URL: ADMIN_ORIGIN, APP_URL: ADMIN_ORIGIN },
        async outboundService(request) {
            const url = new URL(request.url)
            if (url.host !== supabaseHost && url.host !== 'supabase.invalid') return new Response('refused', { status: 599 })
            const jr = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'content-type': 'application/json' } })
            if (url.pathname === '/auth/v1/user') {
                const tok = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
                const sub = tok.split('.')[1] ? JSON.parse(Buffer.from(tok.split('.')[1], 'base64url').toString()).sub : null
                return sub && PROFILES[sub] ? jr({ id: sub, email: PROFILES[sub].email, aud: 'authenticated', role: 'authenticated' }) : jr({ message: 'Invalid token' }, 401)
            }
            if (url.pathname === '/auth/v1/recover' && request.method === 'POST') {
                const b = await request.json()
                recoverCalls.push({ email: b.email, redirectTo: url.searchParams.get('redirect_to') || b.redirect_to || '' })
                return jr({})
            }
            if (url.pathname === '/rest/v1/profiles') {
                const idP = url.searchParams.get('id'), emP = url.searchParams.get('email')
                if (idP?.startsWith('eq.')) return jr(PROFILES[idP.slice(3)] ?? null)
                if (emP?.startsWith('ilike.')) return jr(Object.values(PROFILES).filter((p) => p.email.toLowerCase() === emP.slice(6).replace(/\\(.)/g, '$1').toLowerCase() && p.admin_role))
                return jr(Object.values(PROFILES))
            }
            if (url.pathname === '/rest/v1/subscriptions') return jr([{ id: 's1', tier: 'tier2', status: 'active', current_period_end: null, created_at: nowIso }])
            if (url.pathname === '/rest/v1/videos') return jr([{ id: 'v1', created_at: nowIso, processing_status: 'ready', view_count: 10 }])
            return jr({})
        },
    }],
    handleStructuredLogs: (log) => logs.push(log),
}))

await mf.ready
const worker = await mf.getWorker('app')
try {
    for (const [sub, path, exp] of [
        ['super-id', '/dashboard', 200], ['super-id', '/dashboard/content/videos', 200], ['super-id', '/analytics', 200], ['super-id', '/users', 200], ['super-id', '/qa', 200],
        ['content-id', '/dashboard', 200], ['content-id', '/dashboard/content/videos', 200], ['content-id', '/analytics', 200], ['content-id', '/users', 302], ['content-id', '/qa', 302],
        ['support-id', '/dashboard', 200], ['support-id', '/dashboard/', 307], ['support-id', '/dashboard/content/videos', 302], ['support-id', '/dashboard/content/categories', 302],
        ['support-id', '/analytics', 302], ['support-id', '/users', 200], ['support-id', '/users/123', 200], ['support-id', '/qa', 200],
    ]) {
        const res = await worker.fetch(`${ORIGIN}${path}`, { redirect: 'manual', headers: { cookie: authCookie(sub), 'cf-connecting-ip': '198.51.100.1' } })
        const loc = res.headers.get('location') || ''
        check(`route ${sub} ${path} -> ${exp}`, exp === 302 ? res.status === 302 && loc.includes('/dashboard?error=insufficient_permissions') : res.status === exp && !loc.includes('insufficient_permissions'), `status=${res.status}`)
    }
    check('content_admin has analytics.read', hasPermission('content_admin', 'analytics.read'))
    check('support_admin lacks analytics.read', !hasPermission('support_admin', 'analytics.read'))
    check('prototype key rejected by hasPermission', !hasPermission('constructor', 'dashboard.read'))
    for (const [sub, exp] of [['super-id', 200], ['content-id', 200], ['support-id', 200], ['member-id', 403], [null, 401]]) {
        const res = await worker.fetch(`${ORIGIN}/api/dashboard/metrics`, { headers: { 'cf-connecting-ip': '198.51.100.2', ...(sub ? { cookie: authCookie(sub) } : {}) } })
        check(`GET /api/dashboard/metrics (${sub ?? 'anon'}) -> ${exp}`, res.status === exp, `status=${res.status}`)
    }
    const postForgot = (body, ip = '198.51.100.10', extra = {}) => worker.fetch(`${ORIGIN}/api/auth/forgot-password`, {
        method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body),
        headers: { 'content-type': 'application/json', 'x-csrf-token': CSRF, cookie: `__Host-csrf-token=${CSRF}`, 'cf-connecting-ip': ip, ...extra },
    })
    check('forgot-password rejects missing CSRF -> 403', (await worker.fetch(`${ORIGIN}/api/auth/forgot-password`, { method: 'POST', body: '{"email":"super@example.com"}', headers: { 'content-type': 'application/json', 'cf-connecting-ip': '198.51.100.11' } })).status === 403)
    const badJson = await postForgot('{bad', '198.51.100.12'), badEmail = await postForgot({ email: 'not-an-email' }, '198.51.100.12')
    check('forgot-password rejects malformed JSON & invalid email -> 400', badJson.status === 400 && badEmail.status === 400)
    const [aRes, mRes, uRes] = await Promise.all([
        postForgot({ email: '  Super@Example.com  ' }, '198.51.100.13', { 'x-forwarded-host': 'evil.example' }),
        postForgot({ email: 'member@example.com' }, '198.51.100.14'),
        postForgot({ email: 'nobody@example.com' }, '198.51.100.15'),
    ])
    const [aBody, mBody, uBody] = await Promise.all([aRes.text(), mRes.text(), uRes.text()])
    check('forgot-password returns uniform 200 body for admin/member/unknown', aRes.status === 200 && mRes.status === 200 && uRes.status === 200 && aBody === mBody && mBody === uBody && JSON.parse(aBody).success === true)
    check('forgot-password dispatches recovery ONLY for admin with trusted redirectTo', recoverCalls.length === 1 && recoverCalls[0].email === 'super@example.com' && recoverCalls[0].redirectTo === `${ADMIN_ORIGIN}/reset-password`, JSON.stringify(recoverCalls))
    const rl = []
    for (let i = 0; i < 11; i++) rl.push((await postForgot({ email: 'nobody@example.com' }, '198.51.100.99')).status)
    check('forgot-password rate limits 11th request within 60s -> 429', rl.slice(0, 10).every((s) => s === 200) && rl[10] === 429, rl.join(','))
    check('no email PII logged by Worker', !/super@example\.com|member@example\.com|nobody@example\.com/i.test(logs.map((l) => l.message).join('\n')))
} finally { await mf.dispose() }

if (failures.length) { console.error(`FAILED ${failures.length}: ${failures.join(', ')}`); process.exit(1) }
console.log('ALL AUTH RECOVERY & RBAC CHECKS PASSED')
