/* global URL, Response, fetch, document, window, DOMParser, NodeFilter, performance, requestAnimationFrame, MutationObserver, getComputedStyle, localStorage */
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { chromium, webkit } from '@playwright/test'
import { FIXTURE_IDS, adminProfileFixture } from '../e2e/visual/fixtures.ts'
import { installVisualMocks } from '../e2e/visual/helpers/mock-api.ts'

const require = createRequire(import.meta.url)
const dist = resolve('dist/server')
const origin = 'https://app.invalid'
const user = { id: FIXTURE_IDS.adminUser, email: 'admin@example.invalid', aud: 'authenticated', role: 'authenticated',
    app_metadata: {}, user_metadata: {}, identities: [{ provider: 'email' }] }
const session = { access_token: 'standin', token_type: 'bearer', refresh_token: 'standin', user,
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600 }
const cookie = 'base64-' + Buffer.from(JSON.stringify(session)).toString('base64url')
const profile = { ...adminProfileFixture, last_login_at: new Date().toISOString(), last_activity_at: new Date().toISOString() }

const { Miniflare, convertV4MiniflareOptions } = require('miniflare')
const { workerOptions } = require('wrangler').unstable_getMiniflareWorkerOptions(join(dist, 'wrangler.json'))
delete workerOptions.analyticsEngineDatasets
delete workerOptions.modulesRules
const chunks = readdirSync(dist, { recursive: true }).filter(f => /\.m?js$/.test(f) && f !== 'index.js')
const mf = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: 0, handleStructuredLogs: () => {},
    workers: [{
        ...workerOptions, name: 'app', modulesRoot: dist,
        modules: ['index.js', ...chunks].map(f => ({ type: 'ESModule', path: join(dist, f) })),
        bindings: { ...workerOptions.bindings, SUPABASE_URL: 'https://supabase.invalid',
            SUPABASE_ANON_KEY: 'standin', SUPABASE_SERVICE_ROLE_KEY: 'standin', STRIPE_SECRET_KEY: 'sk_test_standin' },
        async outboundService(request) {
            const url = new URL(request.url)
            if (url.origin === 'https://supabase.invalid') {
                if (url.pathname === '/auth/v1/user') return Response.json(user)
                if (url.pathname === '/rest/v1/profiles') return Response.json(profile)
            }
            return new Response(null, { status: 599 })
        },
    }],
}))

