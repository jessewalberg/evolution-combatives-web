/* global window, document, getComputedStyle, localStorage, matchMedia */
import { expect, test } from '@playwright/test'
import { writeFileSync } from 'node:fs'

const routes = ['/dashboard', '/dashboard/content/categories', '/dashboard/content/disciplines', '/users']
const widths = [320, 359, ...Array.from({ length: 16 }, (_, i) => 360 + i), 390, 400, 401, 1280]
const rootModes = [{ name: '16px', css: 16 }, { name: '20px', css: 20 }, { name: 'default20', defaultFont: 20 }]
const themes = ['light', 'dark']
const headerControls = ['Toggle menu', /^Switch to (light|dark) mode$/, 'Quick actions', 'Notifications']

// Runs in the page: boxes of the header controls and of everything in the footer status row, plus how far the
// header, the footer and the content of <main> each reach once clipping is taken into account.
function measure({ controlNames }) {
    const box = element => {
        const r = element.getBoundingClientRect()
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
    }
    // Right edge of an element as far as the document can scroll to it: cut at the padding box of EVERY ancestor that
    // clips horizontally (overflow hidden/clip/auto/scroll), whatever its position or containing block, so a wide child
    // inside a clipped box does not count. That can only under-count page content, which makes the check stricter.
    // Fixed boxes (and anything inside one) never extend the document. `strict` is for shell boxes, where under-counting
    // would hide an overflow: an absolute shell box is not cut by its ancestors (it can escape a static clipping one).
    const visibleRight = (element, strict = false) => {
        const own = getComputedStyle(element)
        if (own.position === 'fixed') return 0
        let right = element.getBoundingClientRect().right
        const escapes = strict && own.position === 'absolute'
        for (let ancestor = element.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
            const style = getComputedStyle(ancestor)
            if (style.position === 'fixed') return 0
            if (!escapes && style.overflowX !== 'visible') right = Math.min(right, ancestor.getBoundingClientRect().left + ancestor.clientLeft + ancestor.clientWidth)
        }
        return right
    }
    const reach = elements => elements.reduce((max, e) => Math.max(max, visibleRight(e, true)), 0)
    const describe = (e, right) => e.tagName.toLowerCase() + '.' + String(e.className).slice(0, 60) + ' right=' + Math.round(right)
    const header = document.querySelector('header')
    const footer = document.querySelector('footer')
    if (!header || !footer) return { missing: true }
    const controls = controlNames.map(([source, flags]) => {
        const pattern = new RegExp(source, flags)
        const element = [...header.querySelectorAll('button')].find(b => pattern.test(b.getAttribute('aria-label') ?? ''))
        return element ? { name: element.getAttribute('aria-label'), ...box(element) } : { name: source, absent: true }
    })
    // The user menu button has a visible name rather than an aria-label; it is the last button in the header.
    const buttons = [...header.querySelectorAll('button')]
    const userMenu = buttons.at(-1)
    if (userMenu && !controls.some(c => c.name === userMenu.getAttribute('aria-label'))) {
        controls.push({ name: 'User menu', ...box(userMenu) })
    }
    const footerBoxes = [...footer.querySelectorAll('*')].filter(e => e.children.length === 0).map(e => ({ text: e.textContent.trim().slice(0, 24), ...box(e) }))
    const footerMax = Math.max(...footerBoxes.map(b => b.right))
    const nav = header.querySelector('nav[aria-label="Current section"]')
    const crumbLink = nav?.querySelector('a')
    const crumbLinkBox = crumbLink ? box(crumbLink) : null
    if (crumbLinkBox) crumbLinkBox.shownRight = Math.min(crumbLinkBox.right, nav.getBoundingClientRect().right)
    // The link and nav can both fit while the final flex item ellipsizes its own text.
    const section = nav?.querySelector(':scope > span:last-child')
    let currentSection = null
    if (section) {
        const range = document.createRange()
        range.selectNodeContents(section)
        const textBox = box(range)
        const clipped = section.scrollWidth > section.clientWidth || section.scrollHeight > section.clientHeight
        currentSection = {
            users: section.innerText.trim() === 'Users',
            visible: section.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
            textBox,
            bounds: box(section),
            clipped,
        }
    }
    // Page content: only elements in <main> that reach past the viewport after clipping (a clipped wide child is not content overflow).
    const content = [...document.querySelectorAll('main *')].map(e => ({ e, right: visibleRight(e) }))
    // The shell: the header and every other box in the page outside <main>'s content and outside the footer (measured on its own).
    const main = document.querySelector('main')
    const shell = [...document.body.querySelectorAll('*')].filter(e => !footer.contains(e) && !(main && e !== main && main.contains(e)))
        .map(e => ({ e, right: visibleRight(e, true) }))
    return {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        currentSection,
        rootFont: parseFloat(getComputedStyle(document.documentElement).fontSize),
        scrollWidth: document.documentElement.scrollWidth,
        bodyScrollWidth: document.body.scrollWidth,
        controls,
        footerMax,
        footerBoxes,
        breadcrumb: nav ? { ...box(nav), clipped: nav.scrollWidth > nav.clientWidth } : null,
        crumbLink: crumbLinkBox,
        // Unclipped elements in <main> past the viewport (page content), so a content overflow is not mistaken for a shell one.
        wide: content.filter(c => c.right > window.innerWidth + 1)
            .slice(0, 3).map(c => describe(c.e, c.right)),
        contentReach: content.reduce((max, c) => Math.max(max, c.right), 0),
        shellReach: shell.reduce((max, c) => Math.max(max, c.right), 0),
        shellWidest: shell.filter(c => c.right > window.innerWidth + 0.5).sort((x, y) => y.right - x.right).slice(0, 2).map(c => describe(c.e, c.right)),
        // The footer with every box inside it, clipped the same way; it also keeps its leaf-text reach.
        footerReach: Math.max(footerMax, reach([footer, ...footer.querySelectorAll('*')])),
    }
}

