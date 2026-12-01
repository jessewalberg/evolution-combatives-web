/**
 * Browser errors on the Worker (docs/browser-errors.md): /errors, the site's one path to Sentry (Sentry's documented
 * `tunnel`), served by src/routes/errors.ts beside /ingest. The browser sends here and the Worker forwards: only
 * envelopes for this stage's own DSN, only to that DSN's host, each event rebuilt by the same function the browser
 * ran, and none of the visitor's headers (no cookie, the Supabase session's included). Ported from along-195 #81
 * (head 539ab8e).
 */
import clientFiles from 'virtual:client-assets'
import { type CleanErrorEvent, cleanErrorEvent } from '@/src/lib/browser-errors'
import { boundDsn, type Dsn, parseDsn, release, stage } from './sentry-dsn'

/** This build's own client files (vite.config.ts): a forged frame may name no other file. Null only in `vite dev`. */
const ASSETS: ReadonlySet<string> = new Set(clientFiles ?? [])

/** One event with its frames is a few KB; more than this is not ours. */
const MAX_BODY = 64 * 1024

const answer = (status: number, headers: Record<string, string> = {}) =>
    new Response(null, { status, headers: { 'Cache-Control': 'no-store', ...headers } })

/** At most `limit` bytes of the body as text, or undefined past it. */
async function bodyText(request: Request, limit: number): Promise<string | undefined> {
    const declared = Number(request.headers.get('Content-Length') ?? 0)
    if (declared > limit) return undefined
    if (!request.body) return ''
    const reader = request.body.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > limit) {
            await reader.cancel()
            return undefined
        }
        chunks.push(value)
    }
    return new Blob(chunks as BlobPart[]).text()
}

const fields = (value: unknown): Record<string, unknown> | undefined =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined

function parse(text: string): unknown {
    try {
        return JSON.parse(text)
    } catch {
        return undefined
    }
}

/**
 * The first event item of an envelope, rebuilt, or undefined. Only `event` items count; the SDK sends one per
 * envelope. An item with a `length` header (an attachment's form) ends the reading: none of ours has one.
 */
function firstEvent(lines: string[], origin: string): CleanErrorEvent | undefined {
    for (let at = 1; at + 1 < lines.length; at += 2) {
        const header = fields(parse(lines[at] ?? ''))
        if (!header || 'length' in header) return undefined
        if (header.type !== 'event') continue
        const raw = parse(lines[at + 1] ?? '')
        // Sentry must not infer an address: the SDK says so on every event.
        if (fields(fields(fields(raw)?.sdk)?.settings)?.infer_ip !== 'never') continue
        // The second pass: this build's files, and the stage's own release and environment whatever the envelope says.
        const clean = cleanErrorEvent(raw, origin, { assets: ASSETS, release: release(), environment: stage() })
        if (clean) return clean
    }
    return undefined
}

function envelope(dsn: Dsn, event: CleanErrorEvent): string {
    return [
        JSON.stringify({
            ...(event.event_id ? { event_id: event.event_id } : {}),
            sent_at: new Date().toISOString(),
            dsn: dsn.text,
            ...(event.sdk?.name && event.sdk.version ? { sdk: { name: event.sdk.name, version: event.sdk.version } } : {}),
        }),
        JSON.stringify({ type: 'event' }),
        JSON.stringify(event),
    ].join('\n')
}

/**
 * `POST /errors`: an envelope whose `dsn` header is this stage's own DSN, its first event rebuilt and posted to
 * `<DSN host>/api/<project>/envelope/`, an address built from the Worker's variable, never from the body. No cookie
 * or header of the visitor's goes with it.
 */
export async function errorsTunnel(request: Request): Promise<Response> {
    const dsn = boundDsn()
    if (!dsn) return answer(404)
    if (request.method !== 'POST') return answer(405, { Allow: 'POST' })
    if (request.headers.has('Content-Encoding')) return answer(415)
    const text = await bodyText(request, MAX_BODY)
    if (text === undefined) return answer(413)
    const lines = text.split('\n')
    const given = parseDsn(fields(parse(lines[0] ?? ''))?.dsn)
    if (!given || given.protocol !== dsn.protocol || given.key !== dsn.key || given.host !== dsn.host || given.project !== dsn.project)
        return answer(400)
    const event = firstEvent(lines, new URL(request.url).origin)
    // 200, as Sentry answers a dropped event: nothing was left to send.
    if (!event) return answer(200)
    const forwarded = await fetch(`${dsn.protocol}//${dsn.host}/api/${dsn.project}/envelope/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-sentry-envelope' },
        body: envelope(dsn, event),
        redirect: 'manual',
    }).catch(() => undefined)
    // The body Sentry answers is not passed on; its rate limit is.
    await forwarded?.body?.cancel()
    if (forwarded?.status === 429) {
        const limits = forwarded.headers.get('X-Sentry-Rate-Limits')
        const retry = forwarded.headers.get('Retry-After')
        return answer(429, { ...(limits ? { 'X-Sentry-Rate-Limits': limits } : {}), ...(retry ? { 'Retry-After': retry } : {}) })
    }
    return answer(forwarded?.ok ? 200 : 502)
}
