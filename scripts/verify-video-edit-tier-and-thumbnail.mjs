#!/usr/bin/env bun
// PROD-3485 / PROD-3486: drives the built /dashboard/content/videos/$id/edit route in Chromium.
// Needs `vite build` output in dist/ (docs/video-edit-tier-and-thumbnail.md). No network: every
// request not for the app is answered by a stand-in or aborted.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { URL } from 'node:url'
import { chromium, expect } from '@playwright/test'
import { adminProfileFixture, categoryFixture, videoFixture } from '../e2e/visual/fixtures.ts'
import { normalizeVideoTier, videoEditSchema } from '../src/lib/form-schemas/video-edit.ts'

const { id } = videoFixture
const stored = 'https://supabase.invalid/storage/v1/object/public/video-thumbnails/' + id + '.jpg'
const signed = 'https://customer-standin.cloudflarestream.com/token/thumbnails/thumbnail.jpg'
const guidance = 'Generated automatically from Cloudflare Stream when ready, or via Sync Status in Video Processing.'
const tierLabels = [['none', 'Free'], ['tier1', 'Tier 1 ($19.99)'], ['tier2', 'Tier 2 ($29.99)'], ['tier3', 'Tier 3 ($39.99)']]
const base = {
    title: videoFixture.title, description: videoFixture.description, categoryId: videoFixture.category_id,
    isPublished: videoFixture.is_published,
}

// Schema level: the four canonical values parse, legacy values are rejected, nothing unknown becomes Free.
for (const [raw, expected] of [
    ['none', 'none'], ['tier1', 'tier1'], ['basic', 'tier1'], ['beginner', 'tier1'], ['tier2', 'tier2'],
    ['intermediate', 'tier2'], ['tier3', 'tier3'], ['advanced', 'tier3'],
    ['unknown', undefined], ['', undefined], [null, undefined], [undefined, undefined], [0, undefined],
]) {
    assert.equal(normalizeVideoTier(raw), expected, 'normalizeVideoTier(' + String(raw) + ')')
}
for (const legacy of ['beginner', 'intermediate', 'advanced']) {
    assert.equal(videoEditSchema.safeParse({ ...base, subscriptionTierRequired: legacy }).success, false)
}
assert.equal(videoEditSchema.safeParse(base).success, true, 'an unset tier must validate')
assert.ok(!('customThumbnail' in videoEditSchema.shape))
console.log('PASS schema: aliases map, unknown stays unset, legacy raw values still rejected')

const require = createRequire(import.meta.url)
const dist = resolve('dist/server')
const user = { id: adminProfileFixture.id, email: 'admin@example.invalid', aud: 'authenticated', role: 'authenticated' }
const session = {
    access_token: 'standin', refresh_token: 'standin', token_type: 'bearer', user,
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
}
const profile = { ...adminProfileFixture, last_login_at: new Date().toISOString() }
const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')
const { Response } = globalThis

