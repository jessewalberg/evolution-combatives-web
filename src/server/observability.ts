/**
 * Evolution Combatives - Request records (README.md, "Errors and request records")
 *
 * One allowlisted record per request, to the console (live tail, Workers
 * Issues) and to Workers Analytics Engine (binding REQUEST_RECORDS, one dataset
 * per stage). Adapted from the jessewalberg.com template (docs/app-defaults.md,
 * "Request records"); this app has no D1, and its one scheduled run (the hourly fill) is recorded by runScheduled().
 *
 * A record holds only: route word, method, status, elapsed time, error tag,
 * request ID, stage and release. Never a URL, path, query, address, cookie,
 * header, body, email, user ID or error text. The record of a throw or a 5xx
 * answer goes to console.warn; the failure's one error-level line is its
 * sanitized Error (safeError below), which Workers Issues titles and groups.
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { callSitesOf } from './call-sites'

// A record names one of these words, never a part of the path.
const ROUTES = [
    'page_home', 'page_auth', 'page_subscription', 'page_dashboard', 'page_content', 'page_users',
    'page_qa', 'page_analytics', 'page_share', 'health', 'api_auth', 'api_admin', 'api_content', 'api_dashboard',
    'api_mobile', 'api_video', 'api_video_processing', 'api_upload', 'api_thumbnail', 'api_csrf',
    'api_other', 'webhook_stripe', 'webhook_stream', 'ingest', 'errors', 'server_fn', 'asset', 'other',
    // Not a path: the production Worker's hourly run (runScheduled below, docs/video-processing.md).
    'scheduled_fill',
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
    // Browser errors' tunnel to Sentry (docs/browser-errors.md).
    '/errors': 'errors',
}

// First match wins, so a longer prefix comes before a shorter one.
const PREFIXES: ReadonlyArray<readonly [string, Route]> = [
    ['/api/auth/', 'api_auth'], ['/api/admin/', 'api_admin'], ['/api/content/', 'api_content'],
    ['/api/dashboard/', 'api_dashboard'], ['/api/mobile/', 'api_mobile'],
    ['/api/video-processing/', 'api_video_processing'], ['/api/video/', 'api_video'],
    ['/api/cloudflare/', 'api_upload'], ['/api/', 'api_other'], ['/auth/', 'page_auth'],
    ['/dashboard/content/', 'page_content'], ['/dashboard/', 'page_dashboard'], ['/users/', 'page_users'],
    ['/qa/', 'page_qa'], ['/video/', 'page_share'], ['/category/', 'page_share'], ['/discipline/', 'page_share'],
    ['/instructor/', 'page_share'], ['/ingest/', 'ingest'], ['/_serverFn/', 'server_fn'], ['/assets/', 'asset'],
]

/** What a request for this path is recorded as, from the fixed list. */
export function routeWord(pathname: string): Route {
    const path = pathname.replace(/\/+$/, '') || '/'
    return EXACT[path] ?? PREFIXES.find(([prefix]) => path.startsWith(prefix))?.[1] ?? 'other'
}

/**
 * Error text stays out of the logs, and what is needed to fix an error stays in.
 * TanStack Start prints a thrown route error with console.error (since 1.169,
 * the error itself), and the app's catch blocks pass errors along; a message can hold
 * a URL, an email or a token. Installed once per isolate by the Worker entry: an
 * Error given to console.error or console.warn becomes safeError(error). An
 * error-shaped object that is not an Error prints its code or `[error]`. Strings
 * are left as written (README.md, "What a logged error holds").
 *
 * One error-level line per request, ever: inside a request's scope (serve()), its
 * first console.error prints at error level and every later one at warn level,
 * including lines logged after the answer started (a streamed body's pull()).
 */
interface RequestScope {
    errorLines: number
}
const requestScope = new AsyncLocalStorage<RequestScope>()
const wrapped = Symbol.for('evolutionCombatives.quietErrorText')

