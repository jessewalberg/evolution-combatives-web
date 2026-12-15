**For Jesse:** Super admins can grant complimentary access separately from Stripe billing.<br>
**You:** Nothing right now.<br>
**By:** This stays in draft pending review.

## Member details (PROD-3181, PROD-3134, part of PROD-3007)

[V] The 20261012000000 migration defines a non-null manual tier. Grant `tier1`, `tier2` or `tier3` and clear with `none`. The 20261202000000 trigger enforces super-admin access. Video entitlement takes the higher of the grant and active or trialing Stripe plans. Clearing a grant leaves billing intact. Cancellation help is read-only.

Use the signed-in profile to gate edits and [update one profile](https://supabase.com/docs/reference/javascript/update) by member ID. Keep [Stripe cancellation](https://docs.stripe.com/billing/subscriptions/cancel) in Stripe. Preserve dark Overview, distinguish light navigation, and label the edit button and both list filters.

## Local verification

Build with `VITE_SUPABASE_URL=https://supabase.invalid VITE_SUPABASE_ANON_KEY=standin VITE_POSTHOG_KEY='' bun run build`, then run `bun scripts/check-user-detail-admin.mjs`. The built Worker and synthetic records exercise both roles, tier writes and [Playwright accessibility checks](https://playwright.dev/docs/accessibility-testing) in Chromium and WebKit. No live database is involved. Revert the route changes to roll back the UI. Existing grants persist.
