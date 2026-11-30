/**
 * PostHog product analytics on the public pages only (docs/analytics.md).
 *
 * The build's VITE_ANALYTICS_CONSENT decides: "on" (the default, J 2026-11-30) sends the fixed events without
 * asking until the visitor turns analytics off; "opt-in" loads and sends nothing until the visitor turns it on. A
 * browser privacy signal (Global Privacy Control or Do Not Track) keeps it off either way. Nothing is sent from a
 * signed-in page: the SDK loads only on a public analytics page, and every event is dropped at send time unless the
 * page is still one of them and the browser holds no Supabase session. Fixed event names, allowlisted properties,
 * no autocapture, replay, flags, person profiles or persistent identity, and an error leaves only as its class
 * label and fixed text.
 *
 * posthog-js is loaded with a dynamic import after the window load event, a short settle delay, a painted frame
 * and an idle period, so it stays out of the first-load JavaScript and off the largest-paint path. A timer starts
 * it anyway if load, paint or idle never comes (for example a background tab).
 */
import type { CaptureResult, PostHog, Properties } from 'posthog-js'
import { ANALYTICS_APP, ERROR_CLASSES, FIXED_ERROR_TEXT, PUBLIC_ANALYTICS_PATHS, sanitizeEvent, type PageKind } from './analytics-events'

export type ConsentMode = 'on' | 'opt-in'
export type ConsentState = 'granted' | 'denied' | 'unset' | 'blocked'

const CONSENT_KEY = 'ec-analytics-consent'

/** Latest start after a public page is shown, whatever load, paint and idle do. */
const START_DEADLINE_MS = 5000
/** Wait after the load event, so the largest paint has happened. */
const SETTLE_AFTER_LOAD_MS = 1000
/** Longest wait for an idle period once the page has painted. */
const IDLE_TIMEOUT_MS = 2000

const key = import.meta.env.VITE_POSTHOG_KEY || ''
export const consentMode: ConsentMode = import.meta.env.VITE_ANALYTICS_CONSENT === 'opt-in' ? 'opt-in' : 'on'

function appHost(): string {
    try {
        return new URL(import.meta.env.VITE_APP_URL).hostname
    } catch {
        return ''
    }
}

/** A build with a key, on the app's own host (or its www. name): a local build with the production key never sends. */
export function analyticsAvailable(): boolean {
    if (typeof window === 'undefined' || !key) return false
    const host = appHost()
    return !!host && (window.location.hostname === host || window.location.hostname === `www.${host}`)
}

function pageKind(pathname = window.location.pathname): PageKind | undefined {
    return PUBLIC_ANALYTICS_PATHS[pathname.replace(/\/+$/, '') || '/']
}

/** A Supabase session cookie (`sb-<project>-auth-token`, possibly chunked) means a signed-in browser. */
function signedIn(): boolean {
    return /(?:^|;\s*)sb-[^=;]*-auth-token(?:\.\d+)?=/.test(document.cookie)
}

function privacySignal(): boolean {
    const nav = navigator as Navigator & { globalPrivacyControl?: boolean }
    return nav.globalPrivacyControl === true || nav.doNotTrack === '1'
}

// With storage blocked, the visitor's choice lasts for this page only.
let pageConsent: 'granted' | 'denied' | undefined

/** A visitor's stored choice wins; without one, "on" counts as a yes. */
export function readConsent(): ConsentState {
    if (typeof window === 'undefined') return 'unset'
    if (privacySignal()) return 'blocked'
    if (pageConsent) return pageConsent
    let stored: string | null = null
    try {
        stored = localStorage.getItem(CONSENT_KEY)
    } catch {
        // Storage blocked: the build's setting decides.
    }
    if (stored === 'granted' || stored === 'denied') return stored
    return consentMode === 'on' ? 'granted' : 'unset'
}

function writeConsent(value: 'granted' | 'denied'): void {
    pageConsent = value
    try {
        localStorage.setItem(CONSENT_KEY, value)
    } catch {
        // Storage blocked: pageConsent keeps the choice for this page.
    }
}

/** May this page send right now? Checked before loading, before capturing and again at send time. */
function maySend(): boolean {
    return analyticsAvailable() && readConsent() === 'granted' && !!pageKind() && !signedIn()
}

function environment(): string {
    return window.location.hostname.endsWith('evolutioncombatives.com') ? 'production' : 'local'
}

function release(): string {
    return /^[a-f0-9]{40}$/.test(__COMMIT_SHA__) ? __COMMIT_SHA__ : 'unknown'
}

/**
 * Rebuilds the event from the shared allowlist (src/lib/analytics-events.ts): fixed names, fixed library fields,
 * UUIDv7 ids only, no URL, host or referrer. The /ingest proxy rebuilds it again on the server.
 */