const nonces = new Set()
function checkHeaders(headers) {
    const policy = headers['content-security-policy']
    const nonce = policy?.match(/'nonce-([a-f0-9]{32})'/)?.[1]
    assert.ok(nonce && !nonces.has(nonce), 'missing or reused nonce')
    nonces.add(nonce)
    assert.equal(policy, [
        "default-src 'self'", `script-src 'self' 'nonce-${nonce}'`,
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", "font-src 'self' https://fonts.gstatic.com",
        "img-src 'self' data: https: blob:", "media-src 'self' https: blob:", "connect-src 'self' https: wss:",
        "frame-src 'self' https://*.cloudflarestream.com https://iframe.videodelivery.net",
        "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'",
    ].join('; '))
    assert.equal(headers['permissions-policy'], 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=()')
    assert.equal(headers['x-xss-protection'], undefined)
    assert.equal(headers['strict-transport-security'], 'max-age=31536000; includeSubDomains; preload')
    assert.equal(headers['x-frame-options'], 'DENY')
    assert.equal(headers['x-content-type-options'], 'nosniff')
    assert.equal(headers['referrer-policy'], 'strict-origin-when-cross-origin')
    return nonce
}

async function checkPasswordToggle(page, field, label) {
    const input = page.locator(`input[name="${field}"]`)
    assert.equal(await input.getAttribute('type'), 'password')
    for (const [action, type] of [['Show', 'text'], ['Hide', 'password']]) {
        await page.getByRole('button', { name: `${action} ${label}`, exact: true }).click()
        assert.equal(await input.getAttribute('type'), type)
    }
    await page.getByRole('button', { name: `Show ${label}`, exact: true }).waitFor()
}

async function observeAuthPage(page, saved) {
    await page.addInitScript({ path: require.resolve('axe-core/axe.min.js') })
    await page.addInitScript(preference => {
        if (preference) localStorage.setItem('evolution-combatives-theme', preference)
        // Start axe in the hydration mutation's microtask, even if Playwright is still checking headers.
        const observer = new MutationObserver(() => {
            if (!document.documentElement?.dataset.hydrated) return
            observer.disconnect()
            window.audit = window.axe.run().then(({ violations }) => violations.map(({ id, impact, nodes }) =>
                ({ id, impact, targets: nodes.map(node => node.target) })))
        })
        observer.observe(document, { subtree: true, attributes: true, attributeFilter: ['data-hydrated'] })
        if (window.location.pathname !== '/login') return
        window.framesChecked = new Promise(resolve => {
            const samples = []
            let hydrated
            function sample() {
                const link = document.querySelector('a[href="/forgot-password"]')
                if (link && getComputedStyle(document.body).getPropertyValue('--foreground')) {
                    samples.push(getComputedStyle(link).color)
                }
                if (document.documentElement?.dataset.hydrated) hydrated ??= performance.now()
                if (hydrated !== undefined && performance.now() - hydrated >= 350) resolve(samples)
                else requestAnimationFrame(sample)
            }
            requestAnimationFrame(sample)
        })
    }, saved)
}

function parseColorChannels(color) {
    const match = color.match(/^rgba?\(\s*([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\s*\)$/)
    assert.ok(match, 'unexpected color format: ' + color)
    return [Number(match[1]), Number(match[2]), Number(match[3]), match[4] === undefined ? 1 : Number(match[4])]
}

function relativeLuminanceFromChannels(r, g, b) {
    const [rl, gl, bl] = [r, g, b].map(value => {
        const channel = value / 255
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * rl + 0.7152 * gl + 0.0722 * bl
}

function relativeLuminance(rgb) {
    const [r, g, b] = parseColorChannels(rgb)
    return relativeLuminanceFromChannels(r, g, b)
}

function contrastRatio(foreground, background, opacity = 1) {
    const [fr, fg, fb, fa] = parseColorChannels(foreground)
    const [br, bg, bb] = parseColorChannels(background)
    const alpha = fa * opacity
    const lumFg = relativeLuminanceFromChannels(
        fr * alpha + br * (1 - alpha),
        fg * alpha + bg * (1 - alpha),
        fb * alpha + bb * (1 - alpha),
    )
    const lumBg = relativeLuminanceFromChannels(br, bg, bb)
    return (Math.max(lumFg, lumBg) + 0.05) / (Math.min(lumFg, lumBg) + 0.05)
}

async function checkVisibleIconButton(button, browserName, label, expectedName) {
    await button.waitFor({ state: 'visible' })
    const metrics = await button.evaluate(el => {
        const btn = el.getBoundingClientRect()
        const svg = el.querySelector('svg')
        if (!svg) return { error: 'missing svg' }
        let { left, top, right, bottom } = svg.getBoundingClientRect()
        for (let node = svg; node && node !== el.parentElement; node = node.parentElement) {
            const style = getComputedStyle(node)
            if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) {
                return { error: `hidden ancestor ${node.tagName.toLowerCase()}` }
            }
            if (style.clipPath && style.clipPath !== 'none') {
                return { error: `clipped ancestor ${node.tagName.toLowerCase()} (clip-path: ${style.clipPath})` }
            }
            if (style.clip && style.clip !== 'auto') {
                return { error: `clipped ancestor ${node.tagName.toLowerCase()} (clip: ${style.clip})` }
            }
            if (node !== svg && (style.overflowX !== 'visible' || style.overflowY !== 'visible')) {
                const r = node.getBoundingClientRect()
                left = Math.max(left, r.left)
                top = Math.max(top, r.top)
                right = Math.min(right, r.right)
                bottom = Math.min(bottom, r.bottom)
            }
        }
        const width = Math.max(0, right - left)
        const height = Math.max(0, bottom - top)
        const inside = left >= btn.left - 0.5 && right <= btn.right + 0.5 && top >= btn.top - 0.5 && bottom <= btn.bottom + 0.5
        return { width, height, inside, ariaLabel: el.getAttribute('aria-label') }
    })
    assert.ok(!metrics.error, `${label} (${browserName}): ${metrics.error}`)
    assert.ok(metrics.width >= 14 && metrics.height >= 14, `${label} (${browserName}): visible svg ${metrics.width.toFixed(1)}x${metrics.height.toFixed(1)} < 14x14`)
    assert.ok(metrics.inside, `${label} (${browserName}): svg outside button bounds`)
    assert.equal(metrics.ariaLabel, expectedName, `${label} (${browserName}): aria-label mismatch`)
    console.log('IconOnlyButton', browserName, label, expectedName, `${metrics.width.toFixed(1)}x${metrics.height.toFixed(1)}`)
}

async function checkSidebarIconButtons(page, browserName) {
    const settle = () => page.evaluate(() => Promise.allSettled(document.getAnimations().map(a => a.finished)))
    await page.setViewportSize({ width: 1280, height: 900 })
    await page.waitForFunction(() => {
        const main = document.querySelector('main')
        return main && main.getBoundingClientRect().left >= 200
    })
    await settle()
    const collapseBtn = page.getByRole('button', { name: 'Collapse sidebar', exact: true })
    await checkVisibleIconButton(collapseBtn, browserName, 'sidebar@1280', 'Collapse sidebar')
    await collapseBtn.click()
    await settle()
    const expandBtn = page.getByRole('button', { name: 'Expand sidebar', exact: true })
    await checkVisibleIconButton(expandBtn, browserName, 'sidebar-collapsed@1280', 'Expand sidebar')
    await expandBtn.click()
    await settle()

    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForFunction(() => {
        const main = document.querySelector('main')
        return main && main.getBoundingClientRect().left < 40
    })
    await page.getByRole('button', { name: 'Toggle menu', exact: true }).click()
    await settle()
    const closeBtn = page.getByRole('button', { name: 'Close menu', exact: true })
    await checkVisibleIconButton(closeBtn, browserName, 'sidebar-mobile@390', 'Close menu')
    await closeBtn.click()
    await settle()

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForFunction(() => {
        const main = document.querySelector('main')
        return main && main.getBoundingClientRect().left >= 200
    })
    await settle()
}

async function checkUsersTableFit(page, browserName) {
    await page.getByText(/Jane Officer/i).first().waitFor({ state: 'visible' })
    for (const width of [1280, 1440]) {
        await page.setViewportSize({ width, height: 900 })
        await page.waitForFunction(() => {
            const main = document.querySelector('main')
            return main && main.getBoundingClientRect().left >= 200
        })
        await page.evaluate(async () => {
            await Promise.allSettled(document.getAnimations().map(a => a.finished))
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
        })
        const metrics = await page.evaluate(() => {
            const table = document.querySelector('table')
            const wrap = table?.parentElement
            if (!table || !wrap) return { error: 'users table missing' }
            const wrapRect = wrap.getBoundingClientRect()
            const actionsHeader = [...table.querySelectorAll('thead th')].find(th => th.textContent?.trim() === 'Actions')
            if (!actionsHeader) return { error: 'Actions header missing' }
            const headerRect = actionsHeader.getBoundingClientRect()
            const buttons = [...table.querySelectorAll('tbody tr td:last-child button')].map(btn => {
                const r = btn.getBoundingClientRect()
                return { name: btn.getAttribute('aria-label') || btn.getAttribute('title') || '', left: r.left, right: r.right, width: r.width }
            })
            return {
                tableScrollWidth: table.scrollWidth,
                wrapClientWidth: wrap.clientWidth,
                wrapLeft: wrapRect.left,
                wrapRight: wrapRect.right,
                headerRight: headerRect.right,
                buttons,
            }
        })
        assert.ok(!metrics.error, `UsersTable (${browserName} ${width}): ${metrics.error}`)
        assert.ok(metrics.buttons.length >= 2, `UsersTable (${browserName} ${width}): expected row action buttons`)
        console.log('UsersTable', browserName, width, `scroll=${metrics.tableScrollWidth}/${metrics.wrapClientWidth}`, `headerRight=${metrics.headerRight.toFixed(1)}/${metrics.wrapRight.toFixed(1)}`, `buttons=${metrics.buttons.length}`)
        assert.ok(
            metrics.tableScrollWidth <= metrics.wrapClientWidth + 1,
            `UsersTable horizontal overflow at ${width}px: table ${metrics.tableScrollWidth} > container ${metrics.wrapClientWidth} (${browserName})`,
        )
        assert.ok(
            metrics.headerRight <= metrics.wrapRight + 0.5,
            `UsersTable Actions header clipped at ${width}px: ${metrics.headerRight.toFixed(1)} > ${metrics.wrapRight.toFixed(1)} (${browserName})`,
        )
        for (const btn of metrics.buttons) {
            assert.ok(
                btn.width >= 24 && btn.left >= metrics.wrapLeft - 0.5 && btn.right <= metrics.wrapRight + 0.5,
                `UsersTable action "${btn.name}" clipped at ${width}px: [${btn.left.toFixed(1)}, ${btn.right.toFixed(1)}] outside [${metrics.wrapLeft.toFixed(1)}, ${metrics.wrapRight.toFixed(1)}] (${browserName})`,
            )
        }
    }
    await page.setViewportSize({ width: 1440, height: 900 })
}

async function checkQaRowIconButtons(page, browserName) {
    await page.getByText(/firearm retention/i).first().waitFor({ state: 'visible' })
    const rowButtons = await page.evaluate(() =>
        [...document.querySelectorAll('table tbody tr td:last-child button')].map(btn => ({
            ariaLabel: btn.getAttribute('aria-label'),
            title: btn.getAttribute('title'),
        })),
    )
    assert.ok(rowButtons.length >= 2, `Q&A row action buttons missing (${browserName})`)
    for (const btn of rowButtons) {
        assert.ok(
            btn.ariaLabel === 'View question' || btn.ariaLabel === 'Answer question',
            `Q&A row action missing accessible name (${browserName}): ${JSON.stringify(btn)}`,
        )
    }
    await checkVisibleIconButton(page.getByRole('button', { name: 'View question', exact: true }).first(), browserName, 'qa-row', 'View question')
    await checkVisibleIconButton(page.getByRole('button', { name: 'Answer question', exact: true }).first(), browserName, 'qa-row', 'Answer question')
}

async function checkIconButtons(page, browserName, label, specs) {
    for (const spec of specs) {
        const button = page.getByRole('button', { name: spec.name, exact: typeof spec.name === 'string' })
        await button.waitFor({ state: 'visible' })
        const metrics = await button.evaluate((el, expectedLabel) => {
            const icons = [...el.querySelectorAll('svg')].filter(svg => {
                const r = svg.getBoundingClientRect()
                return r.width > 0 && r.height > 0
            })
            if (icons.length !== 1) return { error: `expected 1 visible svg, found ${icons.length}` }
            const iconRect = icons[0].getBoundingClientRect()

            const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
            let labelRect = null
            let soonRect = null
            for (let node = walker.nextNode(); node; node = walker.nextNode()) {
                const text = node.textContent?.trim()
                if (!text) continue
                const parent = node.parentElement
                if (!parent || getComputedStyle(parent).display === 'none') continue
                const range = document.createRange()
                range.selectNodeContents(node)
                const rect = range.getBoundingClientRect()
                if (rect.width === 0 || rect.height === 0) continue
                if (text === '(Soon)') soonRect = rect
                else if (text.includes(expectedLabel)) labelRect = rect
            }
            if (!labelRect) return { error: `missing visible label text "${expectedLabel}"` }
            const toBox = r => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom, cy: (r.top + r.bottom) / 2 })
            return {
                icon: toBox(iconRect),
                label: toBox(labelRect),
                soon: soonRect ? toBox(soonRect) : null,
            }
        }, spec.label)

        assert.ok(!metrics.error, `${spec.label} (${browserName} ${label}): ${metrics.error}`)
        const dy = Math.abs(metrics.icon.cy - metrics.label.cy)
        const iconGap = metrics.label.left - metrics.icon.right
        assert.ok(dy <= 4, `${spec.label} icon/label vertical delta ${dy.toFixed(2)}px > 4px (${browserName} ${label})`)
        assert.ok(iconGap >= 0, `${spec.label} icon overlaps label (${iconGap.toFixed(2)}px) (${browserName} ${label})`)
        if (spec.soon) {
            assert.ok(metrics.soon, `${spec.label} missing visible (Soon) (${browserName} ${label})`)
            const soonDy = Math.abs(metrics.soon.cy - metrics.label.cy)
            const soonGap = metrics.soon.left - metrics.label.right
            assert.ok(soonDy <= 4, `${spec.label} (Soon) vertical delta ${soonDy.toFixed(2)}px > 4px (${browserName} ${label})`)
            assert.ok(soonGap >= 4, `${spec.label} (Soon) gap ${soonGap.toFixed(2)}px < 4px (${browserName} ${label})`)
            console.log('IconButton', browserName, label, spec.label, `dy=${dy.toFixed(1)}`, `gap=${iconGap.toFixed(1)}`, `soonGap=${soonGap.toFixed(1)}`)
        } else {
            console.log('IconButton', browserName, label, spec.label, `dy=${dy.toFixed(1)}`, `gap=${iconGap.toFixed(1)}`)
        }
    }
}

async function checkUserPageLayout(page, browserName) {
    await page.setViewportSize({ width: 1280, height: 900 })
    await checkIconButtons(page, browserName, '1280', [
        { name: 'Quick Add', label: 'Quick Add' },
        { name: 'Back to Users', label: 'Back to Users' },
        { name: /Send Message/, label: 'Send Message', soon: true },
        { name: /View Analytics/, label: 'View Analytics', soon: true },
        { name: 'Edit Profile', label: 'Edit Profile' },
        { name: /Send Direct Message/, label: 'Send Direct Message', soon: true },
        { name: /View User Analytics/, label: 'View User Analytics', soon: true },
        { name: 'Impersonate User', label: 'Impersonate User' },
        { name: 'Suspend Account', label: 'Suspend Account' },
    ])

    const truncateStyle = await page.getByRole('button', { name: 'Suspend Account', exact: true }).evaluate(el => {
        const span = el.querySelector('span:last-child')
        const style = span ? getComputedStyle(span) : null
        return style ? { overflow: style.overflow, textOverflow: style.textOverflow, whiteSpace: style.whiteSpace } : null
    })
    assert.deepEqual(
        truncateStyle,
        { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
        `Button label span must keep ellipsis truncation (${browserName})`,
    )

    await page.setViewportSize({ width: 375, height: 844 })
    await page.waitForFunction(() => {
        const main = document.querySelector('main')
        return main && main.getBoundingClientRect().left < 40
    })
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map(animation => animation.finished)))
    await checkIconButtons(page, browserName, '375', [
        { name: 'Back', label: 'Back' },
        { name: 'Message', label: 'Message' },
        { name: 'Analytics', label: 'Analytics' },
        { name: 'Edit', label: 'Edit' },
        { name: /Send Direct Message/, label: 'Send Direct Message', soon: true },
        { name: /View User Analytics/, label: 'View User Analytics', soon: true },
        { name: 'Impersonate User', label: 'Impersonate User' },
        { name: 'Suspend Account', label: 'Suspend Account' },
    ])

    const profileRows = await page.evaluate(() => {
        const heading = [...document.querySelectorAll('h3')].find(h => h.textContent?.trim() === 'Profile Information')
        if (!heading) return { error: 'Profile Information heading not found' }
        const card = heading.parentElement?.parentElement
        if (!card) return { error: 'Profile Information card not found' }
        const cardRect = card.getBoundingClientRect()
        const cardStyle = getComputedStyle(card)
        const contentRight = cardRect.right - parseFloat(cardStyle.paddingRight) - parseFloat(cardStyle.borderRightWidth)
        const rowsContainer = card.querySelector('.space-y-3')
        if (!rowsContainer) return { error: 'Profile Information rows container not found' }
        const rows = [...rowsContainer.children].map(row => {
            const [labelEl, valueEl] = row.children
            const labelRect = labelEl.getBoundingClientRect()
            const valueRect = valueEl.getBoundingClientRect()
            return {
                label: labelEl.textContent?.trim(),
                value: valueEl.textContent?.trim(),
                gap: valueRect.left - labelRect.right,
                valueRight: valueRect.right,
                contentRight,
                scrollOverflow: valueEl.scrollWidth - valueEl.clientWidth,
            }
        })
        return { contentRight, rows }
    })

    assert.ok(!profileRows.error, `Profile Information (${browserName} 375): ${profileRows.error}`)
    assert.equal(profileRows.rows.length, 6, `expected 6 Profile Information rows (${browserName} 375)`)
    for (const row of profileRows.rows) {
        console.log(
            'ProfileRow',
            browserName,
            '375',
            row.label,
            `gap=${row.gap.toFixed(1)}`,
            `right=${row.valueRight.toFixed(1)}/${row.contentRight.toFixed(1)}`,
            `overflow=${row.scrollOverflow}`,
        )
        assert.ok(row.gap >= 4, `Profile row ${row.label} gap ${row.gap.toFixed(2)}px < 4px (${browserName} 375)`)
        assert.ok(
            row.valueRight <= row.contentRight + 0.5,
            `Profile row ${row.label} right ${row.valueRight.toFixed(2)} > card content right ${row.contentRight.toFixed(2)} (${browserName} 375)`,
        )
        assert.ok(
            row.scrollOverflow <= 1,
            `Profile row ${row.label} horizontal scroll overflow ${row.scrollOverflow}px (${browserName} 375)`,
        )
    }

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.waitForFunction(() => {
        const main = document.querySelector('main')
        return main && main.getBoundingClientRect().left >= 200
    })
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map(animation => animation.finished)))
}

