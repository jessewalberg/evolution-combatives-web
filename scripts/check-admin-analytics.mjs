/* global URL, Response, Buffer, setTimeout, document */
// The admin Analytics page shows only figures it reads (docs/admin-analytics.md; no unit tests: Jesse, 2026-10-09).
// The built Worker runs in Miniflare on 127.0.0.1 with a stand-in super_admin session; Chromium opens /analytics.
// Supabase is answered here for supabase.invalid only, from the Worker and from the browser, by a small PostgREST
// over fixed stand-in rows (eq, neq, gt, gte, lt, lte, in and is filters, order, offset and limit, exact counts) that
// returns at most 4 rows a request, so a page that does not page through its reads shows short counts. Every other
// outbound request is refused and fails the run.
//
// Cases: two loads with the same rows show the same text; every figure equals the value worked out by hand from the
// rows below (EXPECTED, for the 30-day and the 7-day period); none of the removed figures or invented rows appears;
// the page writes nothing; and the dashboard's "View Analytics" quick action opens /analytics. It reads the numbers
// the page prints, not what the charts draw: it only counts that both charts drew an SVG.
//
// Build first, as for check:records:
//   CLOUDFLARE_ENV=preview VITE_SUPABASE_URL=https://supabase.invalid bunx vite build
// Run: TMPDIR=/var/tmp/... bun run check:admin-analytics (never /tmp on the HP).
// ADMIN_ANALYTICS_CHECK_DIST=<dist/server> runs against another build, to measure a base or a planted fault.
// ADMIN_ANALYTICS_CHECK_SHOT=<file.png> saves a full-page screenshot of the 30-day load.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const dist = resolve(process.env.ADMIN_ANALYTICS_CHECK_DIST || resolve(root, 'dist/server'))
const require = createRequire(resolve(root, 'package.json'))
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const wrangler = require('wrangler')
const { chromium } = require('@playwright/test')

const failures = []
const check = (name, ok, detail = '') => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
    if (!ok) failures.push(name)
}
const files = (dir) => readdirSync(dir, { recursive: true }).map((f) => join(dir, f)).filter((f) => statSync(f).isFile())
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// Safety stop: a build that names a real Supabase project could reach it if interception failed.
const real = files(resolve(dist, '..')).filter((f) => /\.(m?js|html)$/.test(f) && /[a-z]{20}\.supabase\.co/.test(readFileSync(f, 'utf8')))
if (real.length) {
    console.log(`FAIL the build names a real Supabase host (${real.length} files); build with VITE_SUPABASE_URL=https://supabase.invalid`)
    process.exit(1)
}

// ---- The stand-in rows ----
// Times are UTC noon a whole number of days before today, so every row is clearly inside or outside each period.
const DAY = 24 * 60 * 60 * 1000
const NOW = Date.now()
const TODAY = Date.UTC(new Date(NOW).getUTCFullYear(), new Date(NOW).getUTCMonth(), new Date(NOW).getUTCDate())
const at = (daysAgo) => new Date(TODAY - daysAgo * DAY + 12 * 60 * 60 * 1000).toISOString()
const dateOf = (daysAgo) => at(daysAgo).slice(0, 10)
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const ADMIN = id(1)
const USER = { id: ADMIN, email: 'admin@standin.invalid', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {},
    identities: [{ id: 'standin', provider: 'email' }], created_at: at(200) }
const session = { access_token: 'standin-access', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(NOW / 1000) + 3600,
    refresh_token: 'standin-refresh', user: USER }
const SESSION_COOKIE = `base64-${Buffer.from(JSON.stringify(session)).toString('base64url')}`

const profile = (n, daysAgo, extra = {}) => ({ id: id(n), email: `m${n}@standin.invalid`, full_name: `Member ${n}`, admin_role: null,
    subscription_tier: 'none', avatar_url: null, last_login_at: null, last_activity_at: null, created_at: at(daysAgo), ...extra })
const sub = (n, status, tier, platform = 'stripe') => ({ id: id(200 + n), user_id: id(10 + n), platform, status, tier,
    external_subscription_id: `standin_${n}`, current_period_end: null, created_at: at(100) })
const progress = (n, user, video, completed, seconds, daysAgo) => ({ id: id(300 + n), user_id: id(user), video_id: video, completed,
    progress_seconds: seconds, last_watched_at: at(daysAgo) })
const V = { guard: id(401), single: id(402), jab: id(403), elbow: id(404), armbar: id(405), deleted: id(499) }

