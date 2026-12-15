/* global Bun, URL, Response */
import { Miniflare, convertV4MiniflareOptions } from 'miniflare'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import { randomInt } from 'node:crypto'
import { chromium, expect } from '@playwright/test'

// Use the real route components, query defaults and Supabase SDK on a local Worker.
// Set QA_PG_BIN to a PostgreSQL bin directory for the disposable socket-only database check.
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
            export const useAuth = () => ({ user: { id: 'admin' }, profile: { admin_role: 'super_admin' },
                hasPermission: key => ['qa.write', 'analytics.read'].includes(key), isLoading: false })
        `))
        build.onLoad({ filter: /\/supabase-browser\.ts$/ }, () => source(`
            import { createClient } from '@supabase/supabase-js'
            const client = createClient(location.origin, 'standin')
            export const createClientComponentClient = () => client
        `))
        build.onResolve({ filter: /^@tanstack\/react-router$/ }, () => ({ path: 'router', namespace: 'qa' }))
        build.onLoad({ filter: /.*/, namespace: 'qa' }, () => source(`
            import { useSyncExternalStore } from 'react'
            const listeners = new Set()
            const subscribe = fn => { listeners.add(fn); return () => listeners.delete(fn) }
            export const createFileRoute = () => options => options
            export const useNavigate = () => ({ to }) => {
                history.pushState(null, '', to)
                listeners.forEach(fn => fn())
            }
            export const useParams = () => ({ id: useSyncExternalStore(subscribe, () => location.pathname).split('/').pop() })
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
rows.push(...rows.slice(0, 2).map((row, i) => ({
    ...row, id: 'q-' + (i + 1), title: 'Related ' + (i + 1), answers: []
})))
const template = { id: '00000000-0000-0000-0000-000000000003', title: 'Welcome', content: 'Welcome aboard', category: 'general', usage_count: 0 }
const metrics = []
let templateError = false, metricError = false
const fixtures = {
    async handleRequest(req) {
        const { pathname, searchParams: params } = new URL(req.url)
        if (pathname.startsWith('/qa')) return new Response('<main></main><script type="module" src="/app.js"></script>',
            { headers: { 'content-type': 'text/html' } })
        if (pathname === '/app.js') return new Response(bundle.outputs[0], { headers: { 'content-type': 'text/javascript' } })
        if (pathname === '/rest/v1/answer_templates') {
            if (templateError) return Response.json({ message: 'Unavailable' }, { status: 404 })
            return Response.json([template])
        }
        if (pathname === '/rest/v1/response_metrics') {
            if (metricError) return Response.json({ message: 'Unavailable' }, { status: 500 })
            metrics.push(await req.json())
            return new Response(null, { status: 201 })
        }
        if (pathname === '/rest/v1/answers' && req.method === 'POST') {
            const answer = { ...await req.json(), id: 'answer-' + inserts.length, created_at, admin: user }
            inserts.push(answer)
            rows.find(q => q.id === answer.question_id).answers.push(answer)
            return Response.json({ id: answer.id })
        }
        if (pathname === '/functions/v1/send-answer-notification') {
            notices.push(await req.json())
            if (notices.length === 4) return Response.json({ error: 'Rejected' })
            if (notices.length === 5) return new Response(null, { status: 204 })
            if (notices.length === 6) return Response.json(null)
            return Response.json({ success: notices.length >= 3 }, { status: notices.length === 1 ? 500 : 200 })
        }
        if (pathname !== '/rest/v1/questions') return new Response(null, { status: 404 })
        const id = params.get('id')
        if (id === 'neq.q-1') return Response.json([rows.at(-1)])
        const question = rows.find(q => id === 'eq.' + q.id)
        if (req.method === 'PATCH') {
            const patch = await req.json()
            if (!question) {
                bulk.push([id, patch.priority])
                return Response.json([])
            }
            attempts.set(id, (attempts.get(id) ?? 0) + 1)
            // Fail both the first request and React Query's automatic retry.
            if (!id.startsWith('eq.q-') && attempts.get(id) <= 2) return Response.json({ message: 'Busy' }, { status: 503 })
            Object.assign(question, patch)
            return Response.json({ id: question.id })
        }
        if (question) return Response.json(question)
        const start = Number(params.get('offset')), limit = Number(params.get('limit') ?? rows.length)
        if (params.get('select')?.includes('answers(')) pages.push([start, limit, params.get('order')])
        return Response.json(rows.slice(start, start + limit))
    }
}
const server = new Miniflare(convertV4MiniflareOptions({
    host: '127.0.0.1', port: randomInt(25000, 55001),
    workers: [{ name: 'qa', modules: true, script: 'export default { fetch(r, env) { return env.APP.fetch(r) } }',
        serviceBindings: { APP: fixtures.handleRequest } }]
}))
let browser
try {
    const url = await server.ready
    browser = await chromium.launch()
    const page = await browser.newPage()
    page.setDefaultTimeout(8000)
    page.on('pageerror', error => console.error(error.message))
    const button = name => page.getByRole('button', { name, exact: true })
    const row = title => page.locator('tbody tr', { hasText: title })
    const editor = page.locator('textarea'), search = page.getByPlaceholder('Search questions', { exact: false })
    const header = page.locator('thead input[type=checkbox]')
    await page.goto(url + 'qa')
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
    const opener = row('Alpha').getByLabel('Answer question')
    await opener.click()
    const dialog = page.getByRole('dialog', { name: 'Answer Question' })
    await expect(dialog).toHaveAttribute('aria-modal', 'true')
    await expect(button('Close answer')).toBeFocused()
    await page.keyboard.press('Shift+Tab')
    await expect(button('Cancel')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(button('Close answer')).toBeFocused()
    await editor.fill('Discard me')
    const activate = title => row(title).getByLabel('Answer question').dispatchEvent('click')
    await activate('Bravo')
    await expect(editor).toHaveValue('')
    await activate('Alpha')
    await expect(editor).toHaveValue('Discard me')
    await page.keyboard.press('Escape')
    await expect(dialog).toHaveCount(0)
    await expect(opener).toBeFocused()
    await opener.click()
    await expect(editor).toHaveValue('')
    await button('Cancel').click()
    console.log('PASS dialog name, focus wrap, Escape, restore and draft reset')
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
        if (id === '002') await page.goto(url + 'qa/002')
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
    const warning = page.getByRole('alert').filter({ hasText: 'Answer saved, but member notification failed' })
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
    await page.goto(url + 'qa/q-1')
    await button('Templates').click()
    await page.getByRole('button', { name: /Welcome/ }).click()
    await expect(editor).toHaveValue(template.content)
    await button('Post Answer').click()
    await expect(warning).toBeVisible()
    await expect.poll(() => metrics.length).toBe(2)
    assert.deepEqual(metrics[1], { admin_id: 'admin', question_id: 'q-1', template_used: template.id, response_time_minutes: 0 })
    await editor.fill('Private draft')
    await page.locator('#email-notification').uncheck()
    await button('Related').click()
    await page.getByRole('button', { name: /Related 2/ }).click()
    await expect(page).toHaveURL(url + 'qa/q-2')
    await expect(editor).toHaveValue('')
    await expect(page.locator('#email-notification')).toBeChecked()
    await expect(warning).toHaveCount(0)
    await expect(button('Retry notification')).toHaveCount(0)
    console.log('PASS template selection, timing payload, related draft and warning reset')
    templateError = metricError = true
    await page.reload()
    await button('Templates').click()
    await expect(page.getByText(/Templates unavailable/)).toBeVisible()
    for (const reply of ['Empty delivery', 'Null delivery']) {
        await editor.fill(reply)
        await button('Post Answer').click()
        await expect(page.getByText(/response metrics could not/)).toBeVisible()
        await expect(page.getByText('Answer saved and notification sent')).toHaveCount(reply === 'Empty delivery' ? 1 : 2)
        await expect(warning).toHaveCount(0)
        assert.equal(inserts.at(-1).is_official, true)
    }
    assert.equal(inserts.length, 5)
    console.log('PASS templates 404, metrics 500, official answers, empty and null delivery')
    if (Bun.env.QA_PG_BIN) verifyStorage(metrics[1])
} finally {
    await browser?.close()
    await server.dispose()
}

// Optional local database proof. Map the browser fixture's short IDs to UUIDs.
function verifyStorage(metric) {
    const bin = Bun.env.QA_PG_BIN
    const dir = mkdtempSync('/var/tmp/qa-pg-')
    const port = String(randomInt(25000, 55001))
    const ctl = (...args) => execFileSync(bin + '/pg_ctl', ['-D', dir, '-w', ...args])
    const sql = input => execFileSync('psql', ['-XAtq', '-v', 'ON_ERROR_STOP=1', '-h', dir, '-p', port,
        '-U', 'postgres', '-d', 'postgres'], { input, encoding: 'utf8' }).trim()
    execFileSync(bin + '/initdb', ['-D', dir, '-U', 'postgres', '-A', 'trust', '--locale=C', '--no-sync'])
    ctl('-l', dir + '/server.log', '-o', `-h '' -k ${dir} -p ${port}`, 'start')
    try {
        const admin = '00000000-0000-0000-0000-000000000001'
        const question = '00000000-0000-0000-0000-000000000002'
        const schema = 'supabase/migrations/'
        const alignment = readFileSync(schema + '20260807000000_align_admin_dashboard_schema.sql', 'utf8')
        const helpers = alignment.match(/CREATE OR REPLACE FUNCTION public\.current_user_admin_role\(\)[\s\S]*?GRANT EXECUTE ON FUNCTION public\.current_user_has_admin_role\(text\[\]\) TO authenticated;/)[0]
        sql(`create role authenticated; create role anon; create schema auth;
            grant usage on schema auth to authenticated;
            create function auth.uid() returns uuid language sql as $$ select '${admin}'::uuid $$;
            create table profiles(id uuid primary key, admin_role text);
            create table questions(id uuid primary key);
            insert into profiles values ('${admin}', 'super_admin'); insert into questions values ('${question}');
            ${helpers}
            ${readFileSync(schema + '20261215124500_qa_templates_metrics.sql', 'utf8')}
            insert into answer_templates(id,title,content) values ('${template.id}','Welcome','Welcome aboard');`)
        assert.equal(sql('set role authenticated; select content from answer_templates order by usage_count desc'), template.content)
        sql(`set role authenticated; insert into response_metrics(admin_id,question_id,template_used,response_time_minutes)
            values ('${admin}','${question}','${metric.template_used}',${metric.response_time_minutes})`)
        assert.equal(sql('select count(*), max(usage_count) from response_metrics join answer_templates on template_used = answer_templates.id'), '1|1')
        assert.equal(sql('update profiles set admin_role = null; set role authenticated; select count(*) from answer_templates'), '0')
        assert.equal(sql("select has_table_privilege('anon','answer_templates','select'), has_table_privilege('authenticated','response_metrics','select')"), 'f|f')
        console.log('PASS local migration, admin selection, metric persistence, usage count and member filtering')
    } finally {
        ctl('stop')
    }
}
