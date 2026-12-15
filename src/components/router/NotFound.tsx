import * as React from 'react'
import { Link, useMatch, useMatches } from '@tanstack/react-router'

const ADMIN_LAYOUT_ROUTE_IDS = new Set(['/dashboard', '/users'])
const NOT_FOUND_TITLE = 'Page not found — Evolution Combatives'

export function NotFound() {
    const matches = useMatches()
    const currentRouteId = useMatch({
        strict: false,
        shouldThrow: false,
        select: (match) => match.routeId,
    })

    const currentIndex = currentRouteId ? matches.findIndex((match) => match.routeId === currentRouteId) : -1
    const activeChain = currentIndex >= 0 ? matches.slice(0, currentIndex + 1) : matches
    const insideAdminMain = activeChain.some(
        (match) => ADMIN_LAYOUT_ROUTE_IDS.has(match.routeId) && match.status === 'success'
    )

    React.useEffect(() => {
        const previousTitle = document.title
        document.title = NOT_FOUND_TITLE
        return () => {
            if (document.title === NOT_FOUND_TITLE) {
                document.title = previousTitle
            }
        }
    }, [])

    const Container = insideAdminMain ? 'div' : 'main'

    return (
        <Container
            id={insideAdminMain ? undefined : 'main-content'}
            className="flex min-h-[50vh] flex-col items-center justify-center gap-4 p-4 text-center"
        >
            <title>{NOT_FOUND_TITLE}</title>
            <h1 className="text-2xl font-semibold text-foreground">Page not found</h1>
            <p className="text-muted-foreground">
                The page you are looking for does not exist or has been moved.
            </p>
            <Link
                to="/"
                className="inline-flex min-h-9 items-center justify-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
            >
                Back to home
            </Link>
        </Container>
    )
}
