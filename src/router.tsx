/// <reference types="vite/client" />
import { createRouter } from '@tanstack/react-router'
import { createIsomorphicFn } from '@tanstack/react-start'
import { currentNonce } from './server/nonce'
import { setupRouterSsrQueryIntegration } from '@tanstack/react-router-ssr-query'
import { routeTree } from './routeTree.gen'
import { createQueryClient } from './lib/query-client'
import { DefaultCatchBoundary } from './components/router/DefaultCatchBoundary'
import { NotFound } from './components/router/NotFound'
import { guardRouteErrors } from './lib/visitor-error'
import { reportCaughtError } from './lib/browser-errors'

// Router applies this to <Scripts> and streaming state, then reads its nonce meta tag on hydration.
const nonce = createIsomorphicFn()
    .server(() => currentNonce())
    .client(() => undefined)

export function getRouter() {
    const queryClient = createQueryClient()

    const router = createRouter({
        routeTree,
        ssr: { nonce: nonce() },
        context: {
            queryClient,
        },
        defaultPreload: 'intent',
        // Fixed text, never the error's own (docs/visitor-errors.md).
        defaultErrorComponent: DefaultCatchBoundary,
        defaultNotFoundComponent: () => <NotFound />,
        // What a route's boundary caught in the browser goes to Sentry, when the stage has a DSN
        // (docs/browser-errors.md).
        defaultOnCatch: reportCaughtError,
        scrollRestoration: true,
    })

    // A route's failure that is not an Error becomes the fixed Error (docs/visitor-errors.md).
    guardRouteErrors(router)

    setupRouterSsrQueryIntegration({ router, queryClient })

    return router
}

declare module '@tanstack/react-router' {
    interface Register {
        router: ReturnType<typeof getRouter>
    }
}
