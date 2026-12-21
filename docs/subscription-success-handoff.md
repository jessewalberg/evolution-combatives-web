**For Jesse** — Subscribers who stay in the browser after checkout get a way back to the app.
**You** — Nothing right now.
**By** — The change stays in draft until review.

## Subscription success handoff

[V] `src/server/mobile/subscriptions-create-checkout.ts` sends a session ID after Checkout but omits it on a Billing Portal upgrade (PROD-3241).
Forward only `tier1`, `tier2` or `tier3` and a trimmed, nonempty string session ID.
Set each value separately with [URLSearchParams](https://developer.mozilla.org/en-US/docs/Web/API/URLSearchParams) to preserve embedded delimiters.
With neither value, open `evolutioncombatives://subscription/success` without a query.
The browser cannot verify payment or grant access.
Show the activation message and the tier only when both a valid tier and a session ID are present (a Checkout return).
Otherwise, including a bare visit or a Billing Portal return that has no session ID, show "Subscription billing" and "Check your subscription status in the Evolution Combatives app.", with the same handoff and no tier (PROD-3592).
Never list offline viewing on this page (PROD-3592); nothing in this repo supports the claim, so it stays off until Jesse confirms it.

Keep the initial page and five-second delay. A manual tap replaces the pending automatic attempt.
After two seconds in the foreground, offer a retry or direct launch (PROD-3243).
Use the [Page Visibility API](https://developer.mozilla.org/en-US/docs/Web/API/Page_Visibility_API) to stop the attempt on hide.
A hidden page cannot tell whether the subscriber opened the app.

## Local verification

Run `bun run cf-typegen`, then `VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build`.
Run `bun scripts/check-subscription-success-handoff.mjs` against that build.
[Miniflare](https://developers.cloudflare.com/workers/testing/miniflare/get-started/) serves the Worker on loopback.
[Playwright](https://playwright.dev/docs/clock) checks the attempted link and recovery in Chromium and WebKit without launching a native app.