function problems(m, route, width) {
    const found = []
    if (m.missing) return { found: ['header or footer not mounted'] }
    if (m.shellReach > m.innerWidth + 0.5) found.push(`shell (header or other box outside <main>) extends to ${m.shellReach.toFixed(1)} > ${m.innerWidth}: ${m.shellWidest.join(', ')}`)
    if (m.scrollWidth > m.innerWidth) found.push(`document scrollWidth ${m.scrollWidth} > ${m.innerWidth}: ${m.wide.join(', ')}`)
    const live = m.controls.filter(c => !c.absent && c.width > 0)
    for (let i = 0; i < live.length; i++) {
        if (live[i].right > m.innerWidth + 0.5 || live[i].left < -0.5) found.push(`${live[i].name} outside the viewport (${live[i].left.toFixed(1)}..${live[i].right.toFixed(1)})`)
        for (let j = i + 1; j < live.length; j++) {
            const overlap = Math.min(live[i].right, live[j].right) - Math.max(live[i].left, live[j].left)
            const vertical = Math.min(live[i].bottom, live[j].bottom) - Math.max(live[i].top, live[j].top)
            if (overlap > 0.5 && vertical > 0.5) found.push(`${live[i].name} overlaps ${live[j].name} by ${overlap.toFixed(1)}px`)
        }
    }
    checkNavigation(m, live, found)
    if (route === '/users' && width >= 360 && width <= 375) checkUsersSection(m, found)
    if (m.footerReach > m.innerWidth + 0.5) found.push(`footer content reaches ${m.footerReach.toFixed(1)} > ${m.innerWidth}`)
    return { found }
}

function checkNavigation(m, live, found) {
    const menu = live.find(c => c.name === 'Toggle menu')
    const target = 2.75 * m.rootFont
    if (m.innerWidth <= 400 && (!menu || menu.width < target || menu.height < target)) found.push(`menu must be at least ${target}px square`)
    const link = m.crumbLink
    if (!link || !m.breadcrumb || m.breadcrumb.clipped || link.shownRight < link.right - 0.5) found.push('missing or clipped breadcrumb')
    if (link && (link.width < 24 || link.height < 24)) found.push('breadcrumb link under 24px')
}

function checkUsersSection(m, found) {
    const section = m.currentSection
    if (!section?.users || !section.visible || !m.breadcrumb) {
        found.push('missing, incorrect or hidden Users current section')
        return
    }
    const text = section.textBox
    if (text.width <= 0 || text.height <= 0) found.push('empty Users text range')
    const fits = bounds => text.left >= bounds.left - 0.5 && text.right <= bounds.right + 0.5
        && text.top >= bounds.top - 0.5 && text.bottom <= bounds.bottom + 0.5
    if (section.clipped || !fits(section.bounds)) found.push('Users text clipped by its own section')
    if (!fits(m.breadcrumb)) found.push('Users text outside breadcrumb')
    if (!fits({ left: 0, top: 0, right: m.innerWidth, bottom: m.innerHeight })) found.push('Users text outside viewport')
}

