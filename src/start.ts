/**
 * Evolution Combatives - TanStack Start instance
 *
 * Global request middleware, ported from the Next.js middleware.ts:
 * security headers, CSRF protection, rate limiting, and session/role
 * guards for admin page routes. API routes authenticate themselves via
 * validateApiAuthWithSession, so the auth guard only covers page routes.
 */

import { createMiddleware, createStart } from '@tanstack/react-start'
import { withNonce } from './server/nonce'
import { createMiddlewareClient } from './lib/supabase'
import { csrfProtection } from './lib/csrf-protection'
import { checkRateLimit, getClientIP, rateLimitResponse } from './lib/rate-limit'
import { isSecureRequest } from './lib/csrf-protection'
import { json } from './lib/http'
import { assertStripePriceIdsConfigured } from './lib/stripe-price-config'
import { visitorErrorAdapter, visitorFailures } from './lib/visitor-error'
import type { AdminRole } from 'shared/types/database'

// Route configuration
const ROUTE_CONFIG = {
    // Public routes that don't require authentication
    public: [
        '/',
        '/login',
        '/sign-up',
        '/forgot-password',
        '/reset-password',
        '/terms',
        '/privacy',
        '/auth/confirm',
        '/subscription-success',
        '/subscription-cancel',
        '/health',
        '/favicon.ico',
        '/robots.txt',
        '/sitemap.xml',
        '/.well-known*',
        '/assets*',
        '/ingest*',
        // Browser errors' tunnel to Sentry (docs/browser-errors.md): errors from every page, signed in or not.
        '/errors',
        // Links shared from the app (docs/share-links.md): pages that read nothing. No admin or API route starts
        // with these segments.
        '/video*',
        '/category*',
        '/discipline*',
        '/instructor*'
    ],

    // Role-based route access (super_admin passes hasRouteAccess
    // unconditionally and is deliberately not listed here).
    // Plain paths match exactly; trailing '*' matches the path and subpaths.
    roleAccess: {
        content_admin: [
            '/dashboard',
            '/dashboard/content*',
            '/analytics*'
        ],
        support_admin: [
            '/dashboard',
            '/users*',
            '/qa*'
        ]
    }
} as const

const SESSION_TIMEOUT_MS = 24 * 60 * 60 * 1000 // 24 hours
const ACTIVITY_WRITE_THROTTLE_MS = 5 * 60 * 1000 // skip last_activity_at writes fresher than this

const pagePolicy = (nonce: string) => [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https: blob:",
    "media-src 'self' https: blob:",
    "connect-src 'self' https: wss:",
    "frame-src 'self' https://*.cloudflarestream.com https://iframe.videodelivery.net",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'"
].join('; ')

export function isPublicRoute(pathname: string): boolean {
    return ROUTE_CONFIG.public.some(route => {
        if (route === pathname) return true
        if (route.endsWith('*')) {
            // A whole path segment: `/assets*` covers `/assets` and `/assets/…`, never `/assets-admin` (#30).
            const prefix = route.slice(0, -1)
            return pathname === prefix || pathname.startsWith(`${prefix}/`)
        }
        return false
    })
}

