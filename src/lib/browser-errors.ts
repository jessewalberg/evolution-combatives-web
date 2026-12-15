/**
 * Browser errors (docs/browser-errors.md): the one function that builds every error event that leaves for Sentry.
 * The browser runs it in the SDK's beforeSend, and the Worker runs it again on whatever reaches /errors before
 * forwarding (src/server/browser-errors.ts). Allowlists, not pattern masking: a URL leaves only as a route pattern, a
 * message only as fixed text written here, so a member's name, an email or anything typed cannot. Ported from
 * along-195 #81 (head 539ab8e), adapted to this app's routes and its signed-in admin.
 */

import { isServerFailure } from './visitor-error'

/** This site's path to Sentry (the SDK's `tunnel`). */
export const ERRORS_PATH = '/errors'

/** What the page is told: only when the stage has a valid DSN. */
export interface BrowserErrorsConfig {
    dsn: string
    environment: string
    release: string
}

/**
 * Pages where a member's data is typed or shown: an email, a name or a password typed, a token or Stripe's session
 * id in the address, members listed, a member's page, members' questions. An event from one carries the error's
 * class and the route, nothing else.
 */
const MEMBER_PAGES = new Set([
    '/login', '/sign-up', '/forgot-password', '/reset-password', '/auth/confirm', '/subscription-success',
    '/subscription-cancel', '/dashboard', '/analytics', '/users', '/qa', '/users/:id', '/qa/:id',
])
/** The content admin's pages: they send the whole fixed event. */
const CONTENT_PAGES = new Set([
    '/dashboard/content/videos', '/dashboard/content/videos/upload', '/dashboard/content/categories',
    '/dashboard/content/disciplines', '/dashboard/content/processing',
])
/** Pages with an id in the path, by any segment or already as their pattern. Never the id. */
const ID_PAGES: ReadonlyArray<readonly [RegExp, string]> = [
    [/^\/users\/[^/]{1,200}$/, '/users/:id'],
    [/^\/qa\/[^/]{1,200}$/, '/qa/:id'],
    [/^\/dashboard\/content\/videos\/[^/]{1,200}\/edit$/, '/dashboard/content/videos/:id/edit'],
    [/^\/dashboard\/content\/videos\/[^/]{1,200}\/preview$/, '/dashboard/content/videos/:id/preview'],
]
/** A built file as Vite names it: `<name>-<8-character hash>.<js|css>`. */
const ASSET = /^\/assets\/[A-Za-z_$][\w$.-]{0,63}-[\w-]{8}\.(?:js|mjs|css)$/

/**
 * The route pattern of a page that sends, else nothing. Any path that is not a page of the app (a missing page, `/`,
 * which only redirects, /api/*, /ingest, /errors, the calls under /_serverFn) sends nothing.
 */
export function routePattern(pathname: string): string | undefined {
    const path = pathname.replace(/\/+$/, '') || '/'
    if (MEMBER_PAGES.has(path) || CONTENT_PAGES.has(path)) return path
    return ID_PAGES.find(([shape]) => shape.test(path))?.[1]
}

/** Whether a page that sends shows or takes a member's data (above). */
export const holdsMemberData = (pattern: string) => MEMBER_PAGES.has(pattern)

/**
 * A URL as it may leave: this site's origin with a route pattern or a built asset's path, `/:other` for any other
 * path here, `:external` for another site. Never a query or fragment. Given `assets` (the Worker's list of this
 * build's own client files), a built asset must be one of them: a forged `/assets/<any text>-<8 characters>.js` is
 * `/:other`.
 */
export function scrubUrl(value: unknown, origin: string, assets?: ReadonlySet<string>): string | undefined {
    if (typeof value !== 'string' || !value) return undefined
    try {
        const url = new URL(value, origin)
        if (url.origin !== origin) return ':external'
        const known = ASSET.test(url.pathname) && (!assets || assets.has(url.pathname))
            ? url.pathname
            : (routePattern(url.pathname) ?? '/:other')
        return `${origin}${known}`
    } catch {
        return undefined
    }
}

// Messages (docs/browser-errors.md, the table): no part of a message is ever copied. A message of a known engine or
// network shape is replaced by that shape's fixed text, written here; anything else becomes the class name.