async function checkCancelSubscriptionContrast(page, browserName, saved) {
    const theme = saved === 'light' ? 'light' : 'dark'
    await page.getByRole('button', { name: /^Subscription$/i }).click()
    const button = page.getByRole('button', { name: /Cancel Subscription/i })
    await button.waitFor({ state: 'visible' })
    await button.scrollIntoViewIfNeeded()

    let previousLuminance = Infinity
    for (const state of ['rest', 'hover', 'press']) {
        if (state === 'hover') await button.hover()
        if (state === 'press') await page.mouse.down()
        const [background, color, effectiveOpacity] = await button.evaluate(async el => {
            await Promise.all(el.getAnimations().map(animation => animation.finished))
            const desc = [...el.querySelectorAll('div')].find(
                node => node.textContent?.trim() === 'Cancel at end of current period',
            )
            if (!desc) return [null, null, null]
            let opacity = 1
            for (let node = desc; node && node !== el.parentElement; node = node.parentElement) {
                opacity *= Number(getComputedStyle(node).opacity)
            }
            return [getComputedStyle(el).backgroundColor, getComputedStyle(desc).color, opacity]
        })
        assert.ok(background && color, `Cancel Subscription description missing (${browserName} ${theme})`)
        assert.match(background, /^rgb\(\d+, \d+, \d+\)$/, `Cancel Subscription ${state} opaque background (${browserName} ${theme})`)
        const luminance = relativeLuminance(background)
        const contrast = contrastRatio(color, background, effectiveOpacity)
        console.log('CancelSubDesc', browserName, theme, state, background, color, `opacity=${effectiveOpacity}`, contrast.toFixed(3))
        assert.ok(
            contrast >= 4.5,
            `Cancel Subscription description ${state} contrast ${contrast.toFixed(3)} < 4.5 (${browserName} ${theme})`,
        )
        assert.equal(effectiveOpacity, 1, `Cancel Subscription description ${state} opacity (${browserName} ${theme})`)
        assert.ok(luminance < previousLuminance, `Cancel Subscription ${state} must be darker than previous state (${browserName} ${theme})`)
        previousLuminance = luminance
    }
    await page.mouse.move(0, 0)
    await page.mouse.up()
}

