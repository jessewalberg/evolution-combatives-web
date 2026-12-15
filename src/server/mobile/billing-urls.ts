const DEFAULT_APP_URL = 'https://evolutioncombatives.com'

export function resolveMobileBillingUrl(
    rawUrl: string | undefined,
    canonicalFallback: (origin: string, parsedMobile?: URL) => string,
): string | null {
    const appUrl = new URL(process.env.APP_URL || process.env.VITE_APP_URL || DEFAULT_APP_URL)
    const allowedOrigins = new Set([appUrl.origin])
    if (appUrl.protocol === 'https:' && appUrl.hostname === 'evolutioncombatives.com') {
        allowedOrigins.add('https://www.evolutioncombatives.com')
    }
    const mobileScheme = (process.env.MOBILE_APP_SCHEME || 'evolutioncombatives').toLowerCase()
    if (!rawUrl) return canonicalFallback(appUrl.origin)

    let parsed: URL
    try {
        parsed = new URL(rawUrl)
    } catch {
        return null
    }
    if (parsed.protocol === `${mobileScheme}:`) return canonicalFallback(appUrl.origin, parsed)

    const allowedProtocol =
        parsed.protocol === 'https:' ||
        (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'))
    if (!allowedProtocol || parsed.username || parsed.password || !allowedOrigins.has(parsed.origin)) return null
    return `${parsed.origin}${parsed.pathname}${parsed.search.replaceAll('%7BCHECKOUT_SESSION_ID%7D', '{CHECKOUT_SESSION_ID}')}`
}