/** Messages that are the whole text, already fixed: kept as they are. */
const EXACT = new Set([
    'Importing a module script failed.',
    'Maximum call stack size exceeded',
    'Failed to fetch',
    'Load failed',
    'NetworkError when attempting to fetch resource.',
    'ResizeObserver loop limit exceeded',
    'ResizeObserver loop completed with undelivered notifications.',
    'The operation was aborted.',
    'The user aborted a request.',
])
const DYNAMIC_IMPORT = 'Failed to fetch dynamically imported module'
/** Shapes with a variable part, each replaced whole by its fixed text. */
const SHAPES: ReadonlyArray<{ matches: (text: string) => boolean; text: string }> = [
    { matches: (text) => /^Cannot read properties of (?:undefined|null)\b/.test(text), text: 'Cannot read properties of undefined or null' },
    { matches: (text) => /^Cannot set properties of (?:undefined|null)\b/.test(text), text: 'Cannot set properties of undefined or null' },
    { matches: (text) => text.endsWith(' is not a function'), text: 'A value is not a function' },
    { matches: (text) => text.endsWith(' is not defined'), text: 'A variable is not defined' },
    { matches: (text) => text.endsWith(' is not iterable'), text: 'A value is not iterable' },
    { matches: (text) => text.endsWith(' is not a constructor'), text: 'A value is not a constructor' },
    { matches: (text) => /^(?:undefined|null) is not an object \(evaluating /.test(text), text: 'A value is undefined or null' },
    { matches: (text) => /^(?:Failed to fetch|error loading) dynamically imported module\b/i.test(text), text: DYNAMIC_IMPORT },
]
/** React's minified errors: ten codes worth telling apart (hydration, render loops, hooks), each a constant. */
const REACT_CODES = new Map([185, 300, 301, 310, 418, 419, 421, 422, 423, 425].map((code) => [String(code), `Minified React error #${code}`]))
const REACT = 'Minified React error'
const FIXED = new Set([...EXACT, ...SHAPES.map((shape) => shape.text), ...REACT_CODES.values(), REACT])

const ERROR_TYPES = new Set([
    'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'EvalError', 'URIError', 'AggregateError',
    'DOMException', 'AbortError', 'NetworkError', 'SecurityError', 'NotAllowedError', 'QuotaExceededError',
    'UnhandledRejection',
])

/** A built-in class; any other name (an app's own, a forged one) is `Error`. */
export function safeErrorType(name: unknown): string {
    return typeof name === 'string' && ERROR_TYPES.has(name) ? name : 'Error'
}

/**
 * Fixed text for a known shape, else the class name only. Never a part of the message itself. Its own output maps
 * to itself, so the Worker's second pass keeps what the browser sent.
 */
export function safeMessage(text: unknown, type: string): string {
    if (typeof text !== 'string') return type
    const trimmed = text.trim()
    if (FIXED.has(trimmed)) return trimmed
    const react = /^Minified React error #(\d{1,4})(?!\d)/.exec(trimmed)
    if (react) return REACT_CODES.get(react[1] ?? '') ?? REACT
    return SHAPES.find((shape) => shape.matches(trimmed))?.text ?? type
}

/** The SDK's own mechanism names (11.17.0, unchanged since 11.12.0); any other is left out. */
const MECHANISMS = new Set([
    'generic', 'chained',
    'auto.browser.global_handlers.onerror', 'auto.browser.global_handlers.onunhandledrejection',
    'auto.browser.browserapierrors.setTimeout', 'auto.browser.browserapierrors.setInterval',
    'auto.browser.browserapierrors.requestAnimationFrame', 'auto.browser.browserapierrors.requestIdleCallback',
    'auto.browser.browserapierrors.addEventListener', 'auto.browser.browserapierrors.handleEvent',
    'auto.browser.browserapierrors.xhr.onload', 'auto.browser.browserapierrors.xhr.onerror',
    'auto.browser.browserapierrors.xhr.onprogress', 'auto.browser.browserapierrors.xhr.onreadystatechange',
])

type Fields = Record<string, unknown>
const fields = (value: unknown): Fields | undefined =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Fields) : undefined
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const count = (value: unknown) => (Number.isInteger(value) && (value as number) >= 0 ? (value as number) : undefined)

/**
 * A frame as it may leave: where, never what. No function name: code can name a function anything (a computed
 * method named `203.0.113.9` arrived verbatim until the review of along-195 #81), and with no source maps a minified
 * name says nothing the file, line and column do not. No module, source, context lines or variables.
 */
export interface CleanFrame {
    filename?: string
    abs_path?: string
    lineno?: number
    colno?: number
    in_app?: boolean
}
export interface CleanException {
    type: string
    value: string
    mechanism?: { type: string; handled?: boolean }
    stacktrace?: { frames: CleanFrame[] }
}
export interface CleanErrorEvent {
    event_id?: string
    timestamp?: number
    platform: 'javascript'
    level: string
    release?: string
    environment?: string
    tags: { app: 'ec-web' }
    request: { url: string }
    exception: { values: CleanException[] }
    sdk?: { name?: typeof SDK_NAME; version?: typeof SDK_VERSION; settings?: { infer_ip: 'never' } }
}

/** The pinned SDK's own name and version (package.json: @sentry/browser). */
const SDK_NAME = 'sentry.javascript.browser'
const SDK_VERSION = '11.17.0'

/** What only the Worker knows: this build's own client files, and the stage's own release and environment. */
export interface WorkerFacts {
    assets: ReadonlySet<string>
    release: string
    environment: string
}

function cleanFrame(raw: unknown, origin: string, assets?: ReadonlySet<string>): CleanFrame {
    const frame = fields(raw) ?? {}
    const filename = scrubUrl(frame.filename, origin, assets)
    const absPath = scrubUrl(frame.abs_path, origin, assets)
    const lineno = count(frame.lineno)
    const colno = count(frame.colno)
    return {
        ...(filename ? { filename } : {}),
        ...(absPath ? { abs_path: absPath } : {}),
        ...(lineno !== undefined ? { lineno } : {}),
        ...(colno !== undefined ? { colno } : {}),
        ...(typeof frame.in_app === 'boolean' ? { in_app: frame.in_app } : {}),
    }
}