const TABLES = {
    profiles: [
        profile(1, 200, { email: USER.email, full_name: 'Stand-in Admin', admin_role: 'super_admin', last_login_at: new Date(NOW).toISOString(), last_activity_at: new Date(NOW).toISOString() }),
        profile(11, 1), profile(12, 3), profile(13, 3), profile(14, 10), profile(15, 29), profile(16, 45),
    ],
    subscriptions: [
        sub(1, 'active', 'tier1'), sub(2, 'active', 'tier2'), sub(3, 'trialing', 'tier2'), sub(4, 'active', 'tier3'),
        sub(5, 'canceled', 'none'), sub(6, 'past_due', 'none'), sub(7, 'active', 'tier2', 'revenuecat'),
    ],
    user_progress: [
        progress(1, 21, V.guard, true, 600, 2), progress(2, 22, V.guard, false, 300, 5), progress(3, 23, V.guard, true, 615, 20),
        progress(4, 21, V.single, false, 120, 1), progress(5, 24, V.single, true, null, 3), progress(6, 22, V.jab, false, 45, 40),
        progress(7, 25, V.deleted, false, 90, 6),
    ],
    videos: [
        { id: V.guard, title: 'Guard Retention Fundamentals', view_count: 0, duration_seconds: 900, created_at: at(60) },
        { id: V.single, title: 'Single Leg Takedown', view_count: 0, duration_seconds: 600, created_at: at(60) },
        { id: V.jab, title: 'Jab Cross Basics', view_count: 0, duration_seconds: 300, created_at: at(60) },
        { id: V.elbow, title: 'Elbow Escape', view_count: 0, duration_seconds: 420, created_at: at(60) },
        { id: V.armbar, title: 'Armbar from Mount', view_count: 0, duration_seconds: 480, created_at: at(60) },
    ],
}

// Worked out by hand from the rows above (docs/admin-analytics.md says how each figure is computed).
// 30 days: profiles created 1, 3, 3, 10 and 29 days ago (45 and 200 are outside); 7 rows in all. Subscriptions: active
// or trialing are 1, 2, 3, 4 and 7 (tier2 three times). Progress inside 30 days: rows 1-5 and 7 (row 6 is 40 days old),
// members 21, 22, 23, 24, 25. Guard: 3 rows, 2 completed, (600 + 300 + 615) / 3 = 505 s = 8:25. Single Leg: 2 rows,
// 1 completed, the null position left out, 120 s = 2:00. The deleted video: 1 row, 90 s = 1:30.
// 7 days: profiles 1, 3, 3 days ago. Progress rows 1, 2, 4, 5, 7: members 21, 22, 24, 25. Guard: rows 1 and 2,
// 1 completed, (600 + 300) / 2 = 450 s = 7:30; Single Leg as above; Guard before Single Leg on the tie, by title.
const EXPECTED = {
    30: {
        cards: { 'new-accounts': ['New accounts', 'Profiles created, last 30 days', '5'], 'all-accounts': ['All accounts', 'Every profile, admins included', '7'],
            'active-subscriptions': ['Active subscriptions', 'Status active or trialing, one row per member per store', '5'],
            'members-watching': ['Members who watched', 'Members with saved progress, last 30 days', '5'] },
        days: [[dateOf(29), '1'], [dateOf(10), '1'], [dateOf(3), '2'], [dateOf(1), '1']],
        tiers: [['Tier 2', '3'], ['Tier 1', '1'], ['Tier 3', '1']],
        statuses: [['active', '4'], ['canceled', '1'], ['past_due', '1'], ['trialing', '1']],
        videos: [['Guard Retention Fundamentals', '3', '2', '66.7%', '8:25'], ['Single Leg Takedown', '2', '1', '50.0%', '2:00'], ['Deleted video', '1', '0', '0.0%', '1:30']],
    },
    7: {
        cards: { 'new-accounts': ['New accounts', 'Profiles created, last 7 days', '3'], 'all-accounts': ['All accounts', 'Every profile, admins included', '7'],
            'active-subscriptions': ['Active subscriptions', 'Status active or trialing, one row per member per store', '5'],
            'members-watching': ['Members who watched', 'Members with saved progress, last 7 days', '4'] },
        days: [[dateOf(3), '2'], [dateOf(1), '1']],
        tiers: [['Tier 2', '3'], ['Tier 1', '1'], ['Tier 3', '1']],
        statuses: [['active', '4'], ['canceled', '1'], ['past_due', '1'], ['trialing', '1']],
        videos: [['Guard Retention Fundamentals', '2', '1', '50.0%', '7:30'], ['Single Leg Takedown', '2', '1', '50.0%', '2:00'], ['Deleted video', '1', '0', '0.0%', '1:30']],
    },
}