const controlNames = headerControls.map(c => (c instanceof RegExp ? [c.source, c.flags] : ['^' + c + '$', '']))
const out = '/proof/' + process.env.SIDE

async function capture(page, name) {
    await page.locator('header nav[aria-label="Current section"]').locator('..').screenshot({ path: out + '/' + name + '-crumb.png', animations: 'disabled' })
    await page.locator('footer').screenshot({ path: out + '/' + name + '-footer.png', animations: 'disabled' })
}

async function checkMobileLayout(page, theme, route) {
    const row = page.locator('footer > div')
    await expect(row).toHaveCSS('flex-direction', 'row')
    await expect(row.locator(':scope > div').nth(1)).toHaveCSS('flex-wrap', 'nowrap')
    if (route === '/users') {
        const heading = page.getByRole('heading', { name: 'User Management' }).locator('xpath=../..')
        await expect(heading).toHaveCSS('flex-direction', 'row')
        await expect(heading.getByRole('button', { name: 'Invite User' })).toBeVisible()
        await heading.screenshot({ path: out + '/' + theme + '-390-users.png', animations: 'disabled' })
        await page.locator('footer').screenshot({ path: out + '/' + theme + '-390-footer.png', animations: 'disabled' })
    }
}

async function checkShell(page, theme, mode) {
    const rows = []
    for (const route of routes) {
        await page.setViewportSize({ width: widths[0], height: 812 })
        await page.goto(route)
        await expect(page).toHaveURL(new RegExp(route + '/?$'))
        await page.getByRole('button', { name: 'Notifications' }).waitFor()
        await page.locator('footer').waitFor()
        if (mode.css) await page.addStyleTag({ content: `html{font-size:${mode.css}px !important}` })
        if (route === '/users') await page.getByRole('heading', { name: 'Sample Member' }).waitFor()
        await page.evaluate(() => document.fonts.ready.then(() => true))
        for (const width of widths) {
            await page.setViewportSize({ width, height: 812 })
            await page.locator('header').evaluate(async header => {
                const container = header.parentElement
                container.getBoundingClientRect()
                await Promise.allSettled(container.getAnimations().map(animation => animation.finished))
            })
            // Footer screenshots scroll the header offscreen. Start each width at the page top.
            await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }))
            const m = await page.evaluate(measure, { controlNames })
            const { found } = problems(m, route, width)
            const label = `${theme} ${mode.name} ${width}px ${route}`
            expect.soft(m.rootFont, label).toBe(mode.css ?? mode.defaultFont)
            expect.soft(await page.evaluate(() => document.documentElement.classList.contains('dark')), label).toBe(theme === 'dark')
            if (mode.defaultFont) expect.soft(await page.evaluate(() => matchMedia('(min-width: 24rem)').matches), label).toBe(width >= 24 * mode.defaultFont)
            expect.soft(found, label).toEqual([])
            if (width === 390 && mode.css === 16) await checkMobileLayout(page, theme, route)
            rows.push({ label, m, found })
            if (['/users', '/dashboard'].includes(route) && [360, 367, 368, 375].includes(width) && theme === 'light' && mode.css) {
                await capture(page, route.slice(1) + '-' + mode.name + '-' + width)
            }
        }
    }
    writeFileSync(out + '/' + theme + '-' + mode.name + '.json', JSON.stringify(rows))
}

for (const theme of themes) {
    for (const mode of rootModes) {
        test(`admin shell ${theme} ${mode.name}`, async ({ page, context }) => {
            await context.addInitScript(t => localStorage.setItem('evolution-combatives-theme', t), theme)
            if (mode.defaultFont) {
                const cdp = await context.newCDPSession(page)
                await cdp.send('Page.enable')
                await cdp.send('Page.setFontSizes', { fontSizes: { standard: mode.defaultFont, fixed: mode.defaultFont } })
            }
            await page.goto('/login?redirectTo=%2Fusers')
            await page.getByLabel(/email address/i).fill('admin@example.invalid')
            await page.getByLabel(/^password$/i).fill(process.env.LOCAL_PASSWORD)
            await page.getByRole('button', { name: /^sign in$/i }).click()
            await expect(page).toHaveURL(/\/users\/?$/)
            await checkShell(page, theme, mode)
        })
    }
}
