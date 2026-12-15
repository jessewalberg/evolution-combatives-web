/* global Bun, URL, Response */
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { chromium, expect } from '@playwright/test'

// Mount the real routes, query defaults, toast host and Supabase SDK without a deployed Worker.
const entry = `
    import { createRoot } from 'react-dom/client'
    import { QueryClientProvider } from '@tanstack/react-query'
    import { createQueryClient } from '../src/lib/query-client'
    import { Toaster } from 'sonner'
    import { Route as list } from '../src/routes/qa/index'
    import { Route as detail } from '../src/routes/qa/$id'
    const Page = location.pathname === '/qa' ? list.component : detail.component
    createRoot(document.querySelector('main')).render(
        <QueryClientProvider client={createQueryClient()}><Page /><Toaster expand /></QueryClientProvider>
    )
`
const bundle = await Bun.build({
    entrypoints: [import.meta.path], target: 'browser', define: { 'process.env.NODE_ENV': '"production"' },
    plugins: [{ name: 'qa-shell', setup(build) {
        const source = contents => ({ loader: 'tsx', contents })
        build.onLoad({ filter: /check-qa-admin\.mjs$/ }, () => source(entry))
        build.onLoad({ filter: /\/useAuth\.ts$/ }, () => source(`
            export const useAuth = () => ({ user: { id: 'admin' }, profile: { admin_role: 'support_admin' },
                hasPermission: key => key === 'qa.write', isLoading: false })
        `))
        build.onLoad({ filter: /\/supabase-browser\.ts$/ }, () => source(`
            import { createClient } from '@supabase/supabase-js'
            const client = createClient(location.origin, 'standin')
            export const createClientComponentClient = () => client
        `))
        build.onResolve({ filter: /^@tanstack\/react-router$/ }, () => ({ path: 'router', namespace: 'qa' }))
        build.onLoad({ filter: /.*/, namespace: 'qa' }, () => source(`
            export const createFileRoute = () => options => options
            export const useNavigate = () => ({ to }) => location.assign(to)
            export const useParams = () => ({ id: location.pathname.split('/').pop() })
        `))
    } }]
})
const created_at = '2026-12-01T00:00:00Z'
const user = { id: 'member', full_name: 'Member', email: 'member@example.invalid', created_at }
const rows = Array.from({ length: 101 }, (_, i) => ({
    id: String(i + 1).padStart(3, '0'), title: ['Alpha', 'Bravo'][i] ?? (i === 100 ? 'Archive' : 'Other'),
    status: 'pending', content: 'Question text', priority: 'medium', category: 'general', user_id: user.id,
    user, created_at, answers: i ? [] : [{ id: 'prior', content: 'Needle', admin: user, created_at }]
}))
const inserts = [], bulk = [], notices = [], attempts = new Map(), pages = []
const server = Bun.serve({
    hostname: '127.0.0.1', port: randomInt(25000, 55001),
    async fetch(req) {
        const { pathname, searchParams: params } = new URL(req.url)
        if (pathname.startsWith('/qa')) return new Response('<main></main><script type="module" src="/app.js"></script>',
            { headers: { 'content-type': 'text/html' } })
        if (pathname === '/app.js') return new Response(bundle.outputs[0], { headers: { 'content-type': 'text/javascript' } })
        if (pathname === '/rest/v1/answers' && req.method === 'POST') {
            const answer = { ...await req.json(), id: 'answer-' + inserts.length, created_at, admin: user }
            inserts.push(answer)
            rows.find(q => q.id === answer.question_id).answers.push(answer)
            return Response.json({ id: answer.id })
        }
        if (pathname === '/functions/v1/send-answer-notification') {
            notices.push(await req.json())
            return Response.json({ success: notices.length >= 3 }, { status: notices.length === 1 ? 500 : 200 })
        }
        if (pathname !== '/rest/v1/questions') return new Response(null, { status: 404 })
        const id = params.get('id')
        const question = rows.find(q => id === 'eq.' + q.id)
        if (req.method === 'PATCH') {
            const patch = await req.json()
            if (!question) {
                bulk.push([id, patch.priority])
                return Response.json([])
            }
            attempts.set(id, (attempts.get(id) ?? 0) + 1)
            // Fail both the first request and React Query's automatic retry.
            if (attempts.get(id) <= 2) return Response.json({ message: 'Busy' }, { status: 503 })
            Object.assign(question, patch)
            return Response.json({ id: question.id })
        }
        if (question) return Response.json(question)
        const start = Number(params.get('offset')), limit = Number(params.get('limit') ?? rows.length)
        if (params.get('select')?.includes('answers(')) pages.push([start, limit, params.get('order')])
        return Response.json(rows.slice(start, start + limit))
    }
})
let browser
try {
    browser = await chromium.launch()
    const page = await browser.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', error => console.error(error.message))
    const button = name => page.getByRole('button', { name, exact: true })
    const row = title => page.locator('tbody tr', { hasText: title })
    const editor = page.locator('textarea'), search = page.getByPlaceholder('Search questions', { exact: false })
    const header = page.locator('thead input[type=checkbox]')
    await page.goto(server.url + 'qa')
    await expect(page.locator('tbody tr')).toHaveCount(100)
    for (const close of ['Cancel', 'Close answer']) {
        await row('Alpha').getByLabel('Answer question').click()
        await editor.fill('Only for Alpha')
        await button(close).click()
        await row('Bravo').getByLabel('Answer question').click()
        await expect(editor).toHaveValue('')
        await expect(button('Post Answer')).toBeDisabled()
        await button('Cancel').click()
    }
    console.log('PASS both draft close controls')
    await row('Alpha').getByRole('checkbox').check()
    await search.fill('Bravo')
    await expect(page.locator('tbody tr')).toHaveCount(1)
    await expect(header).not.toBeChecked()
    await expect(button('Set High Priority')).toHaveCount(0)
    await row('Bravo').getByRole('checkbox').check()
    await expect(header).toBeChecked()
    await expect(page.getByText('1 question(s) selected')).toBeVisible()
    await button('Set High Priority').click()
    await expect(page.getByText('Questions updated successfully')).toBeVisible()
    assert.deepEqual(bulk, [['in.(002)', 'high']])
    console.log('PASS filtered header, count and bulk target')
    for (const [term, title] of [['archive', 'Archive'], ['NEEDLE', 'Alpha']]) {
        await search.fill(term)
        await expect(page.locator('tbody tr')).toHaveCount(1)
        await expect(row(title)).toBeVisible()
    }
    assert.ok(pages.some(([start, size, order]) => start === 100 && size === 100 && order === 'created_at.desc,id.asc'))
    console.log('PASS stable second page and answer-only search')
    await header.check()
    await expect(row('Alpha').getByRole('checkbox')).toBeChecked()
    await header.uncheck()
    await row('Alpha').getByLabel('Answer question').click()
    for (const id of ['001', '002']) {
        if (id === '002') await page.goto(server.url + 'qa/002')
        await editor.fill('  Response  ')
        await button('Post Answer').click()
        await expect(page.getByText(/Answer saved\. Retry/)).toBeVisible()
        await button('Post Answer').click()
        if (id === '001') await expect(editor).toHaveCount(0)
        else await expect(editor).toHaveValue('')
        assert.equal(attempts.get('eq.' + id), 3)
        assert.equal(rows.find(q => q.id === id).status, 'answered')
        assert.equal(inserts.filter(a => a.question_id === id && a.is_official && a.content === 'Response').length, 1)
    }
    const warning = page.locator('[data-sonner-toast][data-removed=false]').filter({ hasText: 'Answer saved, but member notification failed' })
    for (let i = 1; i <= 2; i++) {
        await expect.poll(() => notices.length).toBe(i)
        await expect(warning.last()).toBeVisible()
        await warning.getByRole('button', { name: 'Retry notification' }).click()
    }
    await expect(page.getByText('Answer saved and notification sent')).toBeVisible()
    assert.deepEqual(notices, Array(3).fill({ questionId: '002', answerId: inserts[1].id,
        userId: user.id, sendEmail: true, sendPush: true }))
    assert.equal(inserts.length, 2)
    assert.equal(attempts.get('eq.002'), 3)
    console.log('PASS list and detail 503 recovery, HTTP and payload warnings, delivery-only retries')
} finally {
    await browser?.close()
    await server.stop(true)
}