async function checkDestructiveButton(page, browserName, saved) {
    const theme = saved === 'light' ? 'light' : 'dark'
    const activeTheme = await page.evaluate(() => document.documentElement.dataset.theme)
    assert.equal(activeTheme, theme, `destructive theme mismatch (${browserName} ${theme})`)

    const button = page.getByRole('button', { name: 'Suspend Account', exact: true })
    await button.waitFor({ state: 'visible' })
    await button.scrollIntoViewIfNeeded()

    let previousLuminance = Infinity
    for (const state of ['rest', 'hover', 'press']) {
        if (state === 'hover') await button.hover()
        if (state === 'press') await page.mouse.down()
        const [background, label, opacity] = await button.evaluate(async el => {
            await Promise.all(el.getAnimations().map(animation => animation.finished))
            const style = getComputedStyle(el)
            return [style.backgroundColor, getComputedStyle(el.querySelector('span:last-child')).color, style.opacity]
        })
        assert.equal(label, 'rgb(248, 250, 252)', `destructive ${state} label (${browserName} ${theme})`)
        assert.equal(opacity, '1', `destructive ${state} opacity (${browserName} ${theme})`)
        assert.match(background, /^rgb\(\d+, \d+, \d+\)$/, `destructive ${state} opaque background (${browserName} ${theme})`)
        const luminance = relativeLuminance(background)
        const contrast = contrastRatio(label, background)
        console.log('Destructive', browserName, theme, state, background, label, contrast.toFixed(3))
        assert.ok(contrast >= 4.5, `destructive ${state} contrast ${contrast.toFixed(3)} < 4.5 (${browserName} ${theme})`)
        assert.ok(luminance < previousLuminance, `destructive ${state} must be darker than previous state (${browserName} ${theme})`)
        previousLuminance = luminance
    }
    await page.mouse.move(0, 0)
    await page.mouse.up()
}

