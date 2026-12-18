#!/usr/bin/env bun
/* global document -- these run inside page.evaluate in the browser */
// PROD-3563: drives the built routes in Chromium with no session (docs/signup-eligibility.md).
// Needs `VITE_SUPABASE_URL=https://supabase.invalid VITE_POSTHOG_KEY='' bun run build` output in dist/. No network:
// every request not for the app is answered by a stand-in or aborted.
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { URL } from 'node:url'
import { chromium } from '@playwright/test'

const SIGN_UP_ACCESS_NOTE = 'Anyone can create an account, but a new account has no admin access. A super admin must give it an admin role before you can sign in to this dashboard.'
const LOGIN_ACCESS_NOTE = 'A new account has no admin access until a super admin gives it an admin role.'

const require = createRequire(import.meta.url)
const dist = resolve('dist/server')
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')
const { Response } = globalThis

async function outboundService() {
    return new Response(null, { status: 599 })
}
const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: 0, handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist, outboundService,
        modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: {
            ...workerOptions.bindings, SUPABASE_URL: 'https://supabase.invalid', SUPABASE_ANON_KEY: 'standin',
            SUPABASE_SERVICE_ROLE_KEY: 'standin', STRIPE_SECRET_KEY: 'sk_test_standin',
        },
    }],
}))

const hydration = /hydrat|did not match|text content does not match|Minified React error #(418|419|422|423|425)\b/i
const pageErrors = []
const hydrationMessages = []
const otherConsoleErrors = []
const browserSupabase = []

// A new account as the database trigger makes it: a profile with no admin role (supabase/migrations, handle_new_user).
const newUser = { id: '00000000-0000-4000-8000-000000000001', email: 'new.person@example.invalid', aud: 'authenticated', role: 'authenticated' }
const newSession = {
    access_token: 'standin', refresh_token: 'standin', token_type: 'bearer', user: newUser,
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
}
const noRoleProfile = { id: newUser.id, email: newUser.email, full_name: 'New Person', admin_role: null, last_login_at: null }

// No cookie, no storage: a visitor with no session.
async function openPage(browser, origin, path) {
    const context = await browser.newContext({ baseURL: origin, serviceWorkers: 'block', viewport: { width: 1280, height: 900 }, colorScheme: 'light' })
    const page = await context.newPage()
    page.setDefaultTimeout(15000)
    // Every request the page makes that is not a plain read, to any host, and every rpc call: what a submit may write.
    const writes = []
    page.on('request', request => {
        const url = new URL(request.url())
        if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method()) || url.pathname.includes('/rpc/')) writes.push(request.method() + ' ' + url.origin + url.pathname)
    })
    const tag = path
    page.on('pageerror', error => pageErrors.push(tag + ': ' + error.message))
    page.on('console', message => {
        if (!['error', 'warning'].includes(message.type())) return
        const text = message.text()
        if (hydration.test(text)) hydrationMessages.push(tag + ': ' + text.slice(0, 300))
        else if (message.type() === 'error' && !/Failed to load resource/.test(text)) otherConsoleErrors.push(tag + ': ' + text.slice(0, 200))
    })
    await page.routeWebSocket('**/*', socket => socket.close())
    await page.route('**/*', route => {
        const url = new URL(route.request().url())
        if (url.origin === 'https://supabase.invalid') {
            browserSupabase.push(route.request().method() + ' ' + url.pathname)
            if (url.pathname === '/auth/v1/signup') return route.fulfill({ json: { ...newUser, identities: [{}], user_metadata: { full_name: 'New Person' } } })
            if (url.pathname === '/auth/v1/token') return route.fulfill({ json: newSession })
            if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, body: '' })
            if (url.pathname === '/auth/v1/user') return route.fulfill({ json: newUser })
            if (url.pathname === '/rest/v1/profiles') return route.fulfill({ json: noRoleProfile })
            return route.fulfill({ json: [] })
        }
        return url.origin === origin ? route.continue() : route.abort()
    })
    return { page, context, writes }
}
const hydrated = page => page.waitForFunction(() => document.documentElement.dataset.hydrated === 'true')