export function hasRouteAccess(pathname: string, role: AdminRole): boolean {
    if (role === 'super_admin') {
        return true
    }

    if (!role || !Object.hasOwn(ROUTE_CONFIG.roleAccess, role)) {
        return false
    }

    const normalizedPath = pathname.replace(/\/+/g, '/').replace(/\/$/, '') || '/'
    const allowedRoutes = ROUTE_CONFIG.roleAccess[role as keyof typeof ROUTE_CONFIG.roleAccess]

    return allowedRoutes.some(route => {
        if (route.endsWith('*')) {
            const prefix = route.slice(0, -1)
            return normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`)
        }
        return normalizedPath === route
    })
}

// Note: not Response.redirect() — its headers are immutable, and the auth
// guard appends refreshed session cookies to redirects.
function redirect(request: Request, to: string): Response {
    return new Response(null, {
        status: 302,
        headers: { Location: new URL(to, request.url).toString() },
    })
}

// Memoized so the dynamic import is resolved once per isolate, not per request.
let waitUntilPromise: Promise<((promise: Promise<unknown>) => void) | undefined> | undefined

function getWaitUntil() {
    if (!waitUntilPromise) {
        waitUntilPromise = import(/* @vite-ignore */ 'cloudflare:workers')
            .then((mod) => mod.waitUntil)
            .catch(() => undefined)
    }
    return waitUntilPromise
}

/** Schedule background work past the response (waitUntil on Workers). */
async function runInBackground(work: () => Promise<unknown>): Promise<void> {
    const waitUntil = await getWaitUntil()
    if (waitUntil) {
        waitUntil(work())
    } else {
        void work()
    }
}

/** Normalize a middleware result so headers can be appended to either shape. */
function resultResponse(result: unknown): Response | undefined {
    if (result instanceof Response) return result
    if (result && typeof result === 'object' && 'response' in result) {
        return (result as { response?: Response }).response
    }
    return undefined
}

/**
 * Replace an HTML SSR fallback on /api/* with a JSON 405.
 * TanStack Start falls through to HTML 200 for undeclared HTTP verbs;
 * Next auto-405'd them.
 */
export function replaceHtmlApiFallback<T>(result: T): T | Response {
    const response = resultResponse(result)
    if (!response) return result

    const contentType = response.headers.get('Content-Type') || ''
    if (!contentType.includes('text/html')) return result

    const methodNotAllowed = json(
        { success: false, error: 'Method not allowed' },
        { status: 405 },
    )

    if (result instanceof Response) {
        return methodNotAllowed
    }

    return { ...(result as object), response: methodNotAllowed } as T
}

/**
 * Outermost middleware: security headers on every response.
 */
const securityHeadersMiddleware = createMiddleware({ type: 'request' }).server(
    async ({ request, next }) => {
        const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte =>
            byte.toString(16).padStart(2, '0')
        ).join('')
        const result = await withNonce(nonce, () => next())
        const response = resultResponse(result)

        if (response) {
            response.headers.set('X-Frame-Options', 'DENY')
            response.headers.set('X-Content-Type-Options', 'nosniff')
            response.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin')
            response.headers.set('Permissions-Policy',
                'camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=()')
            response.headers.set('Content-Security-Policy', pagePolicy(nonce))

            if (isSecureRequest(request)) {
                response.headers.set(
                    'Strict-Transport-Security',
                    'max-age=31536000; includeSubDomains; preload'
                )
            }
        }

        return result
    },
)

/**
 * CSRF protection for state-changing API requests (double-submit cookie).
 * Webhooks and Bearer-authenticated mobile routes are exempt.
 */
const csrfMiddleware = createMiddleware({ type: 'request' }).server(
    async ({ request, next }) => {
        const csrfError = csrfProtection(request)
        if (csrfError) {
            return csrfError
        }
        return next()
    },
)

/**
 * Rate limiting for API routes and login attempts.
 */
const rateLimitMiddleware = createMiddleware({ type: 'request' }).server(
    async ({ request, next }) => {
        const pathname = new URL(request.url).pathname.replace(/\/+$/, '') || '/'
        const clientIP = getClientIP(request)

        // Stripe replays a backlog from a few IPs. Only this POST is exempt.
        // GET and the Stream webhook stay on the per-IP limiter.
        if (request.method === 'POST' && pathname === '/api/webhooks/stripe') {
            return next()
        }

        const isAuthPath =
            (pathname === '/api/auth/login' ||
                pathname === '/api/auth/sign-up' ||
                pathname === '/api/auth/forgot-password') &&
            request.method === 'POST'

        if (isAuthPath) {
            // The stricter auth bucket (10/60s) subsumes the generic api one
            const allowed = await checkRateLimit('auth', clientIP)
            if (!allowed) {
                return rateLimitResponse()
            }
        } else if (pathname.startsWith('/api/')) {
            const kind = pathname.startsWith('/api/admin/') ? 'admin' : 'api'
            const allowed = await checkRateLimit(kind, `${clientIP}:${kind}`)
            if (!allowed) {
                return rateLimitResponse()
            }
        }

        return next()
    },
)

/**
 * Undeclared HTTP verbs on /api/* fall through to SSR HTML 200 in TanStack
 * Start (Next auto-405'd them). Detect that HTML fallback and return 405 JSON.
 */
const apiMethodGuardMiddleware = createMiddleware({ type: 'request' }).server(
    async ({ request, next }) => {
        const pathname = new URL(request.url).pathname
        if (!pathname.startsWith('/api/')) {
            return next()
        }

        const result = await next()
        return replaceHtmlApiFallback(result)
    },
)

/**
 * Session + role guard for admin page routes. API routes are skipped —
 * they authenticate themselves from cookies via validateApiAuthWithSession.
 */
const authGuardMiddleware = createMiddleware({ type: 'request' }).server(
    async ({ request, next }) => {
        const pathname = new URL(request.url).pathname

        if (pathname.startsWith('/api/') || isPublicRoute(pathname)) {
            return next()
        }

        // Only guard document/page navigation paths
        const { supabase, cookieHeaders } = createMiddlewareClient(request)

        /** Merge any refreshed auth cookies into the outgoing response. */
        const withAuthCookies = <T,>(result: T): T => {
            const response = resultResponse(result)
            if (response) {
                for (const value of cookieHeaders.getSetCookie()) {
                    response.headers.append('Set-Cookie', value)
                }
            }
            return result
        }

        try {
            const { data: { user }, error: userError } = await supabase.auth.getUser()

            if (userError || !user) {
                const loginUrl = new URL('/login', request.url)
                loginUrl.searchParams.set('redirectTo', pathname)
                return withAuthCookies(
                    new Response(null, { status: 302, headers: { Location: loginUrl.toString() } }),
                )
            }

            const { data: profile, error: profileError } = await supabase
                .from('profiles')
                .select('admin_role, full_name, last_login_at, last_activity_at')
                .eq('id', user.id)
                .single()

            if (profileError || !profile) {
                return withAuthCookies(redirect(request, '/login?error=profile_error'))
            }

            if (!profile.admin_role) {
                return withAuthCookies(redirect(request, '/login?error=access_denied'))
            }

            if (!hasRouteAccess(pathname, profile.admin_role as AdminRole)) {
                return withAuthCookies(redirect(request, '/dashboard?error=insufficient_permissions'))
            }

            // Session timeout based on last login
            if (profile.last_login_at) {
                const lastLoginTime = new Date(profile.last_login_at).getTime()
                if (Date.now() - lastLoginTime > SESSION_TIMEOUT_MS) {
                    try {
                        await supabase.auth.signOut()
                    } catch {
                        // best-effort sign-out of the expired session
                    }
                    return withAuthCookies(redirect(request, '/login?error=session_expired'))
                }
            }

            // Update last activity past the response lifecycle, throttled so
            // rapid navigation doesn't write on every request
            const lastActivity = profile.last_activity_at ? new Date(profile.last_activity_at).getTime() : 0
            if (Date.now() - lastActivity > ACTIVITY_WRITE_THROTTLE_MS) {
                await runInBackground(async () => {
                    await supabase
                        .from('profiles')
                        .update({ last_activity_at: new Date().toISOString() })
                        .eq('id', user.id)
                })
            }

            return withAuthCookies(await next())
        } catch (error) {
            console.error('Auth guard middleware error:', error)
            return redirect(request, '/login?error=middleware_error')
        }
    },
)

const stripePriceMiddleware = createMiddleware({ type: 'request' }).server(
    async ({ request, next }) => {
        try {
            assertStripePriceIdsConfigured(new URL(request.url).hostname)
        } catch (error) {
            // The Error itself, so the logged line keeps its class and code location, not its text.
            console.error('Stripe price configuration is invalid:', error)
            return json({ error: 'Stripe price configuration is invalid' }, { status: 500 })
        }
        return next()
    },
)

export const startInstance = createStart(() => {
    return {
        requestMiddleware: [
            stripePriceMiddleware,
            securityHeadersMiddleware,
            csrfMiddleware,
            rateLimitMiddleware,
            apiMethodGuardMiddleware,
            authGuardMiddleware,
        ],
        // The one place an error's text is kept from visitors: every Error in a page's dehydrated state or a
        // server-function answer is replaced with a fixed one (docs/visitor-errors.md).
        serializationAdapters: [visitorErrorAdapter],
        // A server function's failure that is not an Error leaves only as the fixed Error.
        functionMiddleware: [visitorFailures],
    }
})
