# Users Overview & Shared Tier Pricing

Canonical monthly plan values live in `SUBSCRIPTION_MONTHLY_CENTS` in
`src/lib/shared/subscription-pricing.ts` (`none`: `0`, `tier1`: `1999`,
`tier2`: `2999`, `tier3`: `3999`, matching the mobile app).

- `src/lib/shared/constants/subscriptionTiers.ts` derives `SUBSCRIPTION_PRICING`
  (and `getTierPrice`) directly from `SUBSCRIPTION_MONTHLY_CENTS` (`cents / 100`)
  so shared tier prices return `0`, `19.99`, `29.99`, and `39.99`.
- `/users` (`src/routes/users/index.tsx`) formats the `Subscription Distribution`
  `StatsCard` subtitles from `SUBSCRIPTION_MONTHLY_CENTS` (`$19.99/month`,
  `$29.99/month`, `$39.99/month`, plus `Free access` for `No Subscription`).

## Verification

Build locally with stand-in environment values (`VITE_SUPABASE_URL=https://supabase.invalid`,
`VITE_SUPABASE_ANON_KEY=standin`, `VITE_POSTHOG_KEY=''`) and run
`bun scripts/verify-users-overview-pricing.mjs`. The script verifies:

1. `getTierPrice('none') === 0`, `getTierPrice('tier1') === 19.99`,
   `getTierPrice('tier2') === 29.99`, and `getTierPrice('tier3') === 39.99`.
2. In Playwright Chromium and WebKit across both light and dark themes on `/users`,
   `Subscription Distribution` displays `$19.99/month`, `$29.99/month`,
   `$39.99/month`, and `Free access` with zero stale `$9/month`, `$19/month`, or
   `$49/month` strings anywhere on the page.
3. The `Subscription Distribution` section passes `axe-core` `color-contrast`
   ([WCAG 2.2 AA 1.4.3](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html))
   in both light and dark modes.