/** One exception as it may leave. From a member page, the class and nothing else: no frame, no mechanism. */
function cleanException(raw: unknown, origin: string, member: boolean, assets?: ReadonlySet<string>): CleanException {
    const exception = fields(raw) ?? {}
    const type = safeErrorType(exception.type)
    if (member) return { type, value: type }
    const mechanism = fields(exception.mechanism)
    const frames = list(fields(exception.stacktrace)?.frames).slice(-50).map((frame) => cleanFrame(frame, origin, assets))
    return {
        type,
        value: safeMessage(exception.value, type),
        ...(mechanism && typeof mechanism.type === 'string' && MECHANISMS.has(mechanism.type)
            ? { mechanism: { type: mechanism.type, ...(typeof mechanism.handled === 'boolean' ? { handled: mechanism.handled } : {}) } }
            : {}),
        ...(frames.length > 0 ? { stacktrace: { frames } } : {}),
    }
}

const LEVELS = new Set(['fatal', 'error', 'warning', 'log', 'info', 'debug'])
const RELEASE = /^[0-9a-f]{40}$/
const ENVIRONMENTS = new Set(['local', 'preview', 'staging', 'production'])

/**
 * An error event as it may leave, rebuilt from a list, or undefined: it is not sent. `request.url` must be a page
 * that sends (the browser sets it to the page's address first). An event whose SDK settings ask Sentry to infer an
 * address (`infer_ip` other than "never") is not sent. Everything else is dropped: user, breadcrumbs, contexts,
 * extra, other tags, transaction, message, modules, a frame's function name, source, context and variables.
 * `worker` is the Worker's second pass (src/server/browser-errors.ts).
 */
export function cleanErrorEvent(raw: unknown, origin: string, worker?: WorkerFacts): CleanErrorEvent | undefined {
    const event = fields(raw)
    if (!event) return undefined
    const url = scrubUrl(fields(event.request)?.url, origin)
    const pattern = url?.startsWith(origin) ? routePattern(url.slice(origin.length)) : undefined
    if (!url || !pattern) return undefined
    const member = holdsMemberData(pattern)
    const values = list(fields(event.exception)?.values).slice(-5).map((exception) => cleanException(exception, origin, member, worker?.assets))
    if (values.length === 0) return undefined
    const sdk = fields(event.sdk)
    const settings = fields(sdk?.settings)
    if (settings && settings.infer_ip !== 'never') return undefined
    const { event_id: id, timestamp, level } = event
    const release = worker ? worker.release : event.release
    const environment = worker ? worker.environment : event.environment
    return {
        ...(typeof id === 'string' && /^[0-9a-f]{32}$/.test(id) ? { event_id: id } : {}),
        ...(typeof timestamp === 'number' && Number.isFinite(timestamp) ? { timestamp } : {}),
        platform: 'javascript',
        level: typeof level === 'string' && LEVELS.has(level) ? level : 'error',
        ...(typeof release === 'string' && RELEASE.test(release) ? { release } : {}),
        ...(typeof environment === 'string' && ENVIRONMENTS.has(environment) ? { environment } : {}),
        tags: { app: 'ec-web' },
        request: { url },
        exception: { values },
        ...(sdk
            ? {
                sdk: {
                    ...(sdk.name === SDK_NAME ? { name: SDK_NAME } : {}),
                    ...(sdk.version === SDK_VERSION ? { version: SDK_VERSION } : {}),
                    ...(settings ? { settings: { infer_ip: 'never' as const } } : {}),
                },
            }
            : {}),
    }
}

// ---- the config the root route's loader handed the page, kept for a reload in the browser ----

let knownConfig: BrowserErrorsConfig | undefined

/** The browser keeps the server's answer: a loader that runs again in the browser (router.invalidate) returns it. */
export function rememberConfig(config: BrowserErrorsConfig | undefined) {
    if (config) knownConfig = config
}
export const rememberedConfig = () => knownConfig

// ---- errors a route's boundary catches (src/router.tsx, defaultOnCatch) ----

let report: ((error: unknown) => void) | undefined

/** Set once the SDK has started (src/lib/sentry.ts). */
export function setBrowserErrorReporter(next: (error: unknown) => void) {
    report = next
}

/**
 * The router's `defaultOnCatch`: what a route's error boundary caught in the browser. A failed server function or
 * loader arrives as the fixed Error the serialization adapter made (docs/visitor-errors.md); the server reports its
 * own failures, so that one is not sent. Before the SDK starts, or without a DSN, nothing is.
 */
export function reportCaughtError(error: unknown) {
    if (typeof window === 'undefined' || isServerFailure(error)) return
    try {
        report?.(error)
    } catch {
        // Error reporting never changes what the page does.
    }
}
