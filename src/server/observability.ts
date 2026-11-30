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
 * header, body, email, user ID or error text. The record of a throw or a 5xx
 * answer goes to console.warn; the failure's one error-level line is its
 * sanitized Error (safeError below), which Workers Issues titles and groups.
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
 * Error text stays out of the logs, and what is needed to fix an error stays in.
 * TanStack Start prints a thrown route error (wrapped in HTTPError) with
 * console.error, and the app's catch blocks pass errors along; a message can hold
 * a URL, an email or a token. Installed once per isolate by the Worker entry: an
 * Error given to console.error or console.warn becomes safeError(error). An
 * error-shaped object that is not an Error prints its code or `[error]`. Strings
 * are left as written (README.md, "What a logged error holds").
 */
export function quietErrorText() {
    for (const level of ['error', 'warn'] as const) {
        const original = console[level].bind(console)
        console[level] = (...args: unknown[]) => original(...args.map(loggable))
    }
}

function loggable(arg: unknown): unknown {
    try {
        if (arg instanceof Error) return safe.has(arg) ? arg : safeError(arg)
        if (arg && typeof arg === 'object' && ('message' in arg || 'stack' in arg)) {
            const code = (arg as { code?: unknown }).code
            return typeof code === 'string' && /^[A-Za-z0-9_]{1,32}$/.test(code) ? `[error ${code}]` : '[error]'
        }
    } catch {
        return '[Error]'
    }
    return arg
}

// Errors this module built; the console wrapper passes them through unchanged.
const safe = new WeakSet<Error>()
const MAX_CHAIN = 5
const MAX_FRAMES = 20

/**
 * The only class labels a logged error may carry (README.md, "What a logged
 * error holds"); any other name prints as `Error`, so a class named from a
 * string (an email, say) cannot print. Read 2026-11-30 from the installed code.
 */
const ERROR_CLASSES = new Set([
    // JavaScript's built-in error classes.
    'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError',
    // DOMException names workerd 1.20261110.1 throws (its binary names them in more than its legacy table).
    'AbortError', 'TimeoutError', 'NetworkError', 'DataCloneError', 'NotFoundError', 'NotSupportedError',
    'InvalidStateError', 'InvalidCharacterError', 'InvalidAccessError', 'TypeMismatchError', 'DataError',
    'OperationError', 'QuotaExceededError',
    // h3 2.0.1-rc.20 (TanStack Start wraps a route's exception in it).
    'HTTPError',
    // @supabase/auth-js 2.112.2.
    'AuthError', 'AuthApiError', 'AuthUnknownError', 'CustomAuthError', 'AuthSessionMissingError',
    'AuthInvalidTokenResponseError', 'AuthInvalidCredentialsError', 'AuthImplicitGrantRedirectError',
    'AuthPKCEGrantCodeExchangeError', 'AuthPKCECodeVerifierMissingError', 'AuthRetryableFetchError',
    'AuthWeakPasswordError', 'AuthInvalidJwtError', 'AuthRefreshDiscardedError', 'LockAcquireTimeoutError',
    'NavigatorLockAcquireTimeoutError', 'ProcessLockAcquireTimeoutError', 'WebAuthnError', 'WebAuthnUnknownError',
    // @supabase/postgrest-js, storage-js and functions-js 2.112.2.
    'PostgrestError', 'StorageError', 'StorageApiError', 'StorageUnknownError', 'StorageVectorsError',
    'StorageVectorsApiError', 'StorageVectorsUnknownError', 'FunctionsError', 'FunctionsFetchError',
    'FunctionsHttpError', 'FunctionsRelayError',
    // stripe 22.4.0 (cjs/Error.js; these set no name, so the class's own name is matched).
    'StripeError', 'StripeCardError', 'StripeInvalidRequestError', 'StripeAPIError', 'StripeAuthenticationError',
    'StripePermissionError', 'StripeRateLimitError', 'StripeConnectionError', 'StripeSignatureVerificationError',
    'StripeIdempotencyError', 'StripeOAuthError', 'StripeInvalidGrantError', 'StripeInvalidClientError',
    'StripeOAuthInvalidRequestError', 'StripeInvalidScopeError', 'StripeUnsupportedGrantTypeError',
    'StripeUnsupportedResponseTypeError', 'RateLimitError', 'TemporarySessionExpiredError',
    // zod 4.6.7.
    'ZodError', '$ZodError', 'ZodEncodeError', '$ZodEncodeError', '$ZodAsyncError', 'ZodCyclicError',
    '$ZodCyclicError', 'ZodCompileAsyncError', 'ZodCompileUnsupportedError',
    // This app (src/lib/shared/utils/supabase-errors.ts, src/services/cloudflare-stream.ts).
    'EvolutionCombativesError', 'CloudflareStreamError', 'CloudflareStreamUploadError',
])

