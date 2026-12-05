/* global URL, Response, Buffer, fetch, setTimeout, document */
// The app's share pages read nothing and leave the admin as protected (docs/share-links.md; no unit tests: Jesse,
// 2026-10-09). The built Worker runs in Miniflare on 127.0.0.1 with every outbound request refused here and counted;
// Chromium reaches only the Worker. For each kind of shared link (video, category, discipline, instructor), signed
// out and with a stand-in session cookie: 200, no Set-Cookie, no outbound request, the "Open in the app" link exactly
// the app's deep link, and its request record says page_share. A bad id is 404. Unauthenticated admin pages still go
// to /login and an API route still answers 401. In Chromium: no request to any other origin and no cookie afterwards.
// The preview picture (docs/share-links.md, decision 7): each kind's head carries exactly the six fixed image tags
// below, once each, and no other og:image or twitter: tag; the image answers 200 image/png signed out, from the asset
// layer, with no cookie and no outbound request; its PNG header's size equals the tags; and neither the shared id nor
// a query string added to the link appears in the head.
//
// Build first, as for check:records:
//   CLOUDFLARE_ENV=preview VITE_SUPABASE_URL=https://supabase.invalid bunx vite build
// Run: TMPDIR=/var/tmp/... bun run check:share-pages (never /tmp on the HP). SHARE_CHECK_BROWSER=0 skips Chromium
// (CI's records job has no browser). SHARE_CHECK_DIST=<dist/server> runs against another build, to measure a base.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const dist = resolve(process.env.SHARE_CHECK_DIST || resolve(root, 'dist/server'))
const require = createRequire(resolve(root, 'package.json'))
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const wrangler = require('wrangler')

const failures = []
const check = (name, ok, detail = '') => {
    console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` (${detail})` : ''}`)
    if (!ok) failures.push(name)
}
const files = (dir) => readdirSync(dir, { recursive: true }).map((f) => join(dir, f)).filter((f) => statSync(f).isFile())

// Safety stop: a build that names a real Supabase project could reach it if interception failed.
const real = files(resolve(dist, '..')).filter((f) => /\.(m?js|html)$/.test(f) && /[a-z]{20}\.supabase\.co/.test(readFileSync(f, 'utf8')))
if (real.length) {
    console.log(`FAIL the build names a real Supabase host (${real.length} files); build with VITE_SUPABASE_URL=https://supabase.invalid`)
    process.exit(1)
}

const outbound = []
const logs = []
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
            outbound.push(`${url.host}${url.pathname}`)
            return new Response('refused by check-share-pages', { status: 599 })
        },
    }],
    handleStructuredLogs: (log) => logs.push(log),
}))
const origin = (await mf.ready).origin

// A stand-in session cookie in Supabase's own name: a page that read the session would call supabase.invalid.
// check-analytics.mjs's form: Supabase's key for supabase.invalid, an unexpired session. Proven live below: with it,
// /dashboard asks supabase.invalid for the user.
const SESSION = `sb-supabase-auth-token=base64-${Buffer.from(JSON.stringify({
    access_token: 'standin-access', token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: 'standin-refresh', user: { id: '00000000-0000-4000-8000-000000000001', aud: 'authenticated', role: 'authenticated' },
})).toString('base64url')}`
const settle = () => new Promise((r) => setTimeout(r, 400)) // background work and logs arrive after the answer
async function get(path, init = {}) {
    const seenOut = outbound.length
    const seenLogs = logs.length
    const res = await fetch(`${origin}${path}`, { redirect: 'manual', ...init })
    const body = await res.text()
    await settle()
    const record = logs.slice(seenLogs).map((l) => l.message).filter((m) => m.startsWith('{') && m.includes('"operation":"request"'))
        .map((m) => JSON.parse(m))[0]
    return { res, body, out: outbound.slice(seenOut), route: record?.route }
}

// The decision's tags, written out here rather than imported, so a change to the component cannot move both.
const IMAGE_URL = 'https://www.evolutioncombatives.com/evolution-combatives-share.png'
const IMAGE_TAGS = [
    ['og:image', IMAGE_URL],
    ['og:image:type', 'image/png'],
    ['og:image:width', '1566'],
    ['og:image:height', '820'],
    ['og:image:alt', 'Evolution Combatives logo'],
    ['twitter:card', 'summary_large_image'],
]
/** Every og:image* and twitter:* meta tag in a page's head, as [key, content] in document order. */
function imageTags(head) {
    return [...head.matchAll(/<meta\b[^>]*>/g)].map((m) => {
        const key = m[0].match(/\b(?:property|name)="((?:og:image|twitter:)[^"]*)"/)?.[1]
        return key ? [key, m[0].match(/\bcontent="([^"]*)"/)?.[1]] : null
    }).filter(Boolean)
}
const headOf = (body) => body.slice(0, Math.max(0, body.indexOf('</head>')))