// Removed figures and main's invented rows: none may appear in the page's main area.
const REMOVED = ['United States', 'Canada', 'United Kingdom', 'Australia', 'Germany', 'Geographic', '1,247', '1247', '24,940',
    'Beginner', 'Intermediate', 'Advanced', '12.5%', '8.3%', '76.4%', '99.9', 'Real-time', 'Current Active Users', 'Live Streaming',
    'System Response Time', 'System Uptime', 'System Health', 'CPU Usage', 'Memory Usage', 'Disk Usage', 'Active Errors', 'Total Revenue',
    'Revenue Growth', 'Total Users', 'Engagement Rate', 'Churn', 'Upgrades', 'Downgrades', 'Cancellations', 'Export', 'Schedule Report', '/mo']

// ---- The stand-in PostgREST ----
const MAX_ROWS = 4
const writes = []
const notes = new Set()
const served = []
const compare = (a, b) => {
    if (typeof a === 'string' && typeof b === 'string' && /^\d{4}-\d\d-\d\d/.test(a) && /^\d{4}-\d\d-\d\d/.test(b)) return Date.parse(a) - Date.parse(b)
    if (a == null || b == null) return a == null ? (b == null ? 0 : -1) : 1
    if (typeof a === 'number' || typeof b === 'number') return Number(a) - Number(b)
    return String(a).localeCompare(String(b))
}
function filterRow(row, column, expression) {
    const dot = expression.indexOf('.')
    const op = expression.slice(0, dot)
    const value = expression.slice(dot + 1)
    const cell = row[column]
    switch (op) {
        case 'eq': return String(cell) === value
        case 'neq': return String(cell) !== value
        case 'gt': return compare(cell, value) > 0
        case 'gte': return compare(cell, value) >= 0
        case 'lt': return compare(cell, value) < 0
        case 'lte': return compare(cell, value) <= 0
        case 'in': return value.replace(/^\(|\)$/g, '').split(',').map((v) => v.replace(/^"|"$/g, '')).includes(String(cell))
        case 'is': return value === 'null' ? cell == null : String(cell) === value
        default:
            notes.add(`unsupported filter ${column}=${op}, ignored`)
            return true
    }
}
const json = (body, status = 200, headers = {}) => ({ status, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })

function supabase({ method, url, accept = '', prefer = '' }) {
    const path = url.pathname
    if (path === '/auth/v1/user') return json(USER)
    if (path === '/auth/v1/token') return json(session)
    if (path.startsWith('/auth/v1/')) return json({}, 404)
    const table = path.match(/^\/rest\/v1\/([a-z_]+)$/)?.[1]
    if (!table) return json({ message: 'not served' }, 404)
    served.push(`${method} ${table}${url.search}`)
    if (!['GET', 'HEAD'].includes(method)) {
        writes.push(`${method} ${table}${url.search}`)
        return { status: 204, headers: {}, body: null }
    }
    if (!TABLES[table]) {
        notes.add(`table ${table} served empty`)
    }
    let rows = [...(TABLES[table] ?? [])]
    for (const [key, expression] of url.searchParams) {
        if (['select', 'order', 'offset', 'limit'].includes(key)) continue
        rows = rows.filter((row) => filterRow(row, key, expression))
    }
    const order = url.searchParams.get('order')
    if (order) {
        const keys = order.split(',').map((part) => part.split('.'))
        rows.sort((a, b) => {
            for (const [column, direction = 'asc'] of keys) {
                const diff = compare(a[column], b[column])
                if (diff) return direction === 'desc' ? -diff : diff
            }
            return 0
        })
    }
    const total = rows.length
    const offset = Number(url.searchParams.get('offset') ?? 0)
    const limit = Math.min(Number(url.searchParams.get('limit') ?? Infinity), MAX_ROWS)
    const page = rows.slice(offset, offset + limit)
    const select = (url.searchParams.get('select') ?? '*').split(',').map((c) => c.trim())
    const shaped = select.includes('*') ? page : page.map((row) => Object.fromEntries(select.map((c) => [c, row[c] ?? null])))
    const counted = /count=exact/.test(prefer) ? String(total) : '*'
    const range = page.length ? `${offset}-${offset + page.length - 1}/${counted}` : `*/${counted}`
    if (accept.includes('vnd.pgrst.object')) {
        return shaped.length === 1 ? json(shaped[0], 200, { 'content-range': range })
            : json({ code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' }, 406)
    }
    if (method === 'HEAD') return { status: 200, headers: { 'content-range': range }, body: null }
    return json(shaped, 200, { 'content-range': range })
}

// ---- The Worker ----
const outboundRefused = []
const { workerOptions } = wrangler.unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const entry = join(dist, 'index.js')
const mf = new Miniflare(convertV4MiniflareOptions({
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
            CLOUDFLARE_STREAM_SIGNING_KEY_ID: 'standin', CLOUDFLARE_STREAM_SIGNING_KEY: 'standin',
            STRIPE_SECRET_KEY: 'sk_test_standin', STRIPE_WEBHOOK_SECRET: 'whsec_standin',
        },
        async outboundService(request) {
            const url = new URL(request.url)
            if (url.host !== 'supabase.invalid') {
                outboundRefused.push(`${url.host}${url.pathname}`)
                return new Response('refused by check-admin-analytics', { status: 599 })
            }
            const answer = supabase({ method: request.method, url, accept: request.headers.get('accept') ?? '', prefer: request.headers.get('prefer') ?? '' })
            return new Response(answer.body, { status: answer.status, headers: answer.headers })
        },
    }],
}))
const origin = (await mf.ready).origin

