/**
 * Browser-only Sentry: errors, nothing else (docs/browser-errors.md). Loaded lazily by
 * src/components/BrowserErrors.tsx after hydration, in its own chunk; never imported by the Worker. Ported from
 * along-195 #81 (head 539ab8e).
 */
import {
    browserApiErrorsIntegration,
    captureException,
    dedupeIntegration,
    type ErrorEvent,
    globalHandlersIntegration,
    init,
    linkedErrorsIntegration,
} from '@sentry/browser'
import { type BrowserErrorsConfig, cleanErrorEvent, ERRORS_PATH, setBrowserErrorReporter } from './browser-errors'

/** Every event, rebuilt for the page it is sent from: the page's address (never the event's), then the allowlist. */
function beforeSend(event: ErrorEvent): ErrorEvent | null {
    const clean = cleanErrorEvent({ ...event, request: { url: window.location.href } }, window.location.origin)
    // The allowlisted event is a subset of the SDK's own type, minus `type`.
    return clean ? ({ ...clean, type: undefined } as unknown as ErrorEvent) : null
}

export function startSentry(config: BrowserErrorsConfig) {
    init({
        dsn: config.dsn,
        environment: config.environment,
        release: config.release,
        // This site's /errors, which forwards to the DSN's host only (src/server/browser-errors.ts).
        tunnel: ERRORS_PATH,
        // Same-origin, but no cookie has any business in an error report: the browser sends none with it, the
        // Supabase session included.
        transportOptions: { fetchOptions: { credentials: 'omit' } },
        // Only the integrations that catch errors. No breadcrumbs, console, HTTP context, sessions, tracing, replay,
        // profiling or feedback.
        defaultIntegrations: false,
        integrations: [globalHandlersIntegration(), browserApiErrorsIntegration(), linkedErrorsIntegration(), dedupeIntegration()],
        // SDK v11 collects everything unless each category is turned off. `userInfo: false` is the old
        // `sendDefaultPii: false`, and makes the SDK tell Sentry `infer_ip: "never"`.
        dataCollection: {
            userInfo: false,
            cookies: false,
            httpHeaders: false,
            httpBodies: [],
            urlQueryParams: false,
            graphQL: { document: false, variables: false },
            genAI: { inputs: false, outputs: false },
            mcp: { inputs: false, outputs: false },
            databaseQueryData: false,
            queues: false,
            stackFrameVariables: false,
            frameContextLines: 0,
        },
        // Never rewrite an app error's message with a request's hostname.
        enhanceFetchErrorMessages: false,
        // No breadcrumbs at all: no console or fetch body, no URL to strip.
        maxBreadcrumbs: 0,
        beforeBreadcrumb: () => null,
        sendClientReports: false,
        initialScope: { tags: { app: 'ec-web' } },
        beforeSend,
    })
    setBrowserErrorReporter((error) => {
        captureException(error)
    })
}
