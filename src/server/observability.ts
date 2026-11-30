/**
 * Evolution Combatives - Request records (README.md, "Errors and request records")
 *
 * One allowlisted record per request, to the console (live tail, Workers
 * Issues) and to Workers Analytics Engine (binding REQUEST_RECORDS, one dataset
 * per stage). Adapted from the jessewalberg.com template (docs/app-defaults.md,
 * "Request records"); this app has no D1 and no scheduled run.
 *
 * A record holds only: route word, method, status, elapsed time, error tag,
 * request ID, stage and release. Never a URL, path, query, address, cookie,
 * header, body, email, user ID or error text. A throw or a 5xx answer logs the
 * same record once with console.error, so Workers Issues groups it by route
 * and tag.
 */

// A record names one of these words, never a part of the path.
const ROUTES = [
    'page_home', 'page_auth', 'page_subscription', 'page_dashboard', 'page_content', 'page_users',
    'page_qa', 'page_analytics', 'health', 'api_auth', 'api_admin', 'api_content', 'api_dashboard',
    'api_mobile', 'api_video', 'api_video_processing', 'api_upload', 'api_thumbnail', 'api_csrf',
    'api_other', 'webhook_stripe', 'webhook_stream', 'ingest', 'server_fn', 'asset', 'other',
] as const
type Route = (typeof ROUTES)[number]
type ErrorTag = 'UnhandledError' | 'ServerError'

const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
const STAGES = ['production', 'staging', 'preview', 'local']

const EXACT: Readonly<Record<string, Route>> = {
    '/': 'page_home', '/login': 'page_auth', '/sign-up': 'page_auth', '/forgot-password': 'page_auth',
    '/reset-password': 'page_auth', '/subscription-success': 'page_subscription',
    '/subscription-cancel': 'page_subscription', '/dashboard': 'page_dashboard', '/users': 'page_users',
    '/qa': 'page_qa', '/analytics': 'page_analytics', '/health': 'health', '/api/health': 'health',
    '/api/csrf-token': 'api_csrf', '/api/qa-video-thumbnail': 'api_thumbnail',
    '/api/webhooks/stripe': 'webhook_stripe', '/api/webhooks/cloudflare': 'webhook_stream',
}

// First match wins, so a longer prefix comes before a shorter one.
const PREFIXES: ReadonlyArray<readonly [string, Route]> = [
    ['/api/auth/', 'api_auth'], ['/api/admin/', 'api_admin'], ['/api/content/', 'api_content'],
    ['/api/dashboard/', 'api_dashboard'], ['/api/mobile/', 'api_mobile'],
    ['/api/video-processing/', 'api_video_processing'], ['/api/video/', 'api_video'],
    ['/api/cloudflare/', 'api_upload'], ['/api/', 'api_other'], ['/auth/', 'page_auth'],
    ['/dashboard/content/', 'page_content'], ['/dashboard/', 'page_dashboard'], ['/users/', 'page_users'],
    ['/qa/', 'page_qa'], ['/ingest/', 'ingest'], ['/_serverFn/', 'server_fn'], ['/assets/', 'asset'],
]

/** What a request for this path is recorded as, from the fixed list. */
export function routeWord(pathname: string): Route {
    const path = pathname.replace(/\/+$/, '') || '/'
    return EXACT[path] ?? PREFIXES.find(([prefix]) => path.startsWith(prefix))?.[1] ?? 'other'
}

/**
 * Error text stays out of the logs. TanStack Start prints a thrown error with
 * console.error, and the app's catch blocks pass errors along; a message or
 * stack can hold a URL, an email or a token. Installed once per isolate by the
 * Worker entry: an Error (or an error-shaped object) given to console.error or
 * console.warn prints as its name or code only. Strings are left as written.
 */
export function quietErrorText() {
    for (const level of ['error', 'warn'] as const) {
        const original = console[level].bind(console)
        console[level] = (...args: unknown[]) => original(...args.map(errorName))
    }
}

function errorName(arg: unknown): unknown {
    if (arg instanceof Error) return `[${/^[A-Za-z]{1,40}$/.test(arg.name) ? arg.name : 'Error'}]`
    if (arg && typeof arg === 'object' && ('message' in arg || 'stack' in arg)) {
        const code = (arg as { code?: unknown }).code
        return typeof code === 'string' && /^[A-Za-z0-9_]{1,32}$/.test(code) ? `[error ${code}]` : '[error]'
    }
    return arg
}

