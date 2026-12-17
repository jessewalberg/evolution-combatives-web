/**
 * Current year for footer copyright lines (PROD-3561).
 *
 * One component so every footer agrees. It uses the UTC year: the Worker renders in UTC and a
 * browser in its own zone, so a local-time year could differ between server HTML and hydration.
 * suppressHydrationWarning covers only this text node, for a page rendered just before and
 * hydrated just after 00:00 UTC on 1 January. See docs/footer-year-and-qa-search-icon.md.
 */
export function getCopyrightYear(now: Date = new Date()): number {
    return now.getUTCFullYear()
}

export function CopyrightYear() {
    return <span suppressHydrationWarning>{getCopyrightYear()}</span>
}