async function eligibilityCase(browser, origin) {
    // Sign-up: the page says what it says, and a submit does what the copy says: an account, then Sign In.
    let { page, context, writes } = await openPage(browser, origin, '/sign-up')
    await page.goto('/sign-up')
    await hydrated(page)
    await page.getByText(SIGN_UP_ACCESS_NOTE, { exact: true }).waitFor()
    await page.getByText('Authorized personnel only. All access is monitored and logged.').waitFor()
    await page.getByLabel('Full Name').fill('New Person')
    await page.getByLabel('Email Address').fill(newUser.email)
    await page.getByLabel('Password', { exact: true }).fill('Passw0rdOK')
    await page.getByLabel('Confirm Password').fill('Passw0rdOK')
    writes.length = 0
    await page.getByRole('button', { name: 'Create Account', exact: true }).click()
    await page.getByText('Account created!').waitFor()
    await page.getByText('Please check your email to confirm your account before signing in.').waitFor()
    await page.waitForURL(/\/login\?message=check_email$/, { timeout: 8000 })
    assert.deepEqual(writes, ['POST https://supabase.invalid/auth/v1/signup'], 'the sign-up submit made other writes or rpc calls: ' + JSON.stringify(writes))
    console.log('PASS /sign-up copy', JSON.stringify(SIGN_UP_ACCESS_NOTE), '; submit → "Account created!" toast → /login?message=check_email; the only write or rpc request the page made is ' + JSON.stringify(writes))
    await context.close()

    // Login: the hint, then an account with no admin role (what a new sign-up is) is refused and signed out.
    ;({ page, context } = await openPage(browser, origin, '/login'))
    await page.goto('/login')
    await hydrated(page)
    await page.getByText(LOGIN_ACCESS_NOTE, { exact: true }).waitFor()
    await page.getByText('Authorized personnel only. All access is monitored and logged.').waitFor()
    await page.getByLabel('Email Address').fill(newUser.email)
    await page.getByLabel('Password', { exact: true }).fill('Passw0rdOK')
    browserSupabase.length = 0
    await page.getByRole('button', { name: 'Sign In', exact: true }).click()
    await page.getByText('Access denied. This account does not have admin privileges.').waitFor()
    assert.ok(browserSupabase.includes('POST /auth/v1/logout'), 'the refused account was not signed out: ' + browserSupabase)
    assert.equal(new URL(page.url()).pathname, '/login')
    console.log('PASS /login hint', JSON.stringify(LOGIN_ACCESS_NOTE), '; a signed-up account with admin_role null: "Access denied…" and signed out (logout call seen), stays on /login')
    await context.close()

    // The guard still sends a visitor with no session away from an admin page, and the new routes did not widen it.
    ;({ page, context } = await openPage(browser, origin, '/'))
    for (const path of ['/dashboard', '/users', '/qa']) {
        const r = await page.request.get(path, { maxRedirects: 0 })
        assert.equal(r.status(), 302, path + ' with no session')
        assert.match(r.headers().location, /\/login\?redirectTo=/, path + ' redirect')
    }
    console.log('PASS guard unchanged: /dashboard, /users, /qa with no session → 302 /login?redirectTo=…')
    await context.close()
}

let browser
try {
    const { origin } = await mf.ready
    browser = await chromium.launch()
    await eligibilityCase(browser, origin)
    assert.deepEqual(pageErrors, [], 'page errors: ' + JSON.stringify(pageErrors))
    assert.deepEqual(hydrationMessages, [], 'hydration warnings: ' + JSON.stringify(hydrationMessages))
    assert.deepEqual(otherConsoleErrors, [], 'console errors: ' + JSON.stringify(otherConsoleErrors))
    console.log('PASS no page errors, hydration warnings or console errors on any page driven')
} finally {
    await browser?.close()
    await mf.dispose()
}
