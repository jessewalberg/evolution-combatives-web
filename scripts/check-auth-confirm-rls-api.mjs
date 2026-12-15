/* global URL, Request, Response, Buffer, fetch, window, document */
// Executable verification for PROD-3180, PROD-3182, PROD-3183, and /auth/confirm <main> (PROD-3082).
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium, webkit } from '@playwright/test'
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { unstable_getMiniflareWorkerOptions } from 'wrangler'
import { csrfProtection } from '../src/lib/csrf-protection.ts'

const root = resolve(import.meta.dirname, '..')
const dist = resolve(root, 'dist/server')
const require = createRequire(resolve(root, 'package.json'))
const axeScriptPath = require.resolve('axe-core/axe.min.js')

const VALID_UUID = '00000000-0000-4000-8000-000000000001'
const VALID_STREAM_ID = '0123456789abcdef0123456789abcdef'
const ADMIN_USER = {
    id: '00000000-0000-4000-8000-000000000900',
    email: 'admin@example.invalid',
    aud: 'authenticated',
    role: 'authenticated',
}

// ---------------------------------------------------------------------------
// 1. Direct CSRF middleware check (PROD-3183)
// ---------------------------------------------------------------------------
{
    const signedUrlReq = new Request('https://evolutioncombatives.invalid/api/video/signed-url', {
        method: 'POST',
        headers: {
            authorization: 'Bearer test-token',
            'content-type': 'application/json',
        },
        body: JSON.stringify({ videoId: VALID_STREAM_ID }),
    })
    assert.equal(csrfProtection(signedUrlReq), null, 'Bearer POST /api/video/signed-url must bypass CSRF')

    const categoriesReq = new Request('https://evolutioncombatives.invalid/api/content/categories', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Test', slug: 'test', discipline_id: VALID_UUID }),
    })
    const categoriesRes = csrfProtection(categoriesReq)
    assert.ok(categoriesRes instanceof Response, 'POST /api/content/categories without CSRF must return a Response')
    assert.equal(categoriesRes.status, 403, 'POST /api/content/categories without CSRF must return 403')
    console.log('PASS direct csrfProtection allows Bearer POST /api/video/signed-url and blocks un-tokened POST /api/content/categories (403)')
}

