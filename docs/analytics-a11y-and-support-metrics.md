# Analytics readability and dashboard permissions

PROD-3198 and the analytics part of PROD-3082 cover one scrolling page.
Use one [main landmark](https://www.w3.org/WAI/ARIA/apg/patterns/landmarks/examples/main.html)
with id `main-content` during loading, denial, failure and success. Keep
the dark palette and layout. Check chart ticks and health labels against
the actual card background at [WCAG 2.2 AA, 4.5:1 for normal text](https://www.w3.org/TR/WCAG22/#contrast-minimum).
Runtime telemetry is unavailable. Keep that message in the product and
exercise the dormant health panel with synthetic values only in the browser proof.

For PROD-3145, the Worker still requires `dashboard.read`. Only roles with
`analytics.read` need subscription rows. Otherwise request the active count
alone and return numeric zero for monthly revenue and growth so the existing
dashboard can format them. Password recovery is separate.

Build with stand-in Supabase settings and an empty PostHog key. Run
`bun scripts/check-analytics-a11y-and-support-metrics.mjs` against the built
[Miniflare Worker](https://developers.cloudflare.com/workers/testing/miniflare/).
Verify anonymous, support, content and super admin responses. Use
[Playwright and axe](https://playwright.dev/docs/accessibility-testing)
in Chromium and WebKit in both themes, then compare the four dark visual
cases with main. Revert the implementation commit to roll back.