export function quietErrorText() {
    const target = console as unknown as Record<PropertyKey, unknown>
    if (target[wrapped]) return
    target[wrapped] = true
    const error = console.error.bind(console)
    const warn = console.warn.bind(console)
    console.error = (...args: unknown[]) => {
        const mapped = args.map(loggable)
        const scope = requestScope.getStore()
        if (scope && scope.errorLines > 0) return warn(...mapped)
        if (scope) scope.errorLines += 1
        error(...mapped)
    }
    console.warn = (...args: unknown[]) => warn(...args.map(loggable))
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
/** At most this many links in a chain; the message then ends ` <- …`. */
const MAX_LINKS = 16
const MAX_FRAMES = 20
const MAX_ALL_FRAMES = 100

/**
 * The only class labels a logged error may carry (README.md, "What a logged
 * error holds"); any other name prints as `Error`, so a class named from a
 * string (an email, say) cannot print. Read 2026-11-30 from the installed code; the library classes again
 * 2026-12-01 (supabase-js 2.119.2's are unchanged; stripe 22.6.2 adds HttpClientRuntimeError, thrown only by
 * its Stripe Script client, which this app does not use, so it is not listed).
 */
const ERROR_CLASSES = new Set([
    // JavaScript's built-in error classes.
    'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError',
    // DOMException names workerd 1.20261110.1 throws (its binary names them in more than its legacy table).
    'AbortError', 'TimeoutError', 'NetworkError', 'DataCloneError', 'NotFoundError', 'NotSupportedError',
    'InvalidStateError', 'InvalidCharacterError', 'InvalidAccessError', 'TypeMismatchError', 'DataError',
    'OperationError', 'QuotaExceededError',
    // @supabase/auth-js 2.119.2.
    'AuthError', 'AuthApiError', 'AuthUnknownError', 'CustomAuthError', 'AuthSessionMissingError',
    'AuthInvalidTokenResponseError', 'AuthInvalidCredentialsError', 'AuthImplicitGrantRedirectError',
    'AuthPKCEGrantCodeExchangeError', 'AuthPKCECodeVerifierMissingError', 'AuthRetryableFetchError',
    'AuthWeakPasswordError', 'AuthInvalidJwtError', 'AuthRefreshDiscardedError', 'LockAcquireTimeoutError',
    'NavigatorLockAcquireTimeoutError', 'ProcessLockAcquireTimeoutError', 'WebAuthnError', 'WebAuthnUnknownError',
    // @supabase/postgrest-js, storage-js and functions-js 2.119.2.
    'PostgrestError', 'StorageError', 'StorageApiError', 'StorageUnknownError', 'StorageVectorsError',
    'StorageVectorsApiError', 'StorageVectorsUnknownError', 'FunctionsError', 'FunctionsFetchError',
    'FunctionsHttpError', 'FunctionsRelayError',
    // stripe 22.6.2 (cjs/Error.js; these set no name, so the class's own name is matched).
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

/** A module's file, relative to the bundle root: a `.js` file, no `..`. */
const FILE = /^[A-Za-z0-9_][A-Za-z0-9_./-]*\.js$/
// undefined: not read yet; null: no root, so no frames (labels remain).
let bundleRoot: string | null | undefined

/**
 * What comes before a module's file name in its script name, read from this
 * code's own call site (README.md, "What a logged error holds"): nothing on
 * Cloudflare, which names a module by its bare bundle path (`assets/x.js`, the
 * same as its file name); the build's `file://` folder in local workerd, where
 * Miniflare names it by a URL ending in `/` plus the file name; otherwise none.
 */
function rootOf(): string | null {
    if (bundleRoot !== undefined) return bundleRoot
    bundleRoot = null
    try {
        const own = callSitesOf(new Error())?.[0]
        const script = own?.script
        const file = own?.file
        if (typeof script === 'string' && typeof file === 'string' && FILE.test(file) && !file.includes('..')) {
            if (script === file) bundleRoot = ''
            else if (script.endsWith(`/${file}`)) {
                const found = script.slice(0, script.length - file.length)
                if (/^file:\/\/\/[A-Za-z0-9_./-]*\/$/.test(found)) bundleRoot = found
            }
        }
    } catch {
        // No root: frames are dropped, labels remain.
    }
    return bundleRoot
}

const whole = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0

/**
 * Each of an error's call sites inside this bundle, as `at <root><file>:<line>:<column>`, at most 20.
 * Read from V8's structured call sites (src/server/call-sites.ts), never from stack text, so a message
 * or a stack replaced with text cannot become a frame. Not eval, not native; the script name is exactly
 * `<root><file>`; line and column are positive integers.
 */
function framesOf(error: Error): string[] {
    const root = rootOf()
    if (root === null) return []
    const recorded = callSitesOf(error)
    if (!recorded) return []
    const kept: string[] = []
    for (const site of recorded) {
        if (kept.length === MAX_FRAMES) break
        const { script, file, line, column } = site
        if (site.isEval !== false || site.isNative !== false) continue
        if (typeof file !== 'string' || !FILE.test(file) || file.includes('..')) continue
        if (script !== `${root}${file}` || !whole(line) || !whole(column)) continue
        kept.push(`at ${root}${file}:${line}:${column}`)
    }
    return kept
}

/**
 * A new Error that keeps only class labels and build-owned code locations of
 * `error` and its cause chain (outermost first, at most 16 links, then ` <- …`;
 * a loop ends it), never a message, a function name or any other property.
 * name: the root cause's label; message: the labels joined by ` <- `, led by
 * `<route> <tag>: ` when the caller knows them (both from fixed lists); stack:
 * each label on its own line followed by its frames (20 a link, 100 in all, the
 * root cause's first). A value that is not an Error is its type (`[string]`).
 * Any failure while building it gives `[Error]` instead; it never throws.
 */
export function safeError(error: unknown, about?: { route: Route; errorTag: ErrorTag }): Error | string {
    try {
        const links: Array<{ label: string; frames: string[] }> = []
        const seen = new Set<unknown>()
        let root = 'Error'
        let rootIndex = 0
        let cut = false
        let current: unknown = error
        while (current !== undefined && current !== null && !seen.has(current)) {
            if (links.length === MAX_LINKS) {
                cut = true
                break
            }
            seen.add(current)
            if (!(current instanceof Error)) {
                links.push({ label: `[${typeof current}]`, frames: [] })
                break
            }
            const label = classLabel(current)
            root = label
            rootIndex = links.length
            links.push({ label, frames: framesOf(current) })
            current = current.cause
        }
        // 20 frames a link (framesOf), 100 in all: the root cause's first, then the others outermost first.
        const allowed = links.map(() => 0)
        let budget = MAX_ALL_FRAMES
        for (const index of [rootIndex, ...links.keys()].filter((i, at, all) => all.indexOf(i) === at)) {
            allowed[index] = Math.min(links[index]?.frames.length ?? 0, budget)
            budget -= allowed[index]
        }
        const classes = links.map((link) => link.label)
        const lines = links.flatMap((link, index) => [link.label, ...link.frames.slice(0, allowed[index]).map((frame) => `    ${frame}`)])
        const lead = about ? `${oneOf(ROUTES, about.route, 'other')} ${oneOf(['UnhandledError', 'ServerError'], about.errorTag, 'ServerError')}: ` : ''
        const out = new Error(lead + classes.join(' <- ') + (cut ? ' <- …' : ''))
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
 * Each request runs in its own scope, so it logs one error-level line, ever.
 */
export function serve(request: Request, handle: () => Promise<Response>): Promise<Response> {
    return requestScope.run({ errorLines: 0 }, () => boundary(request, handle))
}

async function boundary(request: Request, handle: () => Promise<Response>): Promise<Response> {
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

/**
 * The boundary of a scheduled run (docs/video-processing.md): one record per run, like serve() for a request, with
 * method OTHER and status 200, or 500 when `task` reports a failure (ServerError) or throws (UnhandledError). Every
 * console.error inside the run prints at warn level; a failed run then logs its one error-level line, a sanitized
 * Error led by the route word and tag. It never throws.
 */
export async function runScheduled(route: Route, task: () => Promise<boolean>): Promise<void> {
    const started = performance.now()
    let errorTag: ErrorTag | undefined
    try {
        if (!(await requestScope.run({ errorLines: 1 }, task))) errorTag = 'ServerError'
    } catch (thrown) {
        errorTag = 'UnhandledError'
        console.error(safeError(thrown, { route, errorTag }))
    }
    if (errorTag === 'ServerError') console.error(safeError(new Error(), { route, errorTag }))
    const status = errorTag ? 500 : 200
    await write({ route, method: 'OTHER', status, elapsedMs: performance.now() - started, errorTag, requestId: crypto.randomUUID() })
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
            // Cloudflare reads a JSON line's `severity` as its level even at console.warn, so a failing
            // record's console copy says WARN; its Analytics Engine row below keeps ERROR (README.md,
            // "Errors and request records").
            severity: severity === 'ERROR' ? 'WARN' : severity,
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
        // open a second, stackless Issue titled by this text. The one exception to the log-line allowlist:
        // `line` holds only the allowlisted fields built above, which check:records verifies.
        // eslint-disable-next-line local/server-log-allowlist
        if (severity === 'ERROR') console.warn(line)
        // eslint-disable-next-line local/server-log-allowlist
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