try {
    // Interception is live: a token check reaches supabase.invalid, refused here.
    const probe = await get('/api/mobile/video/signed-url', {
        method: 'POST', body: '{"videoId":"x"}', headers: { 'content-type': 'application/json', authorization: 'Bearer standin' },
    })
    check('interception active (a token check reached supabase.invalid, refused here)', probe.out.some((o) => o.startsWith('supabase.invalid')), probe.out.join(', '))
    // Control: the stand-in session is one Supabase reads, so a page that read the session would make a request.
    const guarded = await get('/dashboard', { headers: { cookie: SESSION } })
    check('control: with the stand-in session, /dashboard asks supabase.invalid for the user', guarded.out.some((o) => o === 'supabase.invalid/auth/v1/user'), guarded.out.join(', '))

    const ID = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b'
    for (const kind of ['video', 'category', 'discipline', 'instructor']) {
        const link = `evolutioncombatives://${kind}/${ID}`
        for (const [who, headers] of [['signed out', {}], ['with a session cookie', { cookie: SESSION }]]) {
            const { res, body, out, route } = await get(`/${kind}/${ID}`, { headers })
            check(`${kind} ${who}: 200 HTML`, res.status === 200 && (res.headers.get('content-type') || '').includes('text/html'), `${res.status}`)
            check(`${kind} ${who}: no Set-Cookie`, res.headers.getSetCookie().length === 0, res.headers.getSetCookie().map((c) => c.split('=')[0]).join(', '))
            check(`${kind} ${who}: no outbound request`, out.length === 0, out.join(', '))
            const hrefs = [...body.matchAll(/<a\b[^>]*data-share-open-app[^>]*>/g)].map((a) => a[0].match(/href="([^"]*)"/)?.[1])
            check(`${kind} ${who}: "Open in the app" is exactly ${link}`, hrefs.length === 1 && hrefs[0] === link && body.includes('Open in the app'), hrefs.join(', '))
            check(`${kind} ${who}: says there is no store page and links none`, body.includes('not in the App Store or on Google Play') &&
                !/apps\.apple\.com|itunes\.apple\.com|play\.google\.com/.test(body))
            check(`${kind} ${who}: noindex`, /<meta[^>]*name="robots"[^>]*content="noindex"/.test(body))
            const titles = [...body.matchAll(/<title>([^<]*)<\/title>/g)].map((t) => t[1])
            const descriptions = [...body.matchAll(/<meta[^>]*name="description"[^>]*>/g)].length
            check(`${kind} ${who}: one fixed title and description, not the admin's`, titles.length === 1 && titles[0] === 'Evolution Combatives' &&
                descriptions === 1 && !body.includes('Admin dashboard for'), `${titles.join(' | ')}; ${descriptions} descriptions`)
            check(`${kind} ${who}: request record says page_share`, route === 'page_share', route)
            const tags = imageTags(headOf(body))
            check(`${kind} ${who}: exactly the six fixed preview-image tags`, JSON.stringify(tags) === JSON.stringify(IMAGE_TAGS),
                tags.map(([k, v]) => `${k}=${v}`).join(' | ') || 'none')
        }
        // Nothing from the URL: the id and an added query string stay out of the head, and the tags do not change.
        const MARKER = 'sharecheckmarker'
        const marked = await get(`/${kind}/${ID}?ref=${MARKER}&img=https%3A%2F%2Fexample.invalid%2Fx.png`)
        const head = headOf(marked.body)
        check(`${kind}: neither the id nor a query string appears in the head`, head.length > 0 && !head.includes(ID) &&
            !head.includes(MARKER) && !head.includes('example.invalid'))
        check(`${kind}: with a query string, the same six tags`, JSON.stringify(imageTags(head)) === JSON.stringify(IMAGE_TAGS))
    }

    // The picture itself, as a messenger fetches it: signed out, from the asset layer, its real size equal to the tags.
    {
        const seenOut = outbound.length
        const res = await fetch(`${origin}${new URL(IMAGE_URL).pathname}`, { redirect: 'manual' })
        const bytes = Buffer.from(await res.arrayBuffer())
        await settle()
        const out = outbound.slice(seenOut)
        const type = res.headers.get('content-type') || ''
        const png = bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) &&
            bytes.toString('latin1', 12, 16) === 'IHDR'
        const size = png ? `${bytes.readUInt32BE(16)}x${bytes.readUInt32BE(20)}` : 'not a PNG'
        const tag = (key) => IMAGE_TAGS.find(([k]) => k === key)[1]
        const want = `${tag('og:image:width')}x${tag('og:image:height')}`
        check('preview image signed out: 200 image/png', res.status === 200 && type.startsWith('image/png'), `${res.status} ${type}`)
        check('preview image: no Set-Cookie and no outbound request', res.headers.getSetCookie().length === 0 && out.length === 0, out.join(', '))
        check(`preview image: PNG header says ${want}, as the tags do`, size === want, size)
        // WhatsApp asks for under 600 KB (docs/share-links.md, decision 7).
        check('preview image: under 600 KB', bytes.length > 0 && bytes.length < 600 * 1024, `${bytes.length} bytes`)
    }

    // Not a UUID: a slug, and the app's own instructor route words, which would open its instructor screens, not a
    // profile (docs/share-links.md).
    const notUuid = [['a slug', '/discipline/bjj'], ...['tools', 'content', 'upload', 'analytics', 'students', 'qa']
        .map((word) => [`the app's route word ${word}`, `/instructor/${word}`])]
    for (const [name, path] of [['an id with a quote', '/video/abc%22onclick%3D1'], ['a 65-character id', `/category/${'a'.repeat(65)}`], ['a deeper path', `/video/${ID}/x`], ...notUuid]) {
        const { res, body, out } = await get(path)
        check(`${name}: 404, no link, no outbound`, res.status === 404 && !body.includes('evolutioncombatives://') && out.length === 0, `${res.status}`)
    }

    // The admin as on main.
    for (const path of ['/dashboard', '/users', '/videos', '/dashboard/content/videos']) {
        const { res } = await get(path)
        const location = res.headers.get('location') || ''
        check(`${path} signed out: 302 to /login`, res.status === 302 && location === `${origin}/login?redirectTo=${encodeURIComponent(path)}`, `${res.status} ${location.replace(origin, '')}`)
    }
    const api = await get('/api/content/videos')
    check('/api/content/videos signed out: 401', api.res.status === 401, `${api.res.status}`)

    if (process.env.SHARE_CHECK_BROWSER === '0') {
        console.log('SKIP browser half (SHARE_CHECK_BROWSER=0)')
    } else {
        const { chromium } = require('@playwright/test')
        const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined })
        try {
            for (const kind of ['video', 'category', 'discipline', 'instructor']) {
                const context = await browser.newContext()
                const page = await context.newPage()
                const requests = []
                const errors = []
                page.on('request', (r) => requests.push(r.url()))
                page.on('pageerror', (e) => errors.push(e.name))
                const seenOut = outbound.length
                await page.goto(`${origin}/${kind}/${ID}`)
                await page.waitForSelector('html[data-hydrated="true"]', { timeout: 15000 })
                await page.waitForTimeout(2000)
                const foreign = requests.filter((u) => new URL(u).origin !== origin)
                check(`browser ${kind}: every request to the Worker's own origin`, foreign.length === 0, foreign.map((u) => new URL(u).host).join(', '))
                check(`browser ${kind}: no cookie set`, (await context.cookies()).length === 0 && (await page.evaluate(() => document.cookie)) === '')
                check(`browser ${kind}: no outbound request from the Worker`, outbound.length === seenOut, outbound.slice(seenOut).join(', '))
                const href = await page.getAttribute('[data-share-open-app]', 'href')
                check(`browser ${kind}: hydrated link is exactly evolutioncombatives://${kind}/${ID}`, href === `evolutioncombatives://${kind}/${ID}`, href)
                check(`browser ${kind}: no page error`, errors.length === 0, errors.join(', '))
                await context.close()
            }
        } finally {
            await browser.close()
        }
    }
} finally {
    await mf.dispose()
}

console.log(failures.length ? `\n${failures.length} FAILED` : '\nALL PASS')
process.exit(failures.length ? 1 : 0)