function classLabel(error: Error): string {
    const name = error.name
    if (typeof name === 'string' && ERROR_CLASSES.has(name)) return name
    const own = error.constructor?.name
    return typeof own === 'string' && own !== 'Error' && ERROR_CLASSES.has(own) ? own : 'Error'
}

// A frame's code location: `at [function (]<file URL>:<line>:<column>[)]`.
const FRAME = /^at (?:[^()]*? \()?(file:\/\/[^\s()]+):(\d{1,9}):(\d{1,9})\)?$/
const BUNDLE_PATH = /^\/[A-Za-z0-9_./-]{1,280}\.m?js$/
let bundleRoot: string | undefined

/** The folder of the module holding this code: `file:///bundle/` in Cloudflare, `dist/server/` locally. */
function ownBundle(): string {
    if (bundleRoot !== undefined) return bundleRoot
    bundleRoot = 'file:///bundle/'
    try {
        for (const line of (new Error().stack ?? '').split('\n')) {
            const match = FRAME.exec(line.trim())
            if (match) {
                bundleRoot = match[1].slice(0, match[1].lastIndexOf('/') + 1).replace(/assets\/$/, '')
                break
            }
        }
    } catch {
        // Keep the Cloudflare default.
    }
    return bundleRoot
}

/** `at <file URL>:<line>:<column>` for a frame inside this bundle, otherwise nothing. */
function ownFrame(line: string): string | undefined {
    const trimmed = line.trim()
    if (trimmed.includes('eval') || trimmed.includes('<anonymous>')) return undefined
    const match = FRAME.exec(trimmed)
    if (!match) return undefined
    const [, url, row, column] = match
    const root = ownBundle()
    const path = url.slice('file://'.length)
    if (!url.startsWith(root) || !BUNDLE_PATH.test(path) || path.includes('..')) return undefined
    return `at ${url}:${row}:${column}`
}

/**
 * A new Error that keeps only class labels and build-owned code locations of
 * `error` and its cause chain (outermost first, at most 5, a loop ends it),
 * never a message, the stack's first line, a function name or any other
 * property. name: the root cause's label; message: the labels joined by ` <- `,
 * led by `<route> <tag>: ` when the caller knows them (both from fixed lists);
 * stack: each label on its own line followed by its frames. A value that is not
 * an Error is its type (`[string]`). Any failure while building it gives
 * `[Error]` instead; it never throws.
 */
export function safeError(error: unknown, about?: { route: Route; errorTag: ErrorTag }): Error | string {
    try {
        const classes: string[] = []
        const lines: string[] = []
        const seen = new Set<unknown>()
        let root = 'Error'
        let current: unknown = error
        while (current !== undefined && current !== null && classes.length < MAX_CHAIN && !seen.has(current)) {
            seen.add(current)
            if (!(current instanceof Error)) {
                const type = `[${typeof current}]`
                classes.push(type)
                lines.push(type)
                break
            }
            const label = classLabel(current)
            classes.push(label)
            lines.push(label)
            root = label
            const stack = current.stack
            if (typeof stack === 'string') {
                let frames = 0
                for (const line of stack.split('\n', 1000)) {
                    const frame = ownFrame(line)
                    if (!frame) continue
                    lines.push(`    ${frame}`)
                    if (++frames >= MAX_FRAMES) break
                }
            }
            current = current.cause
        }
        const lead = about ? `${oneOf(ROUTES, about.route, 'other')} ${oneOf(['UnhandledError', 'ServerError'], about.errorTag, 'ServerError')}: ` : ''
        const out = new Error(lead + classes.join(' <- '))
        Object.defineProperty(out, 'name', { value: root, enumerable: false, configurable: true, writable: true })
        Object.defineProperty(out, 'stack', { value: lines.join('\n'), enumerable: false, configurable: true, writable: true })
        safe.add(out)
        return out
    } catch {
        return '[Error]'
    }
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
    let route: Route = 'other'
    try {
        route = routeWord(new URL(request.url).pathname)
    } catch {
        // An unparseable URL is recorded as `other`.
    }
    let response: Response
    let errorTag: ErrorTag | undefined
    try {
        response = await handle()
        if (response.status >= 500) errorTag = 'ServerError'
    } catch (thrown) {
        // The failure's one error-level line: its classes and code locations,
        // led by route and tag, never its text (a URL, an email or a query).
        errorTag = 'UnhandledError'
        console.error(safeError(thrown, { route, errorTag }))
        response = new Response(JSON.stringify({ error: 'Internal server error' }), {
            status: 500,
            headers: { 'Content-Type': 'application/json' },
        })
    }
    const headers = new Headers(response.headers)
    headers.set('X-Request-ID', requestId)
    const result = new Response(response.body, { status: response.status, statusText: response.statusText, headers })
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
        // A failure's error-level line is its sanitized Error (serve(), or the console
        // wrapper around TanStack's log); a string at error level would make Issues
        // open a second, stackless Issue titled by this text.
        if (severity === 'ERROR') console.warn(line)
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
