import { useEffect } from 'react'
import { useRouterState } from '@tanstack/react-router'
import { type BrowserErrorsConfig, rememberConfig, routePattern } from '@/src/lib/browser-errors'

let started = false

function start(config: BrowserErrorsConfig) {
    // The browser's build only: the Worker's leaves the SDK out.
    if (import.meta.env.SSR || started) return
    started = true
    void import('@/src/lib/sentry').then(({ startSentry }) => startSentry(config)).catch(() => undefined)
}

/**
 * Browser errors (docs/browser-errors.md): after hydration, on the first page that sends, and only when the stage
 * has a DSN, the SDK loads in its own chunk. Once loaded, each event is checked against the page it comes from.
 */
export function BrowserErrors({ config }: { config: BrowserErrorsConfig | undefined }) {
    const pathname = useRouterState({ select: (state) => state.location.pathname })
    useEffect(() => {
        rememberConfig(config)
        if (config && routePattern(pathname)) start(config)
    }, [config, pathname])
    return null
}
