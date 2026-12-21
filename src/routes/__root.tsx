/// <reference types="vite/client" />
import * as React from 'react'
import { HeadContent, Scripts, createRootRouteWithContext, useRouter, useRouterState } from '@tanstack/react-router'
import { TanStackRouterDevtools } from '@tanstack/react-router-devtools'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { ReactQueryDevtools } from '@tanstack/react-query-devtools'
import { Toaster } from 'sonner'
import { initialThemeScript, ThemeProvider } from '@/src/providers/ThemeProvider'
import { DefaultCatchBoundary } from '@/src/components/router/DefaultCatchBoundary'
import { NotFound } from '@/src/components/router/NotFound'
import { createIsomorphicFn } from '@tanstack/react-start'
import appCss from '@/src/styles/app.css?url'
import { pageShown } from '@/src/lib/analytics'
import { BrowserErrors } from '@/src/components/BrowserErrors'
import { rememberedConfig } from '@/src/lib/browser-errors'
import { browserErrorsConfig } from '@/src/server/sentry-dsn'

export interface RouterAppContext {
    queryClient: QueryClient
}

/**
 * Browser errors (docs/browser-errors.md): the server tells the page Sentry's DSN, the stage and the release, only
 * when the stage has a valid DSN. In the browser (a reload by router.invalidate) the answer it already had stands:
 * no server call, so a signed-out page never meets the session guard.
 */
const errorsConfig = createIsomorphicFn()
    .server(() => browserErrorsConfig())
    .client(() => rememberedConfig())

export const Route = createRootRouteWithContext<RouterAppContext>()({
    loader: () => ({ errors: errorsConfig() }),
    staleTime: Infinity,
    head: ({ matches }) => ({
        meta: [
            { charSet: 'utf-8' },
            { name: 'viewport', content: 'width=device-width, initial-scale=1' },
            {
                title: matches.some((m) => m.status === 'notFound' || Boolean(m._notFound))
                    ? 'Page not found — Evolution Combatives'
                    : 'Evolution Combatives Admin',
            },
            {
                name: 'description',
                content: 'Admin dashboard for the Evolution Combatives tactical training platform.',
            },
        ],
        links: [
            { rel: 'stylesheet', href: appCss },
            { rel: 'icon', href: '/favicon.ico' },
        ],
    }),
    errorComponent: DefaultCatchBoundary,
    notFoundComponent: () => <NotFound />,
    shellComponent: RootDocument,
})

function RootDocument({ children }: { children: React.ReactNode }) {
    const nonce = useRouter().options.ssr?.nonce
    const { queryClient } = Route.useRouteContext()
    const { errors } = Route.useLoaderData()

    // Marks the document once React has hydrated it (the router loads the matched routes' chunks before hydrating, so
    // this runs after every form on the page has attached its handlers). End-to-end tests wait for it before typing:
    // react-hook-form resets a field typed into before hydration to its default value.
    React.useEffect(() => {
        document.documentElement.dataset.hydrated = 'true'
    }, [])

    // A page view for each page shown; src/lib/analytics.ts sends only the public pages' (docs/analytics.md).
    const shownPath = useRouterState({ select: (state) => state.resolvedLocation?.pathname })
    React.useEffect(() => {
        if (shownPath) pageShown(shownPath)
    }, [shownPath])

    return (
        <html lang="en" className="dark" data-theme="dark" suppressHydrationWarning>
            <head>
                <script nonce={nonce} dangerouslySetInnerHTML={{ __html: initialThemeScript }} />
                <HeadContent />
            </head>
            <body className="font-sans" suppressHydrationWarning>
                <ThemeProvider defaultTheme="dark">
                    <QueryClientProvider client={queryClient}>
                        {children}
                        <Toaster
                            position="top-right" expand richColors closeButton theme="system"
                            toastOptions={{
                                classNames: {
                                    success: '[[data-sonner-theme=light]_&]:[--success-text:#065f46]',
                                    info: '[[data-sonner-theme=light]_&]:[--info-text:#1e40af]',
                                    warning: '[[data-sonner-theme=light]_&]:[--warning-text:#92400e]',
                                    error: '[[data-sonner-theme=light]_&]:[--error-text:#991b1b]',
                                    closeButton: 'min-h-6 min-w-6 size-7!',
                                },
                            }}
                        />
                        <ReactQueryDevtools initialIsOpen={false} />
                    </QueryClientProvider>
                </ThemeProvider>
                <TanStackRouterDevtools position="bottom-right" />
                <BrowserErrors config={errors} />
                <Scripts />
            </body>
        </html>
    )
}