async function checkSignIn(page, saved) {
    const expected = saved === 'light' ? 'rgb(15, 23, 42)' : 'rgb(248, 250, 252)'
    const samples = await page.evaluate(() => window.framesChecked)
    console.log('Forgot password', saved || 'default', samples.length, 'frames', [...new Set(samples)])
    assert.ok(samples.length >= 2 && samples.every(color => color === expected), 'unexpected first-frame colour')

    const button = page.getByRole('button', { name: 'Sign In', exact: true })
    const backgrounds = new Set()
    for (const state of ['rest', 'hover', 'press', 'disabled']) {
        if (state === 'hover') await button.hover()
        if (state === 'press') await page.mouse.down()
        if (state === 'disabled') {
            await page.mouse.move(0, 0)
            await page.mouse.up()
            await button.evaluate(el => { el.disabled = true })
        }
        const [background, label, opacity] = await button.evaluate(async el => {
            await Promise.all(el.getAnimations().map(animation => animation.finished))
            const style = getComputedStyle(el)
            return [style.backgroundColor, getComputedStyle(el.querySelector('span:last-child')).color, style.opacity]
        })
        assert.equal(label, 'rgb(255, 255, 255)')
        assert.equal(opacity, '1')
        assert.match(background, /^rgb\(\d+, \d+, \d+\)$/)
        const contrast = contrastRatio(label, background)
        console.log('Sign In', state, background, contrast.toFixed(3))
        assert.ok(contrast >= 4.5, state + ' contrast')
        assert.ok(!backgrounds.has(background), state + ' repeats ' + background)
        backgrounds.add(background)
    }
    await button.evaluate(el => { el.disabled = false })
    await page.evaluate(() => {
        document.body.addEventListener('transitionend', event => {
            if (event.target === document.body && event.propertyName === 'color') window.switched = event.elapsedTime
        })
    })
    await page.getByRole('button', { name: /Switch to .* mode/ }).click()
    await page.waitForFunction(() => window.switched !== undefined)
    assert.equal(await page.evaluate(() => window.switched), 0.2)
}

