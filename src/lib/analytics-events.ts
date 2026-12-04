/**
 * The one allowlist for PostHog events (docs/analytics.md), used twice: by the browser's `before_send`
 * (src/lib/analytics.ts) and again by the `/ingest` proxy (src/routes/ingest.$.ts), which rebuilds every body it
 * forwards, so a forged request cannot carry anything the SDK would not.
 *
 * An event leaves only as a fixed name with fixed fields: nothing is copied from the incoming event except values
 * in an exact machine format (UUIDv7 ids, a number for time) or one of a fixed set (the page kind, the error class
 * label). No URL, host or referrer in any payload: a page view carries its fixed path only.
 */

export type PageKind = 'login' | 'sign_up' | 'forgot_password'
export type AnalyticsEventName = '$pageview' | 'signup' | '$exception'
export type SanitizedEvent = { uuid: string; event: AnalyticsEventName; properties: Record<string, unknown>; offset?: number }

export const ANALYTICS_APP = 'ec-web'
/** The pages that may send, by their fixed path. */
export const PUBLIC_ANALYTICS_PATHS: Readonly<Record<string, PageKind>> = {
    '/login': 'login',
    '/sign-up': 'sign_up',
    '/forgot-password': 'forgot_password',
}
export const FIXED_ERROR_TEXT = 'Something went wrong'
/** Class labels an exception may carry; any other name reads `Error` (as src/server/observability.ts does). */
export const ERROR_CLASSES = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError'])
const EVENTS = new Set<string>(['$pageview', 'signup', '$exception'])

/** posthog-js's library fields are set, never copied: its name and the installed version (vite.config.ts). */
export const SDK_LIB = 'web'
export const SDK_LIB_VERSION = __POSTHOG_JS_VERSION__

/**
 * The SDK's ids, `distinct_id` (anonymous, memory persistence) and the event's `uuid`, are UUIDv7 (`uuidv7()` in
 * posthog-js 1.415.1): lowercase hex 8-4-4-4-12, version nibble 7, variant 8, 9, a or b. Anything else is refused.
 * Its `$insert_id` (two random base36 chunks, `[0-9a-z]{2,16}`) can spell a word, so it is never passed; PostHog
 * deduplicates on the event's `uuid`.
 */
const SDK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
export function isSdkId(value: unknown): value is string {
    return typeof value === 'string' && SDK_ID.test(value)
}

const RELEASE = /^[a-f0-9]{40}$/
/** A URL, host or address-like value anywhere in an event drops it (belt and braces: every value above is fixed). */
const URL_SHAPED = /:\/\/|^\/\/|\bwww\.|\.(com|net|org|io|dev|app|invalid)\b/i

function record(value: unknown): Record<string, unknown> | undefined {
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}

export function pathOf(kind: PageKind): string {
    return Object.keys(PUBLIC_ANALYTICS_PATHS).find((path) => PUBLIC_ANALYTICS_PATHS[path] === kind) as string
}

/** The event rebuilt from the allowlist, or null when it may not leave. `token` is the build's own key. */
export function sanitizeEvent(raw: unknown, token: string): SanitizedEvent | null {
    const event = record(raw)
    const incoming = record(event?.properties)
    if (!event || !incoming || !token) return null
    const name = event.event
    if (typeof name !== 'string' || !EVENTS.has(name)) return null
    if (incoming.token !== token) return null
    if (!isSdkId(incoming.distinct_id) || !isSdkId(event.uuid)) return null

    const properties: Record<string, unknown> = {
        token,
        distinct_id: incoming.distinct_id,
        $lib: SDK_LIB,
        $lib_version: SDK_LIB_VERSION,
        $process_person_profile: false,
        // PostHog's GeoIP step runs before it discards the address; this skips it (docs/analytics.md, Location data).
        $geoip_disable: true,
        app: ANALYTICS_APP,
        environment: incoming.environment === 'production' ? 'production' : 'local',
        release: typeof incoming.release === 'string' && RELEASE.test(incoming.release) ? incoming.release : 'unknown',
    }
    // Seconds since the epoch, as the SDK sends it.
    if (typeof incoming.$time === 'number' && Number.isFinite(incoming.$time) && incoming.$time > 1e9 && incoming.$time < 1e11)
        properties.$time = incoming.$time

    if (name === '$pageview') {
        const kind = Object.values(PUBLIC_ANALYTICS_PATHS).find((k) => k === incoming.page)
        if (!kind) return null
        properties.page = kind
        properties.$pathname = pathOf(kind)
    } else if (name === '$exception') {
        const entry = record((incoming.$exception_list as unknown[] | undefined)?.[0])
        const type = typeof entry?.type === 'string' && ERROR_CLASSES.has(entry.type) ? entry.type : 'Error'
        const mechanism = record(entry?.mechanism)?.type === 'onunhandledrejection' ? 'onunhandledrejection' : 'onerror'
        properties.$exception_list = [{ type, value: FIXED_ERROR_TEXT, mechanism: { type: mechanism, handled: false } }]
    }

    const sanitized: SanitizedEvent = { uuid: event.uuid, event: name as AnalyticsEventName, properties }
    if (Number.isInteger(event.offset) && (event.offset as number) >= 0 && (event.offset as number) < 86_400_000) sanitized.offset = event.offset as number
    if (Object.values(properties).some((value) => typeof value === 'string' && URL_SHAPED.test(value))) return null
    return sanitized
}