// ---------------------------------------------------------------------------
// 2. SQL migration audit (PROD-3182)
// ---------------------------------------------------------------------------
{
    const migrationsDir = resolve(root, 'supabase/migrations')
    const migrationFiles = readdirSync(migrationsDir)
        .filter((f) => f.endsWith('.sql'))
        .sort()

    const tableColumns = new Map()
    const policies = new Map() // key: `${table}::${policyName}` -> { table, name, sql }

    const addColumn = (table, col) => {
        if (!tableColumns.has(table)) tableColumns.set(table, new Set())
        tableColumns.get(table).add(col)
    }

    for (const file of migrationFiles) {
        const sql = readFileSync(join(migrationsDir, file), 'utf8')
        // Strip SQL line comments
        const cleaned = sql.replace(/--[^\n]*/g, '')

        // Extract CREATE TABLE columns
        for (const match of cleaned.matchAll(/CREATE TABLE(?:\s+IF NOT EXISTS)?\s+"?public"?\."?([a-z_]+)"?\s*\(([\s\S]*?)\);/gi)) {
            const table = match[1].toLowerCase()
            for (const line of match[2].split('\n')) {
                const colMatch = line.trim().match(/^"?([a-z_][a-z0-9_]*)"?\s+(?:"?[a-z]+|timestamp|boolean|integer|bigint|uuid|text|jsonb|inet)/i)
                if (colMatch && !['constraint', 'primary', 'foreign', 'unique', 'check'].includes(colMatch[1].toLowerCase())) {
                    addColumn(table, colMatch[1].toLowerCase())
                }
            }
        }

        // Extract ALTER TABLE ... ADD COLUMN
        for (const match of cleaned.matchAll(/ALTER TABLE\s+"?public"?\."?([a-z_]+)"?([\s\S]*?);/gi)) {
            const table = match[1].toLowerCase()
            for (const colMatch of match[2].matchAll(/ADD COLUMN(?:\s+IF NOT EXISTS)?\s+"?([a-z_][a-z0-9_]*)"?/gi)) {
                addColumn(table, colMatch[1].toLowerCase())
            }
        }

        // Replay statements in order for DROP POLICY / CREATE POLICY
        const statements = cleaned.split(';')
        for (const rawStmt of statements) {
            const stmt = rawStmt.trim()
            if (!stmt) continue

            const dropMatch = stmt.match(/^DROP POLICY(?:\s+IF EXISTS)?\s+"([^"]+)"\s+ON\s+"?public"?\."?([a-z_]+)"?/i)
            if (dropMatch) {
                policies.delete(`${dropMatch[2].toLowerCase()}::${dropMatch[1]}`)
                continue
            }

            const createMatch = stmt.match(/^CREATE POLICY\s+"([^"]+)"\s+ON\s+"?public"?\."?([a-z_]+)"?([\s\S]*)$/i)
            if (createMatch) {
                const name = createMatch[1]
                const table = createMatch[2].toLowerCase()
                policies.set(`${table}::${name}`, { table, name, body: createMatch[3].replace(/\s+/g, ' ').trim() })
            }
        }
    }

    // Verify content tables restrict management to super_admin + content_admin (both USING and WITH CHECK)
    for (const [table, policyName, publicSelectName] of [
        ['videos', 'Admins can manage videos', 'Anyone can view published videos'],
        ['categories', 'Admins can manage categories', 'Anyone can view categories'],
        ['disciplines', 'Admins can manage disciplines', 'Anyone can view disciplines'],
        ['instructors', 'Admins can manage instructors', 'Anyone can view instructors'],
    ]) {
        const active = policies.get(`${table}::${policyName}`)
        assert.ok(active, `Missing active policy "${policyName}" on public.${table}`)
        assert.match(active.body, /\bFOR ALL\b/i, `${policyName} must apply FOR ALL`)
        assert.match(active.body, /\bTO authenticated\b/i, `${policyName} must target TO authenticated`)
        assert.match(
            active.body,
            /USING\s*\(\s*public\.current_user_has_admin_role\s*\(\s*ARRAY\['super_admin',\s*'content_admin'\]\s*\)\s*\)/i,
            `${policyName} USING clause must require super_admin or content_admin`
        )
        assert.match(
            active.body,
            /WITH CHECK\s*\(\s*public\.current_user_has_admin_role\s*\(\s*ARRAY\['super_admin',\s*'content_admin'\]\s*\)\s*\)/i,
            `${policyName} WITH CHECK clause must require super_admin or content_admin`
        )
        assert.ok(!/IS NOT NULL/i.test(active.body), `${policyName} must not use admin_role IS NOT NULL`)
        assert.ok(!/support_admin/i.test(active.body), `${policyName} must not grant access to support_admin`)

        const publicRead = policies.get(`${table}::${publicSelectName}`)
        assert.ok(publicRead, `Public read policy "${publicSelectName}" on public.${table} must remain intact`)
    }

    // Verify answers member SELECT policy and column references
    const questionsCols = tableColumns.get('questions') || new Set()
    const answersCols = tableColumns.get('answers') || new Set()
    assert.ok(questionsCols.has('id') && questionsCols.has('user_id'), 'public.questions must have id and user_id columns')
    assert.ok(answersCols.has('question_id'), 'public.answers must have question_id column')

    const memberAnswersPolicy = policies.get('answers::Users can view answers to own questions')
    assert.ok(memberAnswersPolicy, 'Missing policy "Users can view answers to own questions" on public.answers')
    assert.match(memberAnswersPolicy.body, /\bFOR SELECT\b/i, 'Member answers policy must be FOR SELECT')
    assert.match(memberAnswersPolicy.body, /\bTO authenticated\b/i, 'Member answers policy must target TO authenticated')
    assert.match(
        memberAnswersPolicy.body,
        /EXISTS\s*\(\s*SELECT 1 FROM public\.questions q WHERE q\.id = answers\.question_id AND q\.user_id = auth\.uid\(\)\s*\)/i,
        'Member answers policy must scope answers to questions owned by auth.uid()'
    )
    assert.ok(policies.has('answers::Admins can manage answers'), 'Admin answers policy must remain intact')
    console.log('PASS SQL migration audit: content RLS restricted to super_admin/content_admin and member answers SELECT policy verified')
}

// ---------------------------------------------------------------------------
// 3. Built Worker handler validation + Playwright Chromium & WebKit checks
// ---------------------------------------------------------------------------
const builtCfg = JSON.parse(readFileSync(join(dist, 'wrangler.json'), 'utf8'))
const supabaseHost = new URL(builtCfg.vars?.VITE_SUPABASE_URL || 'https://supabase.invalid').host
const cookieRefs = [...new Set(['supabase', supabaseHost.split('.')[0]])]

const { workerOptions } = unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
delete workerOptions.ratelimits

const chunks = readdirSync(dist, { recursive: true })
    .filter((f) => /\.m?js$/.test(f) && f !== 'index.js')
    .sort()