async function checkAuthPage(page, path, saved) {
    const findings = await page.evaluate(() => window.audit)
    assert.deepEqual(findings.filter(v => ['critical', 'serious'].includes(v.impact)), [], 'axe on ' + path)
    console.log('axe', path, findings)
    await page.locator('button[data-consent-mode]').waitFor()
    if (path === '/login') {
        if (!saved && process.env.CSP_CAPTURE && page.context().browser().browserType() === chromium) {
            await page.screenshot({ path: process.env.CSP_CAPTURE, fullPage: true })
        }
        await checkSignIn(page, saved)
    }
    assert.equal(await page.getByRole('main').count(), 1)
    await checkPasswordToggle(page, 'password', 'password')
    if (path === '/sign-up') await checkPasswordToggle(page, 'confirmPassword', 'confirmation password')
}

async function checkQaPostAnswerSpacing(page, browserName, width) {
    const button = page.getByRole('button', { name: /Post Answer/i })
    await button.waitFor({ state: 'visible' })
    const metrics = await button.evaluate(el => {
        const btn = el.getBoundingClientRect()
        const labels = ['email-notification', 'push-notification'].map(id => {
            const label = document.querySelector(`label[for="${id}"]`)
            if (!label) return { id, missing: true }
            const rect = label.getBoundingClientRect()
            return {
                id,
                text: label.textContent?.trim(),
                left: rect.left,
                right: rect.right,
                top: rect.top,
                bottom: rect.bottom,
            }
        })
        return {
            button: { left: btn.left, right: btn.right, top: btn.top, bottom: btn.bottom },
            labels,
        }
    })
    for (const label of metrics.labels) {
        assert.ok(!label.missing, `Q&A label ${label.id} missing (${browserName} ${width})`)
        const belowGap = metrics.button.top - label.bottom
        const horizontalGap = metrics.button.left - label.right
        const sitsBelow = belowGap >= 0
        const hasHorizontalGap = horizontalGap >= 8
        console.log(
            'QAPostAnswer',
            browserName,
            width,
            label.id,
            `hGap=${horizontalGap.toFixed(1)}`,
            `vGap=${belowGap.toFixed(1)}`,
        )
        assert.ok(
            sitsBelow || hasHorizontalGap,
            `Q&A Post Answer too close to ${label.id}: horizontal gap ${horizontalGap.toFixed(2)}px < 8px and not below (vGap=${belowGap.toFixed(2)}px) (${browserName} ${width})`,
        )
    }
}