// ---- The browser ----
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
const foreign = []

async function openPage() {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    await context.addCookies([{ name: 'sb-supabase-auth-token', value: SESSION_COOKIE, url: origin }])
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(`${e.name}: ${e.message.slice(0, 120)}`))
    await page.route('**/*', async (route) => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin === origin) return route.continue()
        if (url.host !== 'supabase.invalid') {
            foreign.push(url.host)
            return route.abort()
        }
        const cors = { 'access-control-allow-origin': origin, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': '*',
            'access-control-allow-methods': 'GET, HEAD, POST, PATCH, DELETE, OPTIONS', 'access-control-expose-headers': 'content-range' }
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
        const headers = request.headers()
        const answer = supabase({ method: request.method(), url, accept: headers.accept ?? '', prefer: headers.prefer ?? '' })
        return route.fulfill({ status: answer.status, headers: { ...cors, ...answer.headers }, body: answer.body ?? '' })
    })
    return { context, page, errors }
}

// Text of the page's main area once the figures are in, with the daily counts opened.
async function readFigures(page) {
    await page.getByRole('heading', { name: /summary/i }).first().waitFor({ state: 'visible', timeout: 30000 })
    await page.waitForTimeout(1500)
    const daily = page.getByText('Daily counts', { exact: true })
    if (await daily.count()) await daily.click()
    await page.waitForTimeout(300)
    return page.evaluate(() => {
        const main = document.querySelector('main') ?? document.body
        const lines = (el) => el.innerText.split('\n').map((s) => s.trim()).filter(Boolean)
        const cells = (el) => [...el.querySelectorAll('td, span')].map((c) => c.innerText.trim()).filter(Boolean)
        const figures = {}
        for (const el of main.querySelectorAll('[data-figure]')) {
            const key = el.getAttribute('data-figure')
            figures[key] = key.includes(':') ? cells(el) : lines(el)
        }
        return { text: main.innerText, figures, charts: main.querySelectorAll('svg.recharts-surface').length }
    })
}

function checkFigures(label, got, expected) {
    for (const [key, want] of Object.entries(expected.cards)) {
        const lines = got.figures[key] ?? []
        check(`${label}: card ${key} shows ${want.join(' / ')}`, want.every((w) => lines.includes(w)) && lines.length === want.length, lines.join(' / ') || 'absent')
    }
    const rows = (prefix) => Object.entries(got.figures).filter(([k]) => k.startsWith(prefix)).map(([, v]) => v)
    check(`${label}: new accounts per UTC day`, same(rows('day:'), expected.days), JSON.stringify(rows('day:')))
    check(`${label}: active subscriptions by tier`, same(rows('tier:'), expected.tiers), JSON.stringify(rows('tier:')))
    check(`${label}: all subscriptions by status`, same(rows('status:'), expected.statuses), JSON.stringify(rows('status:')))
    check(`${label}: most-watched videos (members, completed, share, avg. saved position)`, same(rows('video:'), expected.videos), JSON.stringify(rows('video:')))
    check(`${label}: both charts drew an SVG`, got.charts === 2, `${got.charts}`)
    const shown = REMOVED.filter((word) => got.text.includes(word))
    check(`${label}: no removed figure or invented row`, shown.length === 0, shown.join(', '))
}