function beforeSend(event: CaptureResult | null): CaptureResult | null {
    if (!event || !maySend()) return null
    if (event.event === '$pageview' && event.properties?.page !== pageKind()) return null
    const sanitized = sanitizeEvent({ uuid: event.uuid, event: event.event, properties: event.properties }, key)
    if (!sanitized) return null
    event.properties = sanitized.properties
    event.$set = undefined
    event.$set_once = undefined
    return event
}

let client: PostHog | undefined
let starting: Promise<void> | undefined

async function load(): Promise<void> {
    if (client || !maySend()) return
    const { default: posthog } = await import('posthog-js')
    if (!maySend()) return
    posthog.init(key, {
        api_host: '/ingest',
        ui_host: 'https://us.posthog.com',
        persistence: 'memory',
        person_profiles: 'never',
        autocapture: false,
        capture_pageview: false,
        capture_pageleave: false,
        capture_exceptions: false,
        capture_dead_clicks: false,
        capture_heatmaps: false,
        capture_performance: false,
        rageclick: false,
        disable_session_recording: true,
        disable_surveys: true,
        disable_product_tours: true,
        disable_conversations: true,
        disable_web_experiments: true,
        disable_external_dependency_loading: true,
        advanced_disable_flags: true,
        save_referrer: false,
        save_campaign_params: false,
        before_send: beforeSend,
    })
    client = posthog
}

function afterPaintAndIdle(): Promise<void> {
    return new Promise((done) => {
        let started = false
        const start = () => {
            if (started) return
            started = true
            window.clearTimeout(deadline)
            done()
        }
        const deadline = window.setTimeout(start, START_DEADLINE_MS)
        const afterPaint = () => {
            // The second frame callback runs after a frame has painted.
            window.requestAnimationFrame(() => {
                window.requestAnimationFrame(() => {
                    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(start, { timeout: IDLE_TIMEOUT_MS })
                    else window.setTimeout(start, 1)
                })
            })
        }
        const afterLoad = () => window.setTimeout(afterPaint, SETTLE_AFTER_LOAD_MS)
        if (document.readyState === 'complete') afterLoad()
        else window.addEventListener('load', afterLoad, { once: true })
    })
}

function ensureStarted(): Promise<void> {
    if (!maySend()) return Promise.resolve()
    starting ??= afterPaintAndIdle()
        .then(load)
        .catch(() => {
            // Never let analytics change page behavior.
        })
    return starting
}

function capture(event: 'signup' | '$exception' | '$pageview', properties: Properties = {}): void {
    if (typeof window === 'undefined' || !maySend()) return
    const send = () => {
        if (!client || !maySend()) return
        try {
            client.capture(event, { app: ANALYTICS_APP, environment: environment(), release: release(), ...properties })
        } catch {
            // Never let analytics change page behavior.
        }
    }
    // Events from before the SDK finished loading are sent once it has.
    if (client) send()
    else void ensureStarted().then(send)
}

/** Called on every page shown (first load and client navigations). */
export function pageShown(pathname: string): void {
    if (typeof window === 'undefined') return
    const kind = pageKind(pathname)
    if (kind) capture('$pageview', { page: kind })
}

/** Supabase accepted a sign-up. */
export function trackSignUp(): void {
    capture('signup')
}

export async function grantAnalytics(): Promise<void> {
    if (privacySignal()) return
    writeConsent('granted')
    pageShown(window.location.pathname)
    await ensureStarted()
}

export function withdrawAnalytics(): void {
    // Every send checks the choice again, so nothing more leaves the page.
    writeConsent('denied')
}

function errorClass(value: unknown): string {
    if (!(value instanceof Error)) return 'Error'
    for (const name of ERROR_CLASSES) {
        const constructor = (globalThis as Record<string, unknown>)[name]
        if (name !== 'Error' && typeof constructor === 'function' && value instanceof (constructor as ErrorConstructor)) return name
    }
    return 'Error'
}

function reportException(value: unknown, mechanism: 'onerror' | 'onunhandledrejection'): void {
    // Only the class label and fixed text; before_send rebuilds the entry from the allowlist again.
    capture('$exception', { $exception_list: [{ type: errorClass(value), value: FIXED_ERROR_TEXT, mechanism: { type: mechanism, handled: false } }] })
}

if (typeof window !== 'undefined' && !window.__ecAnalyticsListening) {
    // Kept on window so a hot reload of this module cannot add the listeners twice.
    window.__ecAnalyticsListening = true
    window.addEventListener('error', (event) => reportException(event.error, 'onerror'))
    window.addEventListener('unhandledrejection', (event) => reportException(event.reason, 'onunhandledrejection'))
}

declare global {
    interface Window {
        __ecAnalyticsListening?: boolean
    }
}