interface DatasetBinding {
    writeDataPoint(point: { indexes?: string[]; blobs?: string[]; doubles?: number[] }): void
}

// Memoized so the dynamic import is resolved once per isolate.
let workersEnvPromise: Promise<Record<string, unknown> | undefined> | undefined
function getWorkersEnv() {
    workersEnvPromise ??= import(/* @vite-ignore */ 'cloudflare:workers')
        .then((mod) => mod.env as Record<string, unknown>)
        .catch(() => undefined)
    return workersEnvPromise
}

const bounded = (value: number, maximum: number) =>
    Number.isFinite(value) ? Math.min(maximum, Math.max(0, value)) : 0
const oneOf = (list: readonly string[], value: unknown, fallback: string) =>
    typeof value === 'string' && list.includes(value) ? value : fallback

/**
 * The outermost boundary: runs the app, adds X-Request-ID and writes one
 * record. A throw becomes a plain 500 with no error text in the answer or log.
 */
export async function serve(request: Request, handle: () => Promise<Response>): Promise<Response> {
    const requestId = crypto.randomUUID()
    const started = performance.now()
    let response: Response
    let errorTag: ErrorTag | undefined
    try {
        response = await handle()
        if (response.status >= 500) errorTag = 'ServerError'
    } catch {
        // The thrown value is never read: its text can hold a URL, an email or
        // a query. The record below is the one line this failure logs.
        errorTag = 'UnhandledError'
        response = new Response(JSON.stringify({ error: 'Internal server error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
        })
    }
    const headers = new Headers(response.headers)
    headers.set('X-Request-ID', requestId)
    const result = new Response(response.body, { status: response.status, statusText: response.statusText, headers })

    let route: Route = 'other'
    try {
        route = routeWord(new URL(request.url).pathname)
    } catch {
        // An unparseable URL is recorded as `other`.
    }
    await write({ route, method: request.method, status: result.status, elapsedMs: performance.now() - started, errorTag, requestId })
    return result
}

/** Best effort: a broken sink never changes an answer. */
async function write(about: {
    route: Route
    method: string
    status: number
    elapsedMs: number
    errorTag?: ErrorTag
    requestId: string
}) {
    const workersEnv = await getWorkersEnv()
    const environment = import.meta.env.DEV ? 'local' : oneOf(STAGES, workersEnv?.APP_ENV, 'unknown')
    const release = /^[a-f0-9]{40}$/.test(__COMMIT_SHA__) ? __COMMIT_SHA__ : 'unknown'
    const route = oneOf(ROUTES, about.route, 'other')
    const method = oneOf(METHODS, about.method, 'OTHER')
    const status = Number.isInteger(about.status) ? bounded(about.status, 999) : 0
    const elapsedMs = Math.round(bounded(about.elapsedMs, 86_400_000))
    const errorTag = oneOf(['UnhandledError', 'ServerError'], about.errorTag, '')
    const requestId = /^[0-9a-f-]{36}$/.test(about.requestId) ? about.requestId : 'unknown'
    const severity = status >= 500 || errorTag ? 'ERROR' : 'INFO'

    try {
        const line = JSON.stringify({
            // Built from allowlisted values only; Workers Issues titles and groups an error by it.
            message: `${route} ${errorTag || status}`,
            timestamp: new Date().toISOString(),
            severity,
            app: 'evolution-combatives-admin',
            environment,
            release,
            requestId,
            route,
            method,
            status,
            elapsedMs,
            operation: 'request',
            ...(errorTag ? { errorTag } : {}),
        })
        if (severity === 'ERROR') console.error(line)
        else console.info(line)
    } catch {
        // Never fall back to raw errors or another sink.
    }

    // The same record in Workers Analytics Engine. Fixed positions shared with the
    // jessewalberg.com template; append, never reuse. Index: route. Blobs: environment,
    // release, route, method, error tag, severity, request ID. Doubles: status, elapsed
    // ms, D1 ms, D1 rows read, D1 rows written (always 0: this app has no D1).
    try {
        const dataset = workersEnv?.REQUEST_RECORDS as DatasetBinding | undefined
        dataset?.writeDataPoint({
            indexes: [route],
            blobs: [environment, release, route, method, errorTag, severity, requestId],
            doubles: [status, elapsedMs, 0, 0, 0],
        })
    } catch {
        // Best effort, like the console line.
    }
}