let dataOrCloudflareCalls = 0

function outboundStub(request) {
    const url = new URL(request.url)
    const jr = (body, status = 200) =>
        new Response(JSON.stringify(body), {
            status,
            headers: { 'content-type': 'application/json' },
        })

    if (url.host !== supabaseHost && url.host !== 'supabase.invalid') {
        dataOrCloudflareCalls++
        return jr({ error: 'unexpected external call' }, 599)
    }

    if (url.pathname === '/auth/v1/user') {
        const auth = request.headers.get('authorization') || ''
        if (auth === 'Bearer standin-admin-token') {
            return jr(ADMIN_USER)
        }
        return jr({ message: 'Invalid token' }, 401)
    }

    if (url.pathname === '/rest/v1/profiles') {
        const profile = {
            ...ADMIN_USER,
            admin_role: 'super_admin',
            last_login_at: new Date().toISOString(),
        }
        const accept = request.headers.get('accept') || ''
        return jr(accept.includes('vnd.pgrst.object') ? profile : [profile])
    }

    // Any call to content/videos/categories/disciplines tables counts as reaching Supabase data
    dataOrCloudflareCalls++
    return jr([])
}

const mf = new Miniflare(
    convertV4MiniflareOptions({
        host: '127.0.0.1',
        port: randomInt(25000, 55001),
        handleStructuredLogs: () => {},
        workers: [
            {
                ...workerOptions,
                name: 'app',
                modulesRoot: dist,
                modules: ['index.js', ...chunks].map((f) => ({ type: 'ESModule', path: join(dist, f) })),
                bindings: {
                    ...workerOptions.bindings,
                    SUPABASE_URL: `https://${supabaseHost}`,
                    SUPABASE_ANON_KEY: 'standin',
                    SUPABASE_SERVICE_ROLE_KEY: 'standin-service',
                    CLOUDFLARE_ACCOUNT_ID: 'acct-standin',
                    CLOUDFLARE_API_TOKEN: 'cf-token-standin',
                    CLOUDFLARE_CUSTOMER_SUBDOMAIN: 'customer-standin.cloudflarestream.com',
                },
                outboundService: async (req) => outboundStub(req),
            },
        ],
    })
)