async function checkHorizontalFit(page, browserName, path, widths) {
    const hasSidebar = await page.evaluate(() =>
        [...document.querySelectorAll('button')].some(b => b.textContent?.trim() === 'Quick Add'),
    )
    for (const width of widths) {
        const height = width >= 1024 ? 900 : 844
        await page.setViewportSize({ width, height })
        if (hasSidebar) {
            await page.waitForFunction(isDesktop => {
                const main = document.querySelector('main')
                if (!main) return true
                const left = main.getBoundingClientRect().left
                return isDesktop ? left >= 200 : left < 40
            }, width >= 1024)
        }
        await page.evaluate(async () => {
            await Promise.allSettled(document.getAnimations().map(animation => animation.finished))
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        })
        const { scrollWidth, innerWidth } = await page.evaluate(() => ({
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
        }))
        let editProfileRight = null
        if (path === detail && width >= 1024) {
            const box = await page.getByRole('button', { name: 'Edit Profile', exact: true }).boundingBox()
            assert.ok(box, `Edit Profile missing at ${width}px (${browserName})`)
            editProfileRight = box.x + box.width
        }
        const extra = editProfileRight === null ? '' : ` editProfileRight=${editProfileRight.toFixed(1)}`
        console.log('ViewportFit', browserName, width, path, `scrollWidth=${scrollWidth}/${innerWidth}${extra}`)
        assert.ok(
            scrollWidth <= innerWidth,
            `horizontal overflow on ${path} at ${width}px: scrollWidth ${scrollWidth} > innerWidth ${innerWidth} (${browserName})`,
        )
        if (path === detail) {
            const tabFit = await page.evaluate(() => {
                const nav = [...document.querySelectorAll('nav')].find(n => n.textContent?.includes('Payments') || n.textContent?.includes('Pay'))
                if (!nav) return { error: 'user detail tab nav missing' }
                const btns = [...nav.querySelectorAll('button')].map(b => {
                    const r = b.getBoundingClientRect()
                    return { text: b.textContent?.trim(), top: Math.round(r.top), right: r.right }
                })
                return { maxRight: Math.max(...btns.map(b => b.right)), rows: new Set(btns.map(b => b.top)).size, count: btns.length }
            })
            assert.ok(!tabFit.error && tabFit.count >= 5, `user detail tabs missing at ${width}px (${browserName})`)
            assert.ok(
                tabFit.maxRight <= innerWidth + 0.5,
                `user detail tab strip overflows at ${width}px: ${tabFit.maxRight.toFixed(1)} > ${innerWidth} (${browserName})`,
            )
            if (width >= 1280) {
                assert.equal(tabFit.rows, 1, `user detail tabs should stay one row at ${width}px (${browserName})`)
            }
        }
        if (editProfileRight !== null) {
            assert.ok(
                editProfileRight <= innerWidth + 0.5,
                `Edit Profile right edge ${editProfileRight.toFixed(1)} > innerWidth ${innerWidth} on ${path} at ${width}px (${browserName})`,
            )
        }
        if (path === qaDetail && width < 1024) await checkQaPostAnswerSpacing(page, browserName, width)
    }
    await page.setViewportSize({ width: 1440, height: 900 })
    if (hasSidebar) {
        await page.waitForFunction(() => {
            const main = document.querySelector('main')
            return !main || main.getBoundingClientRect().left >= 200
        })
        await page.evaluate(() => Promise.allSettled(document.getAnimations().map(animation => animation.finished)))
    }
}