try {
    // Interception is live: the stand-in session reaches the guard, which asks supabase.invalid for the user.
    const first = await openPage()
    const servedBefore = served.length
    await first.page.goto(`${origin}/analytics`)
    check('control: /analytics opened, not a redirect to /login', new URL(first.page.url()).pathname === '/analytics', first.page.url().replace(origin, ''))
    let load1
    try {
        load1 = await readFigures(first.page)
    } catch (error) {
        check('the page rendered its figures', false, `${error.name}; page text: ${(await first.page.innerText('body')).slice(0, 200).replace(/\s+/g, ' ')}`)
        throw error
    }
    if (process.env.ADMIN_ANALYTICS_CHECK_SHOT) {
        // Headless Chromium leaves Recharts 3's line and bars unpainted until the next layout (main's charts too, with
        // the elements present and sized); a resize there and back paints them. A full-page capture resizes again and
        // loses them, so the viewport is made as tall as the page instead.
        const height = await first.page.evaluate(() => document.documentElement.scrollHeight)
        await first.page.setViewportSize({ width: 1400, height })
        await first.page.waitForTimeout(1500)
        await first.page.setViewportSize({ width: 1440, height })
        await first.page.waitForTimeout(2500)
        await first.page.screenshot({ path: process.env.ADMIN_ANALYTICS_CHECK_SHOT })
    }
    const reads = served.slice(servedBefore)
    check('the page read through the stand-in (the browser reached supabase.invalid)', reads.length > 0, `${reads.length} reads`)
    const offsets = [...new Set(reads.map((r) => r.match(/[?&]offset=(\d+)/)?.[1] ?? 'none'))].join(', ')
    check('reads past the stand-in\'s 4-row page were made (paging)', reads.some((r) => /[?&]offset=4\b/.test(r)), `offsets: ${offsets}`)
    checkFigures('30 days, first load', load1, EXPECTED[30])

    const second = await openPage()
    await second.page.goto(`${origin}/analytics`)
    const load2 = await readFigures(second.page)
    check('two loads with the same rows show the same text', load1.text === load2.text,
        load1.text === load2.text ? '' : `first difference near: ${[...load1.text].findIndex((c, i) => c !== load2.text[i])}`)

    // The period picker re-reads: 7 days.
    await second.page.getByRole('button', { name: 'Last 30 days' }).click()
    await second.page.getByText('Last 7 days', { exact: true }).filter({ visible: true }).first().click()
    await second.page.getByText('Profiles created, last 7 days').waitFor({ timeout: 15000 }).catch(() => {})
    checkFigures('7 days', await readFigures(second.page), EXPECTED[7])

    check('the page wrote nothing', writes.length === 0, writes.join(', '))
    check('no page error', first.errors.length === 0 && second.errors.length === 0, [...first.errors, ...second.errors].join('; '))
    await first.context.close()
    await second.context.close()

    // The dashboard's "View Analytics" quick action opens the page the sidebar opens.
    const dash = await openPage()
    await dash.page.goto(`${origin}/dashboard`)
    const action = dash.page.locator('button', { hasText: 'Check performance metrics' }).filter({ hasNotText: 'insights' })
    await action.first().waitFor({ state: 'visible', timeout: 30000 })
    await action.first().click()
    await dash.page.waitForURL((u) => u.pathname !== '/dashboard', { timeout: 15000 }).catch(() => {})
    check('dashboard "View Analytics" quick action opens /analytics', new URL(dash.page.url()).pathname === '/analytics', new URL(dash.page.url()).pathname)
    await dash.context.close()

    check('no request left the Worker and the stand-in', outboundRefused.length === 0 && foreign.length === 0,
        [...new Set([...outboundRefused, ...foreign])].join(', '))
} catch (error) {
    check('the run finished', false, `${error.name}: ${error.message.split('\n')[0]}`)
} finally {
    await browser.close()
    await mf.dispose()
}

for (const note of notes) console.log(`INFO ${note}`)
console.log(failures.length ? `\n${failures.length} FAILED` : '\nALL PASS')
process.exit(failures.length ? 1 : 0)
