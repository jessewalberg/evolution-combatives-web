# The admin Analytics page shows only figures it reads (decision record, 2026-12-05)

## Status

Decided 2026-12-05 by the Projects and income builder. Applies when Jesse merges the pull request that carries this
file; that merge deploys production.

This file is about the admin page at `/analytics` (`src/routes/analytics.tsx`). PostHog on the public pages is a
different subject, in `docs/analytics.md`.

## Context

The admin sidebar's "Analytics" item (`src/components/layout/admin-layout.tsx`, `ROUTES.ANALYTICS.HOME`) opens
`/analytics`, which super_admin and content_admin may open (`src/start.ts`, `roleAccess`). Until this change most of
what the page showed was made up, and nothing an admin could see said so:

- revenue and subscriptions per day, new members per day and churn, live users, live streaming sessions, response
  time, CPU, memory, disk and error counts came from `Math.random()`, so they changed on every load;
- total members per day was `1500 + i * 10`; uptime was a fixed 99.9; revenue growth 12.5, user growth 8.3 and
  engagement 76.4 were fixed;
- the geographic rows ("United States", 1247 users and so on), the tier rows ("Beginner" 45, "Intermediate" 128,
  "Advanced" 67, with revenue) and the recent subscription changes (12 new, 5 upgrades, 2 downgrades, 3 cancellations)
  were fixed invented numbers;
- a video's views fell back to a random number, because nothing in the app counts views: `view_count` is written as 0
  when a video is created (`src/services/content.ts`) and no code or trigger raises it; average watch time and
  completion rate per video were random;
- total revenue priced `beginner`, `intermediate` and `advanced` subscriptions, values `subscriptions.tier` never
  holds (it holds `none`, `tier1`, `tier2` or `tier3`, `supabase/migrations/20261012000000_reconcile_stripe_entitlement.sql`),
  so it was always $0;
- "Export" waited two seconds and showed a success message; nothing was exported.

## Decision

Every figure on the page is computed from rows the page reads, and its label says what it counts. A figure is kept
only where the rows give it exactly; everything else is removed. Nothing is estimated, sampled or invented.

"Last N days" is the period picked at the top of the page (7, 30, 90, 180 or 365 days), counted back from the moment
the page loads. Every read is paged (1,000 rows a request, ordered by `id`, with an exact count) until all matching
rows are in, so a large table is never cut off at Supabase's row limit.

### What the page shows