async function visit(browser, path, signedIn, saved = null) {
    const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } })
    page.setDefaultTimeout(12000)
    const errors = []
    page.on('console', message => {
        if (/content[- ]security[- ]policy|violates.*directive|\bCSP\b/i.test(message.text())) errors.push(message.text())
    })
    await page.exposeFunction('recordViolation', directive => errors.push(directive))
    await page.addInitScript(() => document.addEventListener('securitypolicyviolation', e => window.recordViolation(e.effectiveDirective)))
    if (signedIn) await page.context().addCookies([{ name: 'sb-supabase-auth-token', value: cookie, url: origin }])
    await page.routeWebSocket('**/*', socket => socket.close())
    const local = (await mf.ready).origin
    await page.route('**/*', async route => {
        const request = route.request()
        const url = new URL(request.url())
        if (url.origin === 'https://supabase.invalid' && url.pathname === '/auth/v1/user')
            return route.fulfill({ json: user })
        if (url.origin !== origin) return route.abort()
        if (url.pathname.startsWith('/ingest')) return route.fulfill({ json: { status: 'Ok' } })
        if (request.method() !== 'GET') return route.abort()
        // Only loopback receives a request. Supply the HTTPS host to workerd as metadata.
        const resource = url.pathname + url.search
        const response = await fetch(local + resource, { redirect: 'manual', headers: {
            'MF-Original-URL': 'https://evolutioncombatives.com' + resource,
            cookie: signedIn ? `sb-supabase-auth-token=${cookie}` : '', accept: request.headers().accept ?? '*/*',
        } })
        const headers = Object.fromEntries(response.headers)
        delete headers['content-encoding']
        delete headers['content-length']
        return route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) })
    })
    await installVisualMocks(page)
    if (path === '/login' || path === '/sign-up') await observeAuthPage(page, saved)
    else if (saved) await page.addInitScript(preference => localStorage.setItem('evolution-combatives-theme', preference), saved)
    const response = await page.goto(origin + path, { waitUntil: 'domcontentloaded', timeout: 30000 })
    assert.equal(response.status(), 200, path)
    assert.equal(response.url(), origin + path)
    const nonce = checkHeaders(await response.allHeaders())
    // Hydration removes some inline scripts. Parse the original document before checking the live DOM.
    const scripts = await page.evaluate(html => Array.from(
        new DOMParser().parseFromString(html, 'text/html').scripts, script => script.getAttribute('nonce')
    ), await response.text())
    assert.ok(scripts.length && scripts.every(value => value === nonce), path + ': rendered script missing or mismatched nonce')
    await page.locator('html[data-hydrated="true"]').waitFor({ state: 'attached' })
    if (path === '/login' || path === '/sign-up') await checkAuthPage(page, path, saved)
    if (path === preview) await page.frameLocator('iframe').getByText('Video preview mocked').waitFor()
    if (path === '/dashboard') {
        await checkSidebarIconButtons(page, browser.browserType().name())
    }
    if (path === '/qa') {
        await checkQaRowIconButtons(page, browser.browserType().name())
    }
    if (path === '/users') {
        await checkIconButtons(page, browser.browserType().name(), '1440', [
            { name: 'Quick Add', label: 'Quick Add' },
            { name: 'Invite User', label: 'Invite User' },
            { name: 'Export All', label: 'Export All' },
            { name: 'Filters', label: 'Filters' },
        ])
        await checkUsersTableFit(page, browser.browserType().name())
    }
    if (path === detail) {
        if (!saved) {
            await page.getByRole('button', { name: 'Edit Profile', exact: true }).waitFor({ state: 'visible' })
            await page.waitForLoadState('networkidle', { timeout: 15000 })
            await checkHorizontalFit(page, browser.browserType().name(), path, [1440, 1280, 1200, 1024, 768, 640, 390, 375])
            await checkUserPageLayout(page, browser.browserType().name())
        }
        await checkDestructiveButton(page, browser.browserType().name(), saved)
        await checkCancelSubscriptionContrast(page, browser.browserType().name(), saved)
        await page.getByRole('button', { name: /Payments/i }).click()
        await page.getByRole('heading', { name: 'Payment History' }).waitFor()
    }
    const heading = headings.get(path)
    if (heading) await page.getByRole('heading', { name: heading, exact: true }).waitFor()
    else if (!signedIn && path !== '/login') await page.getByText('Open in the app').waitFor()
    await page.waitForLoadState('networkidle', { timeout: 15000 })
    if (!saved && path !== detail) {
        await checkHorizontalFit(page, browser.browserType().name(), path, [1200, 1024, 390, 375])
    }
    assert.equal(page.url(), origin + path)
    assert.ok(await page.evaluate(expected => [...document.scripts].every(s => s.nonce === expected), nonce), path)
    assert.deepEqual(errors, [], path)
    await page.close()
    console.log('PASS', browser.browserType().name(), path, scripts.length, 'scripts, 0 CSP violations')
}

const preview = `/dashboard/content/videos/${FIXTURE_IDS.video}/preview`
const detail = `/users/${FIXTURE_IDS.regularUser}`
const qaDetail = `/qa/${FIXTURE_IDS.question}`
const success = '/subscription-success?tier=tier2&session_id=cs_test_visual_001'
const publicPages = ['/login', '/sign-up', '/forgot-password', '/reset-password', '/auth/confirm', success,
    ...['video', 'discipline', 'category', 'instructor'].map(kind => `/${kind}/${FIXTURE_IDS.video}`)]
const adminPages = ['/dashboard', '/users', '/analytics', '/dashboard/content/videos', preview, detail, '/qa', qaDetail]
const headings = new Map([
    ['/sign-up', 'Create Account'], ['/forgot-password', 'Reset Password'], ['/reset-password', 'Invalid Reset Link'],
    ['/auth/confirm', 'Verification Failed'], [success, 'Subscription Activated!'],
    ['/dashboard', 'Dashboard Overview'], ['/users', 'User Management'], ['/analytics', 'Analytics Dashboard'],
    ['/dashboard/content/videos', 'Video Library'], ['/qa', 'Q&A Management'], [qaDetail, 'Question Details'],
])

try {
    for (const engine of [chromium, webkit]) {
        const browser = await engine.launch()
        try {
            for (const path of [...publicPages, ...adminPages]) await visit(browser, path, adminPages.includes(path))
            await visit(browser, '/login', false, 'light')
            await visit(browser, detail, true, 'light')
        } finally {
            await browser.close()
        }
    }
} finally {
    await mf.dispose()
}
