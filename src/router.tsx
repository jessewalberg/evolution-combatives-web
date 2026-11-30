/// <reference types="vite/client" />
import { createRouter } from '@tanstack/react-router'
import { setupRouterSsrQueryIntegration } from '@tanstack/react-router-ssr-query'
import { routeTree } from './routeTree.gen'
import { createQueryClient } from './lib/query-client'
import { DefaultCatchBoundary } from './components/router/DefaultCatchBoundary'
import { NotFound } from './components/router/NotFound'
import { guardRouteErrors } from './lib/visitor-error'

export function getRouter() {
    const queryClient = createQueryClient()

    const router = createRouter({
        routeTree,
        context: {
            queryClient,
        },
        defaultPreload: 'intent',
        // Fixed text, never the error's own (docs/visitor-errors.md).
        defaultErrorComponent: DefaultCatchBoundary,
        defaultNotFoundComponent: () => <NotFound />,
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
