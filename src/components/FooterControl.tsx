import { useEffect, useState, type ComponentType } from 'react'

/**
 * The analytics control for the sign-in pages' footers, loaded from its own file after the page mounts
 * (docs/analytics.md, The control never holds up a page). A route that imported it statically could not load at all
 * when a browser blocked that one file; here a failed load renders nothing and the form stays. The control renders
 * nothing on the server and until its effect runs, so loading it later changes nothing a visitor sees.
 * This file's name leaves "analytics" out on purpose: a filter that blocks by that word cannot block the routes' import.
 */
export function FooterAnalyticsControl() {
    const [Control, setControl] = useState<ComponentType | null>(null)
    useEffect(() => {
        let mounted = true
        import('@/src/components/AnalyticsControl').then(
            (loaded) => {
                if (mounted) setControl(() => loaded.AnalyticsControl)
            },
            // Blocked or missing file: no control, no error page, no retry.
            () => undefined,
        )
        return () => {
            mounted = false
        }
    }, [])
    return Control ? <Control /> : null
}