const browsers = []
try {
    const { origin } = await mf.ready

    // Build admin auth cookie + CSRF cookie/token
    const session = {
        access_token: 'standin-admin-token',
        refresh_token: 'standin-refresh',
        user: ADMIN_USER,
        token_type: 'bearer',
        expires_in: 3600,
        expires_at: Math.floor(Date.now() / 1000) + 3600,
    }
    const encodedSession = `base64-${Buffer.from(JSON.stringify(session)).toString('base64url')}`
    const authCookies = cookieRefs.map((ref) => `sb-${ref}-auth-token=${encodedSession}`).join('; ')

    const csrfRes = await fetch(`${origin}/api/csrf-token`, { headers: { cookie: authCookies } })
    assert.equal(csrfRes.status, 200, 'CSRF token endpoint must return 200')
    const csrfCookie = csrfRes.headers.get('set-cookie').split(';')[0]
    const { csrfToken } = await csrfRes.json()

    const authedHeaders = {
        cookie: `${authCookies}; ${csrfCookie}`,
        'x-csrf-token': csrfToken,
        'content-type': 'application/json',
    }
    const unauthHeaders = {
        cookie: csrfCookie,
        'x-csrf-token': csrfToken,
        'content-type': 'application/json',
    }

    // 3a. Worker-level CSRF check for Bearer POST /api/video/signed-url (must reach 401 auth, never 403 CSRF)
    const bearerSignedUrlRes = await fetch(`${origin}/api/video/signed-url`, {
        method: 'POST',
        headers: {
            authorization: 'Bearer invalid-token',
            'content-type': 'application/json',
        },
        body: JSON.stringify({ videoId: VALID_STREAM_ID }),
    })
    assert.equal(
        bearerSignedUrlRes.status,
        401,
        `Bearer POST /api/video/signed-url should bypass CSRF and hit Bearer auth (401), got ${bearerSignedUrlRes.status}`
    )

    // 3b. Unauthenticated probes MUST return 401 before ID/JSON validation
    const unauthCases = [
        ['POST', '/api/content/categories', '{bad'],
        ['GET', '/api/content/categories/not-a-uuid'],
        ['PUT', '/api/content/categories/not-a-uuid', '{bad'],
        ['DELETE', '/api/content/categories/not-a-uuid'],
        ['POST', '/api/content/categories/merge', '{bad'],
        ['POST', '/api/content/categories/reorder', '{bad'],
        ['POST', '/api/content/disciplines', '{bad'],
        ['GET', '/api/content/disciplines/not-a-uuid'],
        ['PUT', '/api/content/disciplines/not-a-uuid', '{bad'],
        ['DELETE', '/api/content/disciplines/not-a-uuid'],
        ['POST', '/api/cloudflare/upload', '{bad'],
        ['POST', '/api/video-processing/sync-single', '{bad'],
        ['POST', '/api/video-processing/update-status', '{bad'],
    ]
    for (const [method, path, body] of unauthCases) {
        const res = await fetch(`${origin}${path}`, {
            method,
            headers: unauthHeaders,
            ...(body !== undefined ? { body } : {}),
        })
        assert.equal(res.status, 401, `Unauthenticated ${method} ${path} expected 401, got ${res.status}`)
    }
    console.log(`PASS unauthenticated probes (${unauthCases.length} endpoints) return 401 before validation`)

    // 3c. Authenticated malformed JSON, non-object JSON, invalid UUIDs, and invalid Stream IDs MUST return 400 before DB/Cloudflare
    const callsBefore = dataOrCloudflareCalls
    const badInputCases = [
        ['POST', '/api/content/categories', '{bad'],
        ['POST', '/api/content/categories', 'null'],
        ['POST', '/api/content/categories', '[]'],
        ['POST', '/api/content/categories', JSON.stringify({ name: 'Cat', slug: 'cat', discipline_id: 'not-a-uuid' })],
        ['GET', '/api/content/categories/not-a-uuid'],
        ['PUT', '/api/content/categories/not-a-uuid', JSON.stringify({ name: 'Cat' })],
        ['PUT', `/api/content/categories/${VALID_UUID}`, '{bad'],
        ['PUT', `/api/content/categories/${VALID_UUID}`, 'null'],
        ['PUT', `/api/content/categories/${VALID_UUID}`, JSON.stringify({ discipline_id: 'not-a-uuid' })],
        ['DELETE', '/api/content/categories/not-a-uuid'],
        ['POST', '/api/content/categories/merge', '{bad'],
        ['POST', '/api/content/categories/merge', '[]'],
        ['POST', '/api/content/categories/merge', JSON.stringify({ targetId: 'not-a-uuid', sourceIds: [VALID_UUID] })],
        ['POST', '/api/content/categories/merge', JSON.stringify({ targetId: VALID_UUID, sourceIds: ['not-a-uuid'] })],
        ['POST', '/api/content/categories/reorder', '{bad'],
        ['POST', '/api/content/categories/reorder', 'null'],
        ['POST', '/api/content/categories/reorder', JSON.stringify({ reorderData: [null] })],
        ['POST', '/api/content/categories/reorder', JSON.stringify({ reorderData: [{ id: 'not-a-uuid', sort_order: 1 }] })],
        ['POST', '/api/content/disciplines', '{bad'],
        ['POST', '/api/content/disciplines', '[]'],
        ['GET', '/api/content/disciplines/not-a-uuid'],
        ['PUT', '/api/content/disciplines/not-a-uuid', JSON.stringify({ name: 'Disc' })],
        ['PUT', `/api/content/disciplines/${VALID_UUID}`, '{bad'],
        ['DELETE', '/api/content/disciplines/not-a-uuid'],
        ['POST', '/api/cloudflare/upload', '{bad'],
        ['POST', '/api/cloudflare/upload', 'null'],
        ['POST', '/api/cloudflare/upload', JSON.stringify({ action: 'checkUploadStatus', streamId: 'bad-stream-id' })],
        ['POST', '/api/cloudflare/upload', JSON.stringify({ action: 'retryProcessing', videoId: 'bad-stream-id' })],
        ['POST', '/api/cloudflare/upload', JSON.stringify({ action: 'generateAdminPreviewUrl', videoId: 'bad-stream-id' })],
        ['POST', '/api/cloudflare/upload', JSON.stringify({ action: 'generateThumbnailUrl', videoId: 123 })],
        ['POST', '/api/video-processing/sync-single', '{bad'],
        ['POST', '/api/video-processing/sync-single', JSON.stringify({ videoId: 'not-a-uuid' })],
        ['POST', '/api/video-processing/update-status', '{bad'],
        ['POST', '/api/video-processing/update-status', JSON.stringify({ cloudflareVideoId: 'bad-stream-id', updateData: { processing_status: 'ready' } })],
        ['POST', '/api/video-processing/update-status', JSON.stringify({ cloudflareVideoId: VALID_STREAM_ID, updateData: null })],
    ]
    for (const [method, path, body] of badInputCases) {
        const res = await fetch(`${origin}${path}`, {
            method,
            headers: authedHeaders,
            ...(body !== undefined ? { body } : {}),
        })
        assert.equal(res.status, 400, `Authenticated ${method} ${path} (${body ?? ''}) expected 400, got ${res.status}`)
        const payload = await res.json()
        assert.equal(payload.success, false, `${method} ${path} expected success:false`)
    }
    assert.equal(
        dataOrCloudflareCalls,
        callsBefore,
        `Invalid requests must return 400 before hitting Supabase/Cloudflare (saw ${dataOrCloudflareCalls - callsBefore} calls)`
    )
    console.log(`PASS invalid JSON/UUID/Stream ID inputs (${badInputCases.length} cases) return 400 before DB/Cloudflare`)

    // 3d. Playwright Chromium + WebKit verification of /auth/confirm (PROD-3180 + PROD-3082)
    const secrets = ['secret_hash_123', 'secret_code_456', 'secret_at_789', 'secret_rt_012']
    const confirmUrls = [
        '/auth/confirm?token_hash=secret_hash_123&type=signup',
        '/auth/confirm?code=secret_code_456',
        '/auth/confirm#access_token=secret_at_789&refresh_token=secret_rt_012',
    ]

    for (const [engineName, launcher] of [
        ['chromium', chromium],
        ['webkit', webkit],
    ]) {
        const browser = await launcher.launch()
        browsers.push(browser)

        for (const targetPath of confirmUrls) {
            const context = await browser.newContext()
            const page = await context.newPage()
            await page.addInitScript({ path: axeScriptPath })
            const consoleMessages = []

            page.on('console', async (msg) => {
                consoleMessages.push(msg.text())
                for (const arg of msg.args()) {
                    try {
                        const val = await arg.jsonValue()
                        consoleMessages.push(typeof val === 'string' ? val : JSON.stringify(val))
                    } catch {
                        // Ignore non-serializable handles
                    }
                }
            })

            await page.route('**/*', async (route) => {
                const reqUrl = new URL(route.request().url())
                if (reqUrl.origin === origin) return route.continue()
                if (reqUrl.host === supabaseHost || reqUrl.host === 'supabase.invalid') {
                    return route.fulfill({
                        status: 400,
                        contentType: 'application/json',
                        body: JSON.stringify({ error: 'invalid_grant', error_description: 'Invalid token' }),
                    })
                }
                return route.abort()
            })

            await page.goto(`${origin}${targetPath}`, { waitUntil: 'domcontentloaded' })

            // Wait for URL scrubbing
            await page.waitForFunction(
                () =>
                    window.location.pathname === '/auth/confirm' &&
                    window.location.search === '' &&
                    window.location.hash === '',
                null,
                { timeout: 10000 }
            )

            // Wait for verification state to settle into error UI
            await page.getByText('Verification Failed', { exact: true }).waitFor({ timeout: 10000 })

            const loc = await page.evaluate(() => ({
                pathname: window.location.pathname,
                search: window.location.search,
                hash: window.location.hash,
            }))
            assert.deepEqual(loc, { pathname: '/auth/confirm', search: '', hash: '' }, `${engineName} ${targetPath} URL not scrubbed`)

            const domText = await page.evaluate(() => `${document.body.innerText}\n${document.documentElement.outerHTML}`)
            const allConsole = consoleMessages.join('\n')
            for (const secret of secrets) {
                assert.ok(!allConsole.includes(secret), `${engineName} ${targetPath} leaked ${secret} to console`)
                assert.ok(!domText.includes(secret), `${engineName} ${targetPath} leaked ${secret} to DOM`)
            }

            // Verify <main id="main-content"> and axe-core landmark-one-main = 0 violations
            assert.equal(
                await page.locator('main#main-content').count(),
                1,
                `${engineName} ${targetPath} missing <main id="main-content">`
            )
            const axeResult = await page.evaluate(async () => {
                return window.axe.run(document, { runOnly: ['landmark-one-main'] })
            })
            assert.equal(
                axeResult.violations.length,
                0,
                `${engineName} ${targetPath} axe landmark-one-main violations: ${JSON.stringify(axeResult.violations)}`
            )

            await context.close()
        }
        console.log(`PASS ${engineName}: /auth/confirm scrubbed all 3 token flows, 0 token leaks in console/DOM, axe landmark-one-main clean`)
    }
} finally {
    await Promise.all(browsers.map((b) => b.close().catch(() => {})))
    await mf.dispose()
}

console.log('ALL AUTH-CONFIRM, RLS, AND API VALIDATION CHECKS PASSED')