| Figure | Label on the page | Table and columns read | How it is computed |
| --- | --- | --- | --- |
| New accounts | "New accounts", "Profiles created, last N days" | `profiles.id`, `profiles.created_at`, rows with `created_at` in the period | number of rows |
| All accounts | "All accounts", "Every profile, admins included" | `profiles`, an exact count with no rows returned | the count Supabase returns; "—" if it returns none |
| Active subscriptions | "Active subscriptions", "Status active or trialing, one row per member per store" | `subscriptions.id`, `status`, `tier`, every row | rows whose `status` is `active` or `trialing` (the same test the Stripe reconcile uses for a current subscription) |
| Members who watched | "Members who watched", "Members with saved progress, last N days" | `user_progress.user_id`, rows with `last_watched_at` in the period | distinct `user_id` values |
| New accounts per day | chart "New accounts per day (UTC)" and its "Daily counts" table | the New accounts rows | rows per UTC calendar date of `created_at`, every date of the period shown, zero included |
| Subscriptions by tier | "Active subscriptions by tier" | the Active subscriptions rows | rows per `tier`, named Tier 1, Tier 2, Tier 3 (`TIER_DISPLAY_INFO`); any other stored value is shown as stored |
| Subscriptions by status | "All subscriptions by status" | every `subscriptions` row | rows per `status`, as stored |
| Most-watched videos | chart and table "Most-watched videos, last N days" | `user_progress.video_id`, `user_id`, `completed`, `progress_seconds`, rows with `last_watched_at` in the period; `videos.id`, `videos.title` | per video: Members = rows (one row per member and video, the table's unique key); Completed = rows with `completed` true; Completed share = Completed ÷ Members, one decimal; Avg. saved position = mean of `progress_seconds` over rows that have one, as minutes and seconds. The ten videos with the most members, ties by title. A `video_id` with no `videos` row is shown as "Deleted video". |

`progress_seconds` is where the player last saved its place, not time spent watching, so the page calls it "saved
position" and shows no watch time.

### What was removed, and why

| Removed | Why |
| --- | --- |
| Total revenue, revenue growth, "Revenue Growth Over Time", revenue per tier | Members are charged the Stripe price whose id is in `STRIPE_*_PRICE_ID`; the amount lives only in Stripe. The app's own table (`SUBSCRIPTION_PRICING`: $19, $29, $39) disagrees with its own header comment ($9, $19, $49), and the page priced tier names the table never holds. Showing revenue would need a Stripe call; this change adds none. |
| Total users with growth | The old figure counted only profiles created in the period and called them "Total Users"; growth was a fixed 8.3. Replaced by New accounts and All accounts above. |
| Active users, last 7 days | `last_login_at` is written only by this site's sign-in and password reset (`src/server/auth/login.ts`, `src/routes/login.tsx`, `src/routes/reset-password.tsx`), not by the members' app, and the old figure counted only profiles created in the period. It cannot say who was active. |
| Engagement rate | A fixed 76.4. No row records sessions. |
| Real-time metrics: current active users, live streaming sessions, response time, uptime | Random or fixed; the app records none of them. |
| System health: CPU, memory, disk, uptime, active errors | Random or fixed; the app records none of them. |
| "User Acquisition & Churn": churn and the random new-user line | Random. Each member has one `subscriptions` row per store that is overwritten in place, so past cancellations are not kept. New accounts per day replaces the line. |
| Video views and the views bar | Nothing counts views; `view_count` is always 0. |
| Per-video average watch time and completion rate | Random. Replaced by Completed share and Avg. saved position from `user_progress`. |
| Geographic distribution | Fixed invented rows. The app stores no location. |
| Subscription tier breakdown's fixed rows | Fixed invented counts and revenue. Replaced by counts from `subscriptions`. |
| Recent subscription changes (new, upgrades, downgrades, cancellations) | Fixed invented numbers. The overwritten row keeps no history of changes. |
| Export (PNG, CSV, Excel) and "Schedule Report" | The export waited and reported success without exporting anything; "Schedule Report" said "coming soon". Removed rather than built. |

The period picker and Auto Refresh stay: both re-read the same tables.

### Also changed

The dashboard home's "View Analytics" quick action pointed at `/dashboard/analytics`, which has no route. It now opens
`ROUTES.ANALYTICS.HOME` (`/analytics`), the page the sidebar opens. No other link changed.

## Consequences

- The gym's admins see different numbers from before, because the old ones were invented. Several sections are gone.
- Revenue, views, watch time, geography and server health are not on the page. Each would need a new source: Stripe
  reads for revenue, a view or watch-time record written by the player, a location the app does not collect, and
  Cloudflare's own metrics for the Worker.
- The page reads every `subscriptions` row and every `videos` id and title on each load, and pages through larger
  periods. At the gym's size that is a few requests; it grows with the tables.

## Check

`bun run check:admin-analytics` (`scripts/check-admin-analytics.mjs`) builds nothing itself. Build first:

```bash
CLOUDFLARE_ENV=preview VITE_SUPABASE_URL=https://supabase.invalid bunx vite build
TMPDIR=/var/tmp/<dir> bun run check:admin-analytics
```

It runs the built Worker in Miniflare with a stand-in admin session, opens `/analytics` in Chromium twice against
fixed stand-in rows served for `supabase.invalid` (a small PostgREST with paging capped at 4 rows a request, so the
page's paging is exercised), and checks that both loads show the same text, that every figure equals the value worked
out by hand from those rows, and that none of the removed figures or invented rows appears. It also opens the
dashboard and presses "View Analytics". `ADMIN_ANALYTICS_CHECK_DIST=<dist/server>` runs it against another build. It
cannot see what the charts draw, only the numbers beside them.
