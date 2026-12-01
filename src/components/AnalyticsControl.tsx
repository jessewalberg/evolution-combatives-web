import { useEffect, useState } from 'react'
import { analyticsAvailable, consentMode, grantAnalytics, readConsent, withdrawAnalytics, type ConsentState } from '@/src/lib/analytics'

/**
 * The one analytics control, in the public pages' footers (docs/analytics.md). Under VITE_ANALYTICS_CONSENT "on"
 * (the default) it is how a visitor turns analytics off; under "opt-in" it is how they turn it on.
 */
export function AnalyticsControl() {
    const [available, setAvailable] = useState(false)
    const [consent, setConsent] = useState<ConsentState>('unset')
    useEffect(() => {
        setAvailable(analyticsAvailable())
        setConsent(readConsent())
    }, [])
    if (!available) return null
    const className = 'text-xs text-muted-foreground/60'
    if (consent === 'blocked') return <p className={className}>Analytics off (browser privacy setting)</p>
    const on = consent === 'granted'
    return (
        <button
            type="button"
            className={`${className} underline-offset-2 hover:text-muted-foreground hover:underline`}
            aria-pressed={on}
            data-consent-mode={consentMode}
            onClick={async () => {
                if (on) {
                    withdrawAnalytics()
                    setConsent('denied')
                    return
                }
                await grantAnalytics()
                setConsent(readConsent())
            }}
        >
            {on ? 'Analytics on · turn off' : 'Analytics off · turn on'}
        </button>
    )
}
