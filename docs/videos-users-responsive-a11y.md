# Users and video library accessibility

On Users, expand Filters. All five group headings must follow the theme.
With one video selected, check Publish and Archive in both themes. These
small labels need at least 4.5:1 contrast under [WCAG 2.2 AA 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html).

At 320, 375 and 390 CSS pixels, both action groups and the page controls
must fit without horizontal page scrolling ([WCAG 2.2 AA 1.4.10](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html)).
Check the footer before and after selecting a row with 65 results, 20 per page.
The table may scroll independently. Keep page targets at least 24 by 24 CSS pixels.

Both filters and the preview badge use monthly cents from
`src/lib/shared/subscription-pricing.ts`. Basic and beginner both mean tier 1,
intermediate means tier 2, and advanced means tier 3.

Build with the stand-in Supabase URL `https://supabase.invalid`, anonymous key
`standin` and empty PostHog key. Run `bun scripts/verify-videos-users-a11y.mjs`
against the built app with synthetic data. Check Chromium and WebKit on phones
and desktop using [Playwright accessibility checks](https://playwright.dev/docs/accessibility-testing)
and [request interception](https://playwright.dev/docs/mock).
