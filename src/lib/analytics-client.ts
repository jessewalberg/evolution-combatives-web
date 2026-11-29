/**
 * PostHog browser initialization (port of instrumentation-client.ts).
 * Imported for side effects from the root route; no-ops during SSR.
 *
 * posthog-js is loaded with a dynamic import after the window load event, a
 * short settle delay, a painted frame and an idle period, so it stays out of
 * the first-load JavaScript and off the largest-paint path (on /login the
 * largest paint lands after hydration, past the load event). A timer starts
 * it anyway if load, paint or idle never comes (for example a background
 * tab), so it always starts within a few seconds. Nothing imports `posthog`
 * from here; an exception thrown before init is not captured.
 */

const isDevelopment = import.meta.env.DEV

/** Latest start after this module runs, whatever load, paint and idle do. */
const START_DEADLINE_MS = 5000
/** Wait after the load event, so the largest paint has happened. */
const SETTLE_AFTER_LOAD_MS = 1000
/** Longest wait for an idle period once the page has painted. */
const IDLE_TIMEOUT_MS = 2000

// Kept on window so a hot reload of this module cannot start it twice.
declare global {
    interface Window {
        __ecAnalyticsStarted?: boolean
    }
}

function initPostHog(key: string): void {
    if (window.__ecAnalyticsStarted) return
    window.__ecAnalyticsStarted = true

    import('posthog-js')
        .then(({ default: posthog }) => {
            posthog.init(key, {
                api_host: '/ingest',
                ui_host: 'https://us.posthog.com',
                capture_exceptions: true,
                debug: isDevelopment,
                // Disable mobile-specific features in web environment
                autocapture: {
                    dom_event_allowlist: [], // Disable DOM autocapture that might interfere
                },
                loaded: isDevelopment
                    ? () => {
                          console.log('PostHog loaded successfully', {
                              key: import.meta.env.VITE_POSTHOG_KEY?.substring(0, 10) + '...',
                          })
                      }
                    : undefined,
            })
        })
        .catch((error: unknown) => {
            if (isDevelopment) console.warn('PostHog failed to load', error)
        })
}

function startAfterPaintAndIdle(start: () => void): void {
    const deadline = window.setTimeout(start, START_DEADLINE_MS)
    const run = () => {
        window.clearTimeout(deadline)
        start()
    }
    const afterPaint = () => {
        // The second frame callback runs after a frame has painted.
        window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
                if (typeof window.requestIdleCallback === 'function') {
                    window.requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS })
                } else {
                    window.setTimeout(run, 1)
                }
            })
        })
    }
    const afterLoad = () => window.setTimeout(afterPaint, SETTLE_AFTER_LOAD_MS)
    if (document.readyState === 'complete') afterLoad()
    else window.addEventListener('load', afterLoad, { once: true })
}

if (typeof window !== 'undefined' && import.meta.env.VITE_POSTHOG_KEY) {
    const key = import.meta.env.VITE_POSTHOG_KEY
    if (!window.__ecAnalyticsStarted) startAfterPaintAndIdle(() => initPostHog(key))
} else if (typeof window !== 'undefined' && !isDevelopment) {
    console.warn('PostHog key not found in environment variables')
}

export {}
