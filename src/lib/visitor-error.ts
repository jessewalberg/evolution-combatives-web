/**
 * Evolution Combatives - a visitor never receives an error's own text (docs/visitor-errors.md).
 *
 * Ported from jessewalberg.com #134. The error stays whole on the server (its log line and request record);
 * only the copy that would leave the server is replaced.
 */

import { createSerializationAdapter, isNotFound, type AnyRoute, type AnyRouter } from '@tanstack/react-router'
import { createMiddleware } from '@tanstack/react-start'

/** The only error text a visitor receives. */
export const VISITOR_ERROR_TEXT = 'Something went wrong'

/** The fixed Errors the adapter made in this browser. */
const serverFailures = new WeakSet<object>()

// Every Error that would leave the server is replaced here: a page's dehydrated state (a failed loader's
// `match.error`, an Error inside loader data) and every server-function answer. Start turns this adapter into a
// Seroval plugin that runs before TanStack's own ShallowErrorPlugin, which would have written the error's
// message. Nothing of the error is read: no message, stack, name, cause or own property. The browser rebuilds a
// fixed Error. Redirects (a Response) and notFound() (a plain object) are not Errors and pass through untouched.
export const visitorErrorAdapter = createSerializationAdapter({
    key: 'visitor-error',
    test: (value): value is Error => value instanceof Error,
    toSerializable: () => 0 as const,
    fromSerializable: () => {
        const error = new Error(VISITOR_ERROR_TEXT)
        serverFailures.add(error)
        return error
    },
})

/**
 * Whether a value is the fixed Error a server failure became in the browser: the server reports its own failures,
 * so browser errors leave this one out (docs/browser-errors.md). Told by its origin, never by reading its text.
 */
export const isServerFailure = (value: unknown) => typeof value === 'object' && value !== null && serverFailures.has(value)

/**
 * A thrown value as it may leave the server: an Error (the adapter replaces it), a Response (a redirect or a
 * deliberate answer) or a notFound() pass through; anything else (a plain object, a string) becomes the fixed
 * Error, with the original kept as its `cause` for the server's own log.
 */
export function visitorFailure(thrown: unknown): unknown {
    if (thrown instanceof Error || thrown instanceof Response || isNotFound(thrown)) return thrown
    return new Error(VISITOR_ERROR_TEXT, { cause: thrown })
}

type RouteErrorHandler = (error: unknown) => void
const guarded = new WeakSet<object>()

/**
 * router-core hands each failure of a route (beforeLoad, loader, validation, its chunks) to that route's
 * `options.onError` and keeps whatever it throws instead (load-server.js and load-client.js, normalizeError);
 * redirects and notFound() never reach it. Every route gets an onError that runs the route's own first, then
 * makes a value that is not an Error the fixed Error. The route tree is module-level and getRouter() runs per
 * request, so a route is wrapped once.
 */
export function guardRouteErrors<TRouter extends AnyRouter>(router: TRouter): TRouter {
    for (const route of Object.values(router.routesById as Record<string, AnyRoute>)) {
        if (guarded.has(route)) continue
        guarded.add(route)
        const options = route.options as { onError?: RouteErrorHandler }
        const own = options.onError
        options.onError = (error) => {
            try {
                own?.(error)
            } catch (thrown) {
                throw visitorFailure(thrown)
            }
            if (!(error instanceof Error)) throw visitorFailure(error)
        }
    }
    return router
}

/**
 * Global function middleware (createStart's functionMiddleware): Start runs it outermost around every server
 * function on the server, and a failure of the handler or of any middleware inside it is what next() throws
 * (createServerFn.js, executeMiddleware). That is the value Start serializes, so a value that is not an Error
 * leaves only as the fixed Error.
 */
export const visitorFailures = createMiddleware({ type: 'function' }).server(async ({ next }) => {
    try {
        return await next()
    } catch (thrown) {
        throw visitorFailure(thrown)
    }
})