let video
let patches
const unhandled = []
async function outboundService(request) {
    const url = new URL(request.url)
    if (url.origin === 'https://supabase.invalid') {
        if (url.pathname === '/auth/v1/user') return Response.json(user)
        if (url.pathname === '/rest/v1/profiles') return Response.json(profile)
        if (url.pathname === '/rest/v1/categories') return Response.json([categoryFixture])
        if (url.pathname === '/rest/v1/videos' && url.searchParams.get('id') === 'eq.' + id) {
            if (request.method === 'PATCH') {
                const body = await request.json()
                patches.push(body)
                Object.assign(video, body)
            }
            return Response.json(video)
        }
    }
    unhandled.push(request.method + ' ' + url.origin + url.pathname)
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

const pageErrors = []
async function openEditor(browser, origin, { signedThumbnail }) {
    const page = await browser.newPage({ baseURL: origin, serviceWorkers: 'block' })
    page.setDefaultTimeout(15000)
    page.on('pageerror', error => pageErrors.push(error.message))
    await page.context().addCookies([{
        url: origin, name: 'sb-supabase-auth-token',
        value: 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url'),
    }])
    await page.routeWebSocket('**/*', socket => socket.close())
    await page.route('**/*', route => {
        const url = new URL(route.request().url())
        if (url.href === 'https://supabase.invalid/auth/v1/user') return route.fulfill({ json: user })
        // useAuth reads the profile and subscriptions from the browser; answer them like the Worker's stand-in.
        if (url.origin === 'https://supabase.invalid' && url.pathname === '/rest/v1/profiles') return route.fulfill({ json: profile })
        if (url.origin === 'https://supabase.invalid' && url.pathname === '/rest/v1/subscriptions') return route.fulfill({ json: [] })
        return url.origin === origin ? route.continue() : route.abort()
    })
    // The preview and thumbnail tokens come from Stream through this route; answer it locally.
    await page.route(origin + '/api/cloudflare/upload', route => {
        const { action } = route.request().postDataJSON()
        if (action === 'generateThumbnailUrl' && signedThumbnail) {
            return route.fulfill({ json: { success: true, data: { thumbnailUrl: signed } } })
        }
        return route.fulfill({ status: 502, json: { success: false, error: 'Stream unavailable' } })
    })
    const log = []
    page.on('console', message => { if (message.type() === 'error') log.push('console: ' + message.text().slice(0, 300)) })
    page.on('requestfailed', request => log.push('failed: ' + request.url().slice(0, 160)))
    page.on('response', response => { if (response.status() >= 400) log.push(response.status() + ' ' + response.url().slice(0, 160)) })
    await page.goto('/dashboard/content/videos/' + id + '/edit')
    try {
        await page.getByRole('heading', { name: 'Edit Video', exact: true }).waitFor()
    } catch (error) {
        const text = await page.locator('body').innerText().catch(() => '(no body)')
        console.error('LOAD FAILED', page.url(), '\nbody:', text.slice(0, 500), '\nlog:', log, '\nunhandled:', [...new Set(unhandled)])
        throw error
    }
    return page
}

async function save(page, origin) {
    const [response] = await Promise.all([
        page.waitForResponse(r => r.url() === origin + '/api/admin/content' && r.request().method() === 'POST'),
        page.getByRole('button', { name: 'Save Changes' }).click(),
    ])
    assert.equal(response.status(), 200, 'save answered ' + response.status())
    const { action, videoId, updates } = response.request().postDataJSON()
    assert.equal(action, 'updateVideo')
    assert.equal(videoId, id)
    assert.equal(patches.length, 1, 'exactly one Supabase PATCH')
    return { updates, patch: patches[0] }
}

function startVideo(overrides, { omitTier = false } = {}) {
    video = { ...videoFixture, thumbnail_url: null, ...overrides }
    if (omitTier) delete video.tier_required
    patches = []
}

const editedTitle = 'Defensive Tactics Module 1 edited'
async function tierCase(browser, origin, label, stored_tier, { omitTier = false, expectSelected, expectSaved }) {
    startVideo({ tier_required: stored_tier }, { omitTier })
    const page = await openEditor(browser, origin, { signedThumbnail: false })
    const tier = page.getByRole('combobox', { name: 'Required Tier', exact: true })
    await expect(tier).toBeVisible()
    assert.deepEqual(
        await tier.locator('option').evaluateAll(options => options.map(o => [o.value, o.label])),
        [['', 'Select required tier'], ...tierLabels], label + ' options')
    const hint = page.getByText('No tier is set for this video.', { exact: false })
    if (expectSelected === undefined) {
        await expect(tier).toHaveValue('')
        await expect(hint).toBeVisible()
    } else {
        await expect(tier).toHaveValue(expectSelected)
        await expect(hint).toHaveCount(0)
    }
    await page.getByRole('textbox', { name: 'Title', exact: true }).fill(editedTitle)
    const { updates, patch } = await save(page, origin)
    assert.equal(updates.title, editedTitle)
    assert.ok(!('customThumbnail' in updates) && !('thumbnail_url' in updates), label + ' sent no thumbnail field')
    if (expectSaved === undefined) {
        assert.ok(!('tier_required' in updates), label + ' request must not carry tier_required: ' + JSON.stringify(updates))
        assert.ok(!('tier_required' in patch), label + ' Supabase PATCH must not carry tier_required')
        assert.equal(video.tier_required, omitTier ? undefined : stored_tier, label + ' stored tier changed')
    } else {
        assert.equal(updates.tier_required, expectSaved, label + ' request tier')
        assert.equal(patch.tier_required, expectSaved, label + ' Supabase PATCH tier')
        assert.equal(video.tier_required, expectSaved)
    }
    console.log('PASS', label, '→ select', JSON.stringify(expectSelected ?? '(unset)'),
        'saved', expectSaved === undefined ? 'no tier_required key' : expectSaved)
    await page.close()
}

async function chooseCase(browser, origin, label, stored_tier, choice, expectSaved) {
    startVideo({ tier_required: stored_tier })
    const page = await openEditor(browser, origin, { signedThumbnail: false })
    const tier = page.getByRole('combobox', { name: 'Required Tier', exact: true })
    await expect(tier).toBeVisible()
    await tier.selectOption({ label: choice })
    await expect(page.getByText('No tier is set for this video.', { exact: false })).toHaveCount(0)
    const { updates, patch } = await save(page, origin)
    assert.equal(updates.tier_required, expectSaved)
    assert.equal(patch.tier_required, expectSaved)
    assert.equal(video.tier_required, expectSaved)
    console.log('PASS', label, '→ picked', JSON.stringify(choice), 'saved', expectSaved)
    await page.close()
}

async function thumbnailCase(browser, origin, label, { thumbnail_url, signedThumbnail, expectSrc }) {
    startVideo({ tier_required: 'tier2', thumbnail_url })
    const page = await openEditor(browser, origin, { signedThumbnail })
    await expect(page.getByText(guidance, { exact: true })).toBeVisible()
    assert.equal(await page.getByText('Upload Custom Thumbnail').count(), 0, label + ' still offers an upload')
    assert.equal(await page.locator('input[type=file]').count(), 0, label + ' still has a file input')
    const image = page.getByRole('img', { name: 'Video thumbnail' })
    if (expectSrc) await expect(image).toHaveAttribute('src', expectSrc)
    else assert.equal(await image.count(), 0, label + ' should show the placeholder')
    const { updates } = await (async () => {
        await page.getByRole('textbox', { name: 'Title', exact: true }).fill(editedTitle)
        return save(page, origin)
    })()
    assert.deepEqual(Object.keys(updates).sort(), ['category_id', 'description', 'is_published', 'tags', 'tier_required', 'title'])
    assert.equal(video.thumbnail_url, thumbnail_url, label + ' stored still changed')
    console.log('PASS', label, '→ guidance shown, no upload control, image', expectSrc ?? '(placeholder)', ', still untouched')
    await page.close()
}

let browser
try {
    const { origin } = await mf.ready
    browser = await chromium.launch()

    // (1) Missing or unknown tier: starts unset; a title-only edit writes no tier change.
    await tierCase(browser, origin, 'null tier, title-only', null, { expectSelected: undefined, expectSaved: undefined })
    await tierCase(browser, origin, 'missing tier, title-only', undefined, { omitTier: true, expectSelected: undefined, expectSaved: undefined })
    await tierCase(browser, origin, 'unknown tier, title-only', 'platinum', { expectSelected: undefined, expectSaved: undefined })
    // (2) Only an explicit choice of Free saves none.
    await chooseCase(browser, origin, 'unset → explicit Free', null, 'Free', 'none')
    await tierCase(browser, origin, 'stored none, title-only', 'none', { expectSelected: 'none', expectSaved: 'none' })
    // (3) Canonical paid tiers and paid aliases stay paid.
    await tierCase(browser, origin, 'tier1, title-only', 'tier1', { expectSelected: 'tier1', expectSaved: 'tier1' })
    await tierCase(browser, origin, 'tier2, title-only', 'tier2', { expectSelected: 'tier2', expectSaved: 'tier2' })
    await tierCase(browser, origin, 'tier3, title-only', 'tier3', { expectSelected: 'tier3', expectSaved: 'tier3' })
    await tierCase(browser, origin, 'alias basic, title-only', 'basic', { expectSelected: 'tier1', expectSaved: 'tier1' })
    await tierCase(browser, origin, 'alias beginner, title-only', 'beginner', { expectSelected: 'tier1', expectSaved: 'tier1' })
    await tierCase(browser, origin, 'alias intermediate, title-only', 'intermediate', { expectSelected: 'tier2', expectSaved: 'tier2' })
    await tierCase(browser, origin, 'alias advanced, title-only', 'advanced', { expectSelected: 'tier3', expectSaved: 'tier3' })
    await chooseCase(browser, origin, 'tier2 → tier3', 'tier2', 'Tier 3 ($39.99)', 'tier3')
    await chooseCase(browser, origin, 'unset → Tier 1', 'platinum', 'Tier 1 ($19.99)', 'tier1')

    // (4) Thumbnail: no control that discards a file; the card says where stills come from.
    await thumbnailCase(browser, origin, 'thumbnail: stored still', { thumbnail_url: stored, signedThumbnail: true, expectSrc: stored })
    await thumbnailCase(browser, origin, 'thumbnail: signed Stream still', { thumbnail_url: null, signedThumbnail: true, expectSrc: signed })
    await thumbnailCase(browser, origin, 'thumbnail: placeholder', { thumbnail_url: null, signedThumbnail: false })

    assert.deepEqual(pageErrors, [], 'uncaught page errors: ' + JSON.stringify(pageErrors))
    console.log('unhandled stand-in requests:', JSON.stringify([...new Set(unhandled)]))
} finally {
    await browser?.close()
    await mf.dispose()
}
