import { Link, useMatch, useMatches, useRouter } from '@tanstack/react-router'
import type { ErrorComponentProps } from '@tanstack/react-router'
import { VISITOR_ERROR_TEXT } from '@/src/lib/visitor-error'

const ADMIN_LAYOUT_ROUTE_IDS = new Set(['/dashboard', '/users'])

// Every route's error page. It never shows the error: the text an error carries stays on the server
// (docs/visitor-errors.md), and in the browser the error is the fixed one the serialization adapter rebuilds, or
// the browser's own.
export function DefaultCatchBoundary({ error }: ErrorComponentProps) {
    const router = useRouter()
    const matches = useMatches()
    const currentRouteId = useMatch({
        strict: false,
        shouldThrow: false,
        select: (match) => match.routeId,
    })

    console.error('DefaultCatchBoundary error:', error)

    const currentIndex = currentRouteId ? matches.findIndex((match) => match.routeId === currentRouteId) : -1
    const ancestorMatches = currentIndex > 0 ? matches.slice(0, currentIndex) : []
    const insideAdminMain = ancestorMatches.some(
        (match) => ADMIN_LAYOUT_ROUTE_IDS.has(match.routeId) && match.status === 'success'
    )

    const Container = insideAdminMain ? 'div' : 'main'

    return (
        <Container
            id={insideAdminMain ? undefined : 'main-content'}
            className="flex min-h-[50vh] flex-col items-center justify-center gap-4 p-4 text-center"
        >
            <h1 className="text-2xl font-semibold text-foreground">{VISITOR_ERROR_TEXT}</h1>
            <p className="text-muted-foreground">This page could not load. Try again, or go back home.</p>
            <div className="flex flex-wrap items-center justify-center gap-2">
                <button
                    type="button"
                    // Reloads the route and resets the error boundary (TanStack Router, Data Loading guide).
                    onClick={() => void router.invalidate()}
                    className="inline-flex min-h-9 items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
                >
                    Try again
                </button>
                <Link
                    to="/"
                    className="inline-flex min-h-9 items-center justify-center rounded-md bg-secondary px-4 py-2 text-sm font-medium text-secondary-foreground"
                >
                    Back home
                </Link>
            </div>
        </Container>
    )
}
