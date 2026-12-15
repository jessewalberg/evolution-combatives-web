# Content controls and user pagination

**For Jesse:** Admins can identify content controls by name and keep their place when opening the next page of users.
**You:** Nothing right now.
**By:** The change stays in draft pending review.

## Scope

- PROD-3156. Remember the initial query with a [React ref](https://react.dev/reference/react/useRef).
  Opening page two immediately must survive the first 300 ms. A search edit cancels any
  pending search and applies the latest text and page reset together after 300 ms.
- PROD-3007. Name selection boxes by row, falling back to email for unnamed users.
  Label table search and dates, library filters, video actions, upload navigation,
  the edit fields, preview frame and processing refresh controls.
- PROD-3082. Name each category reorder handle and keep its existing keyboard
  behavior, element, dimensions and styling. The outer user filters, profile,
  Q&A and layout work remain separate.

## Local proof

Run from the repository root with Bun and installed Chromium and WebKit browsers.

```sh
bun run cf-typegen
CLOUDFLARE_ENV=preview VITE_POSTHOG_KEY='' VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin bun run build
bun scripts/check-content-table-a11y.mjs
```

The check runs the [built Worker locally](https://developers.cloudflare.com/workers/local-development/)
with synthetic admin data. It uses the [Playwright clock](https://playwright.dev/docs/clock)
for pagination and checks accessible names on populated pages. It filters
[axe results](https://github.com/dequelabs/axe-core/blob/develop/doc/API.md) to
`button-name`, `select-name`, `label` and `frame-title` on the six content pages
and the user table. This covers the named controls only. It does not certify
WCAG conformance for the dashboard.
