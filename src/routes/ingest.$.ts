import { createFileRoute } from '@tanstack/react-router'
import { sanitizeEvent, type SanitizedEvent } from '@/src/lib/analytics-events'

const POSTHOG_ORIGIN = 'https://us.i.posthog.com'
/** The SDK's event endpoints; everything else (flags, config, scripts, recordings) is refused. */
const EVENT_PATHS = new Set(['/e/', '/i/v0/e/', '/batch/'])
/** Largest body read, compressed or not; the SDK's batches are a few kilobytes. */
const MAX_BODY_BYTES = 64 * 1024
const MAX_DECODED_BYTES = 256 * 1024

const notFound = () => Response.json({ error: 'Not found' }, { status: 404 })

/** A fresh copy on its own ArrayBuffer (never a SharedArrayBuffer), so it is a BlobPart under TypeScript 5.9's DOM types. */
async function readCapped(stream: ReadableStream<Uint8Array> | null, max: number): Promise<Uint8Array<ArrayBuffer> | null> {
    if (!stream) return new Uint8Array()
    const reader = stream.getReader()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > max) {
            await reader.cancel()
            return null
        }
        chunks.push(value)
    }
    const bytes = new Uint8Array(size)
    let at = 0
    for (const chunk of chunks) {
        bytes.set(chunk, at)
        at += chunk.byteLength
    }
    return bytes
}

/** The SDK's bodies: gzip (by query or by its bytes), base64 form data (`compression=base64`) or plain JSON. */
async function readEvents(request: Request, compression: string | null): Promise<unknown[] | null> {
    const raw = await readCapped(request.body, MAX_BODY_BYTES)
    if (!raw) return null
    let bytes: Uint8Array | null = raw
    if (compression === 'gzip-js' || compression === 'gzip' || (raw[0] === 0x1f && raw[1] === 0x8b)) {
        bytes = await readCapped(new Blob([raw]).stream().pipeThrough(new DecompressionStream('gzip')), MAX_DECODED_BYTES).catch(() => null)
    }
    if (!bytes) return null
    let text = new TextDecoder().decode(bytes)
    if (compression === 'base64' || text.startsWith('data=')) {
        try {
            text = atob(new URLSearchParams(text).get('data') ?? '')
        } catch {
            return null
        }
    }
    try {
        const parsed: unknown = JSON.parse(text)
        if (Array.isArray(parsed)) return parsed
        if (parsed && typeof parsed === 'object') {
            const batch = (parsed as { batch?: unknown }).batch
            if (Array.isArray(batch)) return batch
            return [parsed]
        }
    } catch {
        // Not JSON.
    }
    return null
}

/**
 * PostHog reverse proxy for the browser SDK (docs/analytics.md). It forwards only event posts, and never a body as
 * it came: each event is rebuilt from the allowlist (src/lib/analytics-events.ts) and anything that does not fit
 * is dropped, so a forged request cannot carry a name, an address, a URL or free text in an SDK field. A request
 * with a Supabase session cookie forwards nothing, and one with `Sec-GPC: 1` or `DNT: 1` gets a 204. No header
 * of the visitor's is forwarded (no cookie, Referer, user agent or address). A build without a key (staging,
 * preview, proofs) forwards nothing.
 */
async function proxyToPostHog(request: Request): Promise<Response> {
    const url = new URL(request.url)
    // The browser SDK's instance prefix (/ingest/g<n>, src/lib/analytics.ts) is not part of PostHog's path.
    const path = `${url.pathname.replace(/^\/ingest/, '').replace(/^\/g\d+(?=\/)/, '').replace(/\/+$/, '')}/`
    const token = import.meta.env.VITE_POSTHOG_KEY || ''
    if (request.method !== 'POST' || !EVENT_PATHS.has(path) || !token) return notFound()
    // The browser's privacy signal (Global Privacy Control, Do Not Track) is a refusal: the page never sends with it,
    // and should one ever do, the server sends nothing on.
    if (request.headers.get('sec-gpc') === '1' || request.headers.get('dnt') === '1') return new Response(null, { status: 204 })

    // A signed-in browser sends nothing (an old cached bundle on an admin page included): same-origin posts carry
    // the Supabase session cookie. Answer as PostHog would, forward nothing.
    if (/(?:^|;\s*)sb-[^=;]*-auth-token(?:\.\d+)?=/.test(request.headers.get('cookie') ?? '')) return Response.json({ status: 'Ok' })

    const events = await readEvents(request, url.searchParams.get('compression'))
    if (!events) return Response.json({ error: 'Invalid body' }, { status: 400 })
    const clean = events.map((event) => sanitizeEvent(event, token)).filter((event): event is SanitizedEvent => event !== null)
    // Nothing fit the allowlist: answer as PostHog would, send nothing.
    if (!clean.length) return Response.json({ status: 'Ok' })

    const response = await fetch(`${POSTHOG_ORIGIN}/i/v0/e/`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(clean),
        redirect: 'manual',
    })
    return new Response(response.body, {
        status: response.status,
        headers: { 'content-type': response.headers.get('content-type') ?? 'application/json' },
    })
}

export const Route = createFileRoute('/ingest/$')({
    server: {
        handlers: {
            GET: () => notFound(),
            POST: ({ request }) => proxyToPostHog(request),
            OPTIONS: () => notFound(),
        },
    },
})
